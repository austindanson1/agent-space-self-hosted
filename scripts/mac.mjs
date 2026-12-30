import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { releaseBuild } from '../src/mac-release.ts';
if (process.platform !== 'darwin') throw Error('Build the desktop app on macOS.');
const build = resolve(process.env.AGENT_SPACE_BUILD_DIR || 'build');
const stage = join(build, 'staging', 'Agent Space.app');
const app = join(build, 'Agent Space.app');
const contents = join(stage, 'Contents');
const bin = join(contents, 'MacOS');
const r = join(contents, 'Resources');
const local = join(r, 'marketplace');
const icons = join(build, 'Friends.iconset');
const cache = resolve(process.env.AGENT_SPACE_SWIFT_CACHE || join(build, 'module-cache'));
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const host = process.env.AGENT_SPACE_HOST_POLICY === '1';
function run(cmd, ...args) {
  execFileSync(cmd, args, { stdio: 'inherit' });
}
rmSync(stage, { recursive: true, force: true });
for (const path of [bin, r, icons, cache, join(local, '.agents', 'plugins')])
  mkdirSync(path, { recursive: true });
const meta = {
  CFBundleExecutable: 'Friends',
  CFBundleIdentifier: 'org.agentspace.selfhosted',
  CFBundleName: 'Agent Space',
  CFBundleDisplayName: 'Agent Space',
  CFBundlePackageType: 'APPL',
  CFBundleVersion: releaseBuild(version),
  CFBundleShortVersionString: version,
  CFBundleIconFile: 'Friends.icns',
  CFBundleURLTypes: [{ CFBundleURLName: 'Agent Space', CFBundleURLSchemes: ['agentspace'] }],
  LSMinimumSystemVersion: '14.0',
  // Stay out of the Dock until an inbox is requested, including a login launch.
  LSUIElement: true,
  NSHighResolutionCapable: true,
  NSRemovableVolumesUsageDescription:
    'Agent Space uses your selected projects and build folder. You control each friend’s access.',
  NSPrincipalClass: 'NSApplication',
  NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
  FriendsUseHostPolicy: host,
  ...(host && process.env.AGENT_SPACE_START_DIR
    ? { FriendsStartDir: resolve(process.env.AGENT_SPACE_START_DIR) }
    : {}),
  ...(host && process.env.AGENT_SPACE_BUILD_TEMP
    ? { FriendsBuildTemp: resolve(process.env.AGENT_SPACE_BUILD_TEMP) }
    : {}),
  NSHumanReadableCopyright: 'Agent Space contributors · Apache-2.0',
};
writeFileSync(join(contents, 'Info.plist'), JSON.stringify(meta));
run('plutil', '-convert', 'xml1', join(contents, 'Info.plist'));
for (const edge of [16, 32, 128, 256, 512])
  for (const scale of [1, 2]) {
    const filename = 'icon_' + edge + 'x' + edge + (scale === 1 ? '' : '@2x') + '.png';
    execFileSync('/usr/bin/sips', [
      '-s',
      'format',
      'png',
      '-Z',
      String(edge * scale),
      'ui/icon.svg',
      '--out',
      join(icons, filename),
    ]);
  }
run('iconutil', '-c', 'icns', icons, '-o', join(r, 'Friends.icns'));
copyFileSync(process.execPath, join(r, 'node'));
chmodSync(join(r, 'node'), 0o755);
const nodeLicense = join(dirname(process.execPath), '..', 'LICENSE');
if (existsSync(nodeLicense)) copyFileSync(nodeLicense, join(r, 'LICENSE-Node.txt'));
for (const f of ['cli.cjs', 'public', 'NOTICES.txt'])
  if (existsSync(join('dist', f))) cpSync(join('dist', f), join(r, f), { recursive: true });
if (existsSync('LICENSE')) copyFileSync('LICENSE', join(r, 'LICENSE'));
cpSync('plugins/agent-space', join(local, 'plugins', 'agent-space'), { recursive: true });
copyFileSync('.agents/plugins/marketplace.json', join(local, '.agents/plugins/marketplace.json'));
run(
  'xcrun',
  'swiftc',
  '-swift-version',
  '5',
  '-parse-as-library',
  '-target',
  process.arch === 'arm64' ? 'arm64-apple-macosx14.0' : 'x86_64-apple-macosx14.0',
  '-O',
  '-module-cache-path',
  cache,
  'macos/Friends.swift',
  'macos/InviteClipboard.swift',
  'macos/Background.swift',
  'macos/ApprovalNotifications.swift',
  '-o',
  join(bin, 'Friends'),
);
if (process.argv.includes('--developer-id')) {
  const signer = process.env.AGENT_SPACE_SIGN_ID;
  if (!signer || !/^[A-F0-9]{40}$/.test(signer) || host)
    throw Error('Select one Developer ID on the release Mac.');
  const sign = ['--force', '--options', 'runtime', '--timestamp', '--sign', signer];
  // V8 uses JIT memory. Only the embedded Node runtime receives this entitlement.
  run(
    '/usr/bin/codesign',
    ...sign,
    '--identifier',
    'org.agentspace.selfhosted.node',
    '--entitlements',
    'macos/Node.entitlements',
    join(r, 'node'),
  );
  run('/usr/bin/codesign', ...sign, stage);
} else {
  run('codesign', '--force', '--sign', '-', join(r, 'node'));
  run('codesign', '--force', '--sign', '-', stage);
}
run('codesign', '--verify', '--deep', '--strict', stage);
if (existsSync(app)) {
  const id = execFileSync(
    'plutil',
    ['-extract', 'CFBundleIdentifier', 'raw', join(app, 'Contents', 'Info.plist')],
    { encoding: 'utf8' },
  ).trim();
  if (id !== meta.CFBundleIdentifier) throw Error('The build location is occupied by a different app.');
  rmSync(app, { recursive: true });
}
renameSync(stage, app);
console.log('Verified local macOS build · ' + app);
