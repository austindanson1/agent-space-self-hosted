// Only this app's embedded native harness and fixed Xcode commands run on the
// owner’s Mac. Project code reaches the guest as an in-memory WebKit page.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, statfsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { assert, looksPrivate } from './protocol.ts';
import { needsHumanCheck } from './disclosure.ts';

declare const AGENT_SPACE_SCREEN_SOURCE: string;
const run = promisify(execFile);
const plist =
  '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>CFBundleExecutable</key><string>Screen</string>\n<key>CFBundleIdentifier</key><string>dev.codexfriends.screen</string>\n<key>CFBundleName</key><string>Agent Space Screen</string>\n<key>CFBundlePackageType</key><string>APPL</string>\n<key>CFBundleVersion</key><string>1</string>\n<key>CFBundleShortVersionString</key><string>1.0</string>\n<key>MinimumOSVersion</key><string>17.0</string>\n<key>CFBundleSupportedPlatforms</key><array><string>iPhoneSimulator</string></array>\n<key>UIDeviceFamily</key><array><integer>1</integer></array>\n<key>UIApplicationSceneManifest</key><dict><key>UIApplicationSupportsMultipleScenes</key><false/></dict>\n<key>UILaunchScreen</key><dict/>\n</dict></plist>';
const source = async () => {
  if (typeof AGENT_SPACE_SCREEN_SOURCE === 'string') return AGENT_SPACE_SCREEN_SOURCE;
  // Source-only tests, never resolve files relative to the project being tested.
  return readFile(new URL('../macos/ProjectScreen.swift', import.meta.url), 'utf8');
};
const clean = z
  .string()
  .max(256)
  .refine((s) => !/[\p{C}]/u.test(s) && !looksPrivate(s) && !needsHumanCheck(s));
export const steps = z
  .array(
    z.strictObject({
      op: z.enum(['visible', 'text', 'value', 'tap', 'type', 'absent']),
      selector: clean.min(1),
      value: clean,
    }),
  )
  .min(1)
  .max(32)
  .refine(
    (items) =>
      items.some((s) => ['visible', 'text', 'value'].includes(s.op)) &&
      items.every((s) =>
        s.op === 'text' ? s.value.trim().length > 0 : ['type', 'value'].includes(s.op) || !s.value.length,
      ),
  );
