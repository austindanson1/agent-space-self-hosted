// Run only the fixed, offline Node test command. A model cannot choose an
// executable, flags, environment, cwd, or code outside the filtered snapshot.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { looksPrivate, assert } from './protocol.ts';
import { needsSharingReview } from './disclosure.ts';
import type { Check } from './repository.ts';

const sandbox = '/usr/bin/sandbox-exec';
const profile = [
  '(version 1)',
  '(deny default)',
  '(import "dyld-support.sb")',
  '(allow signal (target self))',
  '(allow sysctl-read)',
  '(allow file-read-metadata (literal "/") (literal "/usr") (literal "/dev"))',
  '(allow file-read-metadata file-test-existence (path-ancestors (param "DIR")))',
  '(allow file-read* (subpath "/usr/lib") (subpath "/System/Library") (subpath "/private/var/db/dyld") (subpath "/System/Volumes/Preboot/Cryptexes/OS/usr/lib") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random") (literal (param "EXE")) (subpath (param "DIR")))',
  '(allow process-exec (literal (param "EXE")))',
  '(allow file-map-executable (subpath "/usr/lib") (subpath "/System/Library") (subpath "/System/Volumes/Preboot/Cryptexes/OS/usr/lib") (literal (param "EXE")))',
].join('\n');
export const canTest = () => process.platform === 'darwin' && existsSync(sandbox);
const unavailable = (label: string) => ({ check: { state: 'unavailable' as const, label }, report: label });
export const nodeTest = (p: string) => /(^|\/)(?:.*\.(?:test|spec)|test)\.[cm]?[jt]s$/i.test(p);
export async function runTests(
  files: Map<string, string>,
  signal: AbortSignal,
): Promise<{ check: Check; report: string }> {
  signal.throwIfAborted();
  if (!canTest()) return unavailable('Isolated Node tests unavailable');
  const tests = [...files.keys()].filter(nodeTest);
  if (!tests.length) return unavailable('No Node tests found');
  if (tests.length > 128) return unavailable('Too many test files for the offline runner');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'friends-tests-')));
  try {
    for (const [path, text] of files) {
      assert(
        path.split('/').every((part) => part.length > 0 && !part.startsWith('.') && !/[\\\0]/.test(part)),
        'Invalid snapshot.',
      );
      const file = join(dir, path);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, text, { mode: 0o400, flag: 'wx' });
    }
    const exe = realpathSync(process.execPath);
    // No inherited secrets, writable folders, network, other tools or repository mounts.
    // If the OS does not support this profile, never retry without isolation.
    const args = [
      '-D',
      'EXE=' + exe,
      '-D',
      'DIR=' + dir,
      '-p',
      profile,
      exe,
      '--permission',
      '--allow-fs-read=' + dir,
      '--no-addons',
      '--disable-sigusr1',
      '--no-warnings',
      '--max-old-space-size=128',
      '--test-isolation=none',
      '--test-reporter=spec',
      '--test',
      ...tests.map((x) => './' + x),
    ];
    const { ok, log, why } = await new Promise<{ ok: boolean; log: string; why: string }>((resolve) => {
      const p = spawn(sandbox, args, {
        cwd: dir,
        env: { HOME: dir, TMPDIR: dir, LANG: 'C', TZ: 'UTC' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let log = '',
        why = '';
      const stop = () => {
        if (!why) why = 'Tests stopped';
        p.kill('SIGKILL');
      };
      const timer = setTimeout(() => {
        why = 'Test timeout';
        stop();
      }, 15000);
      signal.addEventListener('abort', stop, { once: true });
      const record = (chunk: Buffer) => {
        if (log.length >= 60000) return;
        log += chunk.toString('utf8');
        if (log.length >= 60000) {
          why = 'Too much test output';
          stop();
        }
      };
      p.stdout.on('data', record);
      p.stderr.on('data', record);
      p.on('error', () => {
        why = 'Sandbox unavailable';
      });
      p.on('close', (code) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        resolve({ ok: code === 0 && !why, log, why });
      });
    });
    signal.throwIfAborted();
    const clean = log
      .replaceAll(dir, '<project>')
      .replaceAll(exe, 'node')
      .replace(/\x1b\[[0-9;]*m/g, '')
      .replace(/[^\P{C}\n\t]/gu, '');
    const report =
      looksPrivate(clean) || needsSharingReview(clean) ? 'Test output withheld.' : clean.slice(-5500);
    const passed = ok && /(?:^|\n)ℹ pass [1-9]\d*\s/m.test(clean) && /(?:^|\n)ℹ fail 0\s/m.test(clean);
    return {
      check: passed
        ? { state: 'passed', label: 'Node tests passed' }
        : { state: 'failed', label: why || (ok ? 'No passing tests confirmed' : 'Node tests failed') },
      report,
    };
  } catch {
    signal.throwIfAborted();
    return unavailable('Could not run isolated tests');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
