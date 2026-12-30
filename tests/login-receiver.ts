import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { createInterface } from 'node:readline';

// Opt-in for a macOS desktop with the local (non-Sparkle) app built. Keep a
// unique bundle ID, profile and URL scheme registration separate from any owner.
export async function loginReceiver(
  build: string,
  home: string,
  env: NodeJS.ProcessEnv,
  stops: Array<() => Promise<void>>,
) {
  assert.equal(process.platform, 'darwin');
  const app = join(home, 'Test Receiver.app');
  assert.equal(existsSync(join(build, 'Contents/Frameworks/Sparkle.framework')), false);
  // A publisher build may require an existing owner-only work-folder bookmark.
  // A fresh, isolated profile cannot supply that local permission.
  const policy = execFileSync(
    '/usr/bin/plutil',
    ['-extract', 'FriendsUseHostPolicy', 'raw', join(build, 'Contents/Info.plist')],
    { encoding: 'utf8' },
  ).trim();
  assert.equal(policy, 'false', 'Use a standard Mac build without publisher settings.');
  const bin = join(home, 'test-login');
  execFileSync('xcrun', [
    'swiftc',
    '-parse-as-library',
    '-swift-version',
    '5',
    '-module-cache-path',
    process.env.AGENT_SPACE_SWIFT_CACHE || join(home, 'cache'),
    'tests/LaunchReceiver.swift',
    '-o',
    bin,
  ]);
  execFileSync('/usr/bin/ditto', [build, app]);
  const info = join(app, 'Contents/Info.plist');
  const modify = (...args: string[]) => execFileSync('/usr/bin/plutil', [...args, info]);
  modify('-replace', 'CFBundleIdentifier', '-string', basename(env.HOME!));
  modify('-remove', 'CFBundleURLTypes');
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app], { stdio: 'pipe' });
  const driver = spawn(bin, [app], {
    env: { ...env, CFFIXED_USER_HOME: env.HOME },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  driver.stdin.on('error', () => {});
  const done = once(driver, 'close');
  let finished = false;
  const quit = async () => {
    if (finished) return;
    finished = true;
    driver.stdin.end('quit\n');
    const [status] = await done;
    assert.equal(status, 0, 'The receiver must stay in the background until quit.');
  };
  stops.push(quit);
  const reader = createInterface({ input: driver.stdout });
  const { value } = await reader[Symbol.asyncIterator]().next();
  assert.equal(value, 'background', 'Expected a quiet launch in the menu bar.');
  return quit;
}