export type Step = z.infer<typeof steps>[number];
export type ScreenCheck = {
  caseId?: string;
  device: string;
  total: number;
  completed: number;
  reason?: string;
};
export const canUseIPhone = () =>
  process.platform === 'darwin' &&
  process.arch === 'arm64' &&
  existsSync('/usr/bin/xcrun') &&
  existsSync('/Applications/Xcode.app/Contents/Developer/usr/bin/simctl');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function selectRuntime(data: unknown) {
  const { runtimes } = z
    .object({
      runtimes: z.array(
        z.object({
          isAvailable: z.boolean(),
          platform: z.string(),
          version: z.string(),
          identifier: z.string(),
          supportedDeviceTypes: z.array(z.object({ identifier: z.string() })).default([]),
        }),
      ),
    })
    .parse(data);
  // Prefer the tested stable pair. Otherwise use an available full-size phone.
  const candidates = runtimes
    .filter(
      (r) =>
        r.isAvailable &&
        r.platform === 'iOS' &&
        /^\d{2}\.\d{1,2}(?:\.\d{1,2})?$/.test(r.version) &&
        parseInt(r.version) >= 17 &&
        r.identifier === 'com.apple.CoreSimulator.SimRuntime.iOS-' + r.version.replaceAll('.', '-'),
    )
    .sort(
      (a, b) =>
        Number(b.version === '26.2') - Number(a.version === '26.2') ||
        b.version.localeCompare(a.version, 'en', { numeric: true }),
    );
  for (const r of candidates) {
    const phone = r.supportedDeviceTypes
      .filter((p) => /^com\.apple\.CoreSimulator\.SimDeviceType\.iPhone-\d{2}$/.test(p.identifier))
      .sort((a, b) => b.identifier.localeCompare(a.identifier, 'en', { numeric: true }))[0];
    if (phone)
      return {
        runtime: r.identifier,
        phone: phone.identifier,
        label: 'iPhone ' + phone.identifier.split('-').at(-1) + ' / iOS ' + r.version,
      };
  }
}
export function readScreenResult(
  output: string,
  nonce: string,
  total: number,
  device: string,
): ScreenCheck {
  const matches = output.split(/\r?\n/).filter((s) => s.startsWith('AGENT_SPACE_SCREEN_' + nonce + ' '));
  const parts = matches[0]?.split(' ');
  const completed = Number(parts?.[1]);
  const status = parts?.[2];
  assert(
    matches.length === 1 &&
      parts.length === 3 &&
      Number.isSafeInteger(completed) &&
      completed >= 0 &&
      (status === 'passed'
        ? completed === total
        : completed < total &&
          [
            'input',
            'rules',
            'navigation',
            'stopped',
            'timeout',
            'selector',
            'present',
            'missing',
            'hidden',
            'text',
            'value',
            'disabled',
            'renderer',
            'unknown',
          ].includes(status)),
    'No iPhone result.',
  );
  return {
    device,
    total,
    completed,
    ...(status === 'passed'
      ? {}
      : { reason: 'iPhone step ' + (completed + 1) + ' failed (' + status + ')' }),
  };
}
export async function runIPhone(
  document: Buffer,
  checks: Step[],
  signal: AbortSignal,
): Promise<ScreenCheck> {
  signal.throwIfAborted();
  checks = steps.parse(checks);
  const fail = (reason: string) => ({ device: 'iPhone', total: checks.length, completed: 0, reason });
  if (!canUseIPhone()) return fail('iPhone Simulator needs Xcode on Apple silicon');
  if (
    document.length > 6 * 1024 * 1024 ||
    !document.length ||
    document.includes(0) ||
    !/<[a-z!]/i.test(document.subarray(0, 2048).toString())
  )
    return fail('Build a self-contained friends-screen.html');
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'friends-ios-')));
  const set = join(dir, 'devices'),
    app = join(dir, 'Screen.app');
  const nonce = randomUUID().replaceAll('-', '');
  const name = 'Agent Space-' + nonce;
  const xcode = async (args: string[], timeout = 30000, cleanup = false) => {
    const { stdout } = await run('/usr/bin/xcrun', args, {
      cwd: dir,
      env: {
        HOME: homedir(),
        PATH: '/usr/bin:/bin',
        TMPDIR: dir,
        DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer',
        CLANG_MODULE_CACHE_PATH: join(dir, 'modules'),
      },
      encoding: 'utf8',
      signal: cleanup ? undefined : signal,
      timeout,
      maxBuffer: 4 * 1024 ** 2,
    });
    return stdout;
  };
  const sim = (args: string[], timeout?: number, cleanup = false) =>
    xcode(['simctl', '--set', set, ...args], timeout, cleanup);
  const devices = async (cleanup = false) => {
    const all = JSON.parse(await sim(['list', 'devices', '-j'], 20000, cleanup));
    const owned = z
      .record(z.string(), z.array(z.object({ udid: z.string().regex(uuid), name: z.string() })))
      .parse(all.devices);
    const list = Object.values(owned).flat();
    assert(
      list.every((d) => d.name === name),
      'Unexpected simulator set.',
    );
    return list;
  };
  let phase = 'prepare the simulator';
  let created = false;
  try {
    const st = statfsSync(dir);
    if (st.bavail * st.bsize < 3 * 1024 ** 3) return fail('More space is needed for iPhone Simulator');
    await mkdir(set, { mode: 0o700 });
    await mkdir(app, { mode: 0o700 });
    const runtime = selectRuntime(JSON.parse(await sim(['list', 'runtimes', '-j'])));
    if (!runtime) return fail('Install an iOS 17 or newer runtime in Xcode');
    const swift = join(dir, 'Screen.swift');
    phase = 'build the private iPhone test host';
    await writeFile(swift, (await source()).replace('<NONCE>', nonce), { mode: 0o600, flag: 'wx' });
    await xcode(
      [
        '--sdk',
        'iphonesimulator',
        'swiftc',
        '-target',
        'arm64-apple-ios17.0-simulator',
        '-swift-version',
        '5',
        '-parse-as-library',
        '-module-cache-path',
        join(dir, 'modules'),
        '-module-name',
        'FriendsScreen',
        swift,
        '-o',
        join(app, 'Screen'),
      ],
      120000,
    );
    await writeFile(join(app, 'Info.plist'), plist);
    await writeFile(join(app, 'document.html'), document);
    await writeFile(join(app, 'checks.json'), JSON.stringify(checks));
    phase = 'create a private iPhone';
    assert(!(await devices()).length, 'Unexpected simulator set.');
    created = true;
    const id = (await sim(['create', name, runtime.phone, runtime.runtime], 60000)).trim();
    assert(uuid.test(id) && (await devices()).some((d) => d.udid === id), 'Missing owned simulator.');
    phase = 'boot the private iPhone';
    await sim(['bootstatus', id, '-b'], 120000);
    phase = 'install the private iPhone test host';
    await sim(['install', id, app], 50000);
    phase = 'confirm the iPhone checks';
    const output = await sim(['launch', '--console', id, 'dev.codexfriends.screen'], 75000);
    return readScreenResult(output, nonce, checks.length, runtime.label);
  } catch {
    signal.throwIfAborted();
    return fail('Could not ' + phase);
  } finally {
    if (created) {
      try {
        for (const d of await devices(true)) {
          await sim(['shutdown', d.udid], 40000, true).catch(() => {});
          await sim(['delete', d.udid], 40000, true);
        }
        assert(!(await devices(true)).length, 'Private device did not close.');
      } catch {
        // Never remove the backing store from under a possibly booted device.
        throw Error('Could not verify cleanup of the private simulator.');
      }
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
