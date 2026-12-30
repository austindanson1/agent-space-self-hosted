// The receiving Codex chooses a command. The wire protocol has no command field.
// Each invocation starts over from a filtered, staged snapshot. The host never
// opens project output paths or executes project binaries outside the sandbox.
// The optional iPhone renderer receives only a bounded byte stream.
import { spawn, execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  realpathSync,
  mkdirSync,
  symlinkSync,
  writeFileSync,
  statfsSync,
} from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, dirname, delimiter, isAbsolute, basename, relative } from 'node:path';
import { assert, looksPrivate } from './protocol.ts';
import { needsHumanCheck, needsSharingReview } from './disclosure.ts';
import { verifyRepo, type Repo } from './repository.ts';
import { z } from 'zod';

const sandbox = '/usr/bin/sandbox-exec';
export const canUseTerminal = () => process.platform === 'darwin' && existsSync(sandbox);
export const command = z
  .string()
  .trim()
  .min(1)
  .max(1800)
  .refine((v) => !/[\p{C}\u202a-\u202e]/u.test(v) && !looksPrivate(v) && !needsHumanCheck(v));
export type CommandReceipt = {
  command: string;
  mac?: 'shell' | 'check' | 'screen';
  screen?: import('./iphone.ts').ScreenCheck;
  exit: number | null;
  duration: number;
  reason?: string;
};
export type JobResult = { receipt: CommandReceipt; output: string };
export type Toolset = { deps?: string; npm?: string; pnpm?: string };
export class TerminalError extends Error {}
type Write = (name: string, content: string | Buffer, executable: boolean) => void;
type Populate = (write: Write) => Promise<void>;
const tools = [
  '/bin/sh',
  '/bin/bash',
  '/bin/cat',
  '/bin/chmod',
  '/bin/cp',
  '/bin/date',
  '/bin/echo',
  '/bin/expr',
  '/bin/ls',
  '/bin/mkdir',
  '/bin/mv',
  '/bin/pwd',
  '/bin/rm',
  '/bin/rmdir',
  '/bin/sleep',
  '/bin/test',
  ...'awk basename cmp comm cp cut diff dirname du env false file find grep head ln mktemp paste printf readlink realpath sed sort stat tail tee touch tr true uniq wc which xargs'
    .split(' ')
    .map((x) => '/usr/bin/' + x),
];
const bin = tools.map((t) => '(literal "' + t + '")').join(' ');
const rules = [
  '(version 1)',
  '(deny default)',
  '(import "dyld-support.sb")',
  '(allow sysctl-read)',
  '(allow process-fork)',
  '(allow signal (target self))',
  '(deny syscall-unix (syscall-number SYS_setsid SYS_setpgid))',
  '(allow file-read-metadata file-test-existence (literal "/") (literal "/dev") (literal "/bin") (literal "/usr/bin") (literal "/usr") (literal "/private") (literal "/etc"))',
  '(allow file-read* (subpath "/usr/lib") (subpath "/System/Library") (subpath "/usr/share") (subpath "/private/var/db/dyld") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random") (literal "/private/var/select/sh") (literal "/private/etc/localtime") (literal "/private/etc/bashrc"))',
  '(allow file-write* (literal "/dev/null"))',
  '(allow file-map-executable (subpath "/usr/lib") (subpath "/System/Library") (subpath "/System/Volumes/Preboot/Cryptexes/OS/usr/lib"))',
  '(allow file-read* file-map-executable process-exec ' + bin + ')',
  '(allow file-read* file-write* file-test-existence (subpath (param "WORK")))',
  '(allow file-read* process-exec file-map-executable (subpath (param "BIN")) (literal (param "NODE")))',
  '(allow file-read-metadata file-test-existence (path-ancestors (param "WORK")) (path-ancestors (param "BIN")) (path-ancestors (param "NODE")))',
];
const attach = (k: string, execute: boolean) => [
  '(allow file-read-metadata file-test-existence (path-ancestors (param "' + k + '")))',
  '(allow file-read* file-map-executable ' +
    (execute ? 'process-exec ' : '') +
    '(subpath (param "' +
    k +
    '")))',
];
function packageRoot(entry: string, name: 'npm' | 'pnpm') {
  try {
    const resolved = realpathSync(entry);
    const root = dirname(dirname(resolved));
    if (!resolved.endsWith(name === 'npm' ? '/bin/npm-cli.js' : '/bin/pnpm.cjs')) return;
    if (
      basename(root) !== name &&
      !(name === 'pnpm' && /^(\d+\.){2}\d+$/.test(basename(root)) && basename(dirname(root)) === 'pnpm')
    )
      return;
    if (lstatSync(resolved).isFile()) return root;
  } catch {}
}
function locate(name: 'npm' | 'pnpm', manager?: string) {
  // Only resolve known package-manager layouts. Never evaluate repo config or
  // source shell startup files. Corepack downloads are deliberately disabled.
  const pinned = manager?.match(/^pnpm@(\d+\.\d+\.\d+)(?:\+[-a-zA-Z0-9.]+)?$/)?.[1];
  if (name === 'pnpm' && pinned) {
    const candidate = packageRoot(
      join(homedir(), '.cache/node/corepack/v1/pnpm', pinned, 'bin/pnpm.cjs'),
      name,
    );
    if (candidate) return candidate;
  }
  for (const path of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(path)) continue;
    const root = packageRoot(join(path, name), name);
    if (root) return root;
  }
}

export function dependencies(repo: Repo) {
  const path = join(repo.root, 'node_modules');
  try {
    const st = lstatSync(path, { bigint: true });
    assert(st.isDirectory() && realpathSync(path) === path, 'Use a local dependency folder.');
    return st.dev + '/' + st.ino;
  } catch (e: any) {
    if (e?.code === 'ENOENT') return '';
    throw new TerminalError('Use a local dependency folder.');
  }
}
export function resolveTools(repo: Repo, binding: string, manager?: string): Toolset {
  verifyRepo(repo);
  if (dependencies(repo) !== binding)
    throw new TerminalError('Dependencies changed. Review project access again.');
  return {
    deps: binding ? join(repo.root, 'node_modules') : undefined,
    npm: locate('npm'),
    pnpm: locate('pnpm', manager),
  };
}

function setup(directory: string, work: string, toolset: Toolset) {
  const bin = join(directory, 'bin');
  mkdirSync(bin, { mode: 0o700 });
  const node = realpathSync(process.execPath);
  symlinkSync(node, join(bin, 'node'));
  const policy = [...rules];
  const args = ['-D', 'NODE=' + node, '-D', 'WORK=' + work, '-D', 'BIN=' + bin];
  const sensitive = [directory, work, node];
  const wrap = (name: string, body: string) =>
    writeFileSync(join(bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o500, flag: 'wx' });
  for (const key of ['deps', 'npm', 'pnpm'] as const) {
    const path = toolset[key];
    if (!path) continue;
    assert(path === realpathSync(path) && lstatSync(path).isDirectory(), 'Check the local tools.');
    policy.push(...attach(key, key === 'deps'));
    args.push('-D', key + '=' + path);
    sensitive.push(path, relative(join(work, 'project'), path));
    if (key === 'deps') {
      symlinkSync(path, join(work, 'project', 'node_modules'));
      continue;
    }
    if (key === 'npm') {
      wrap('npm', 'exec "$AGENT_SPACE_NODE" "$AGENT_SPACE_NPM/bin/npm-cli.js" "$@"');
      wrap('npx', 'exec "$AGENT_SPACE_NODE" "$AGENT_SPACE_NPM/bin/npx-cli.js" "$@"');
    } else {
      wrap(
        'pnpm',
        'export npm_config_manage_package_manager_versions=false\nexec "$AGENT_SPACE_NODE" "$AGENT_SPACE_PNPM/bin/pnpm.cjs" "$@"',
      );
      wrap('corepack', '[ "$1" = "pnpm" ] || exit 126\nshift\nexec pnpm "$@"');
    }
  }
  const env = {
    PATH: [bin, join(work, 'project', 'node_modules', '.bin'), '/usr/bin', '/bin'].join(':'),
    HOME: join(work, 'home'),
    TMPDIR: join(work, 'tmp'),
    LANG: 'C',
    TZ: 'UTC',
    CI: 'true',
    NO_COLOR: '1',
    npm_config_offline: 'true',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_userconfig: '/dev/null',
    npm_config_update_notifier: 'false',
    npm_config_cache: join(work, 'cache'),
    COREPACK_ENABLE_NETWORK: '0',
    NEXT_TELEMETRY_DISABLED: '1',
    AGENT_SPACE_NODE: node,
    AGENT_SPACE_NPM: toolset.npm,
    AGENT_SPACE_PNPM: toolset.pnpm,
  };
  return { args: [...args, '-p', policy.join('\n')], env, sensitive };
}
export function privateLog(data: string, locations: string[]) {
  let str = data.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').replace(/[^\P{C}\n\t]/gu, '');
  // Build tools use both file URLs and decoded paths. Never pass the
  // user's work folder, Node location or dependency root to a model.
  const roots = new Set(locations.filter(Boolean).flatMap((path) => [path, encodeURI(path)]));
  for (const path of [...roots].sort((a, b) => b.length - a.length))
    str = str.replaceAll('file://' + path, '<local>').replaceAll(path, '<local>');
  if (looksPrivate(str) || needsSharingReview(str) || /\/(?:Users|Volumes|home)\/|(?:\.\.\/){4}/.test(str))
    return 'Local output withheld for privacy.';
  return str.length <= 12000 ? str : str.slice(0, 2300) + '\n…\n' + str.slice(-9500);
}
export async function runTerminal(
  raw: string,
  toolset: Toolset,
  populate: Populate,
  signal: AbortSignal,
  timeout = 180000,
  receivePage?: (document: Buffer) => void,
): Promise<JobResult> {
  signal.throwIfAborted();
  if (!canUseTerminal()) throw new TerminalError('The Mac project terminal is unavailable.');
  const cmd = command.parse(raw);
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'friends-job-')));
  try {
    const work = join(directory, 'work'),
      project = join(work, 'project');
    mkdirSync(work, { mode: 0o700 });
    for (const leaf of ['home', 'project', 'tmp', 'cache']) mkdirSync(join(work, leaf), { mode: 0o700 });
    const stat = statfsSync(work);
    if (stat.bavail * stat.bsize < 2 * 1024 ** 3)
      throw new TerminalError('More space is needed for a private build.');
    let size = 0,
      count = 0;
    await populate((name, content, executable) => {
      if (
        !name
          .split('/')
          .every(
            (p) =>
              p.length > 0 &&
              !p.startsWith('.') &&
              !/^(?:node_modules)$/i.test(p) &&
              !/[\\:\p{C}]/u.test(p),
          )
      )
        throw new TerminalError('Invalid project file.');
      size += Buffer.byteLength(content);
      if (size > 1024 ** 3 || ++count > 30000)
        throw new TerminalError('This project exceeds the terminal snapshot limit.');
      const file = join(project, name);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, content, { mode: executable ? 0o700 : 0o600, flag: 'wx' });
    });
    signal.throwIfAborted();
    const { args, env, sensitive } = setup(directory, work, toolset);
    const processes = execFileSync('/bin/ps', ['-U', String(process.getuid!()), '-o', 'pid='], {
      encoding: 'utf8',
      timeout: 4000,
    })
      .trim()
      .split('\n').length;
    const limit = Math.min(6000, processes + 96);
    const boot =
      'ulimit -c 0 && ulimit -t 200 && ulimit -f 524288 && ulimit -n 4096 && ulimit -u ' +
      limit +
      ' || exit 125\n' +
      (receivePage
        ? '/bin/sh -e -o pipefail -s >&2 && exec /bin/cat ./friends-screen.html'
        : 'exec /bin/sh -e -o pipefail -s');
    const start = Date.now();
    const result = await new Promise<JobResult>((resolve, reject) => {
      signal.throwIfAborted();
      const child = spawn(sandbox, [...args, '/bin/sh', '-c', boot], {
        cwd: project,
        env,
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let output = '',
        reason: string | undefined;
      const group = (how: NodeJS.Signals) => {
        if (child.pid && child.pid > 1)
          try {
            process.kill(-child.pid, how);
          } catch {}
      };
      const stop = () => {
        reason ??= 'Stopped';
        group('SIGKILL');
      };
      const abort = () => {
        stop();
      };
      const timer = setTimeout(() => {
        reason = 'Command timed out';
        stop();
      }, timeout);
      const space = setInterval(() => {
        try {
          const st = statfsSync(directory);
          if (st.bavail * st.bsize < 1024 ** 3) {
            reason = 'Low disk space';
            stop();
          }
        } catch {
          stop();
        }
      }, 1000);
      signal.addEventListener('abort', abort, { once: true });
      const record = (data: Buffer) => {
        if (reason) return;
        output += data.toString('utf8');
        if (output.length > 320000) {
          reason = 'Output limit reached';
          stop();
        }
      };
      const page: Buffer[] = [];
      let bytes = 0;
      if (receivePage) {
        child.stdout.on('data', (data: Buffer) => {
          if (reason) return;
          bytes += data.length;
          if (bytes > 6 * 1024 ** 2) {
            reason = 'iPhone web page exceeds 6 MB';
            stop();
          } else page.push(data);
        });
      } else child.stdout.on('data', record);
      child.stderr.on('data', record);
      child.stdin.on('error', () => {});
      child.on('error', () => {
        reason = 'Terminal unavailable';
      });
      child.once('exit', () => group('SIGKILL'));
      child.once('close', (code) => {
        clearTimeout(timer);
        clearInterval(space);
        signal.removeEventListener('abort', abort);
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        if (/^(sandbox-exec:|sandbox_apply:)/m.test(output) || code === 125)
          reason ??= 'Sandbox unavailable';
        if (receivePage && !reason && code === 0) receivePage(Buffer.concat(page));
        const receipt: CommandReceipt = { command: cmd, exit: code, duration: Date.now() - start, reason };
        resolve({ receipt, output: privateLog(output, sensitive) });
      });
      child.stdin.end(cmd + '\n');
    });
    signal.throwIfAborted();
    return result;
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}

// Stick to observed exit codes. The project defines its own test criteria.
// A later inspection cannot turn a failed check into a passing one.
export function commandCheck(jobs: CommandReceipt[]): import('./repository.ts').Check {
  const last = new Map<string, CommandReceipt>();
  for (const j of jobs) {
    if (j.mac && j.mac !== 'check') continue;
    last.set(
      (j.screen ? 'iphone:' + (j.screen.caseId ?? '') + ':' : j.mac ? 'mac:' : 'terminal:') + j.command,
      j,
    );
  }
  const entries = [...last.values()];
  if (!entries.length) return { state: 'untested', label: 'No commands run' };
  const failed = entries.find(
    (x) =>
      x.exit !== 0 || x.reason || x.screen?.reason || (x.screen && x.screen.completed !== x.screen.total),
  );
  if (failed)
    return {
      state: 'failed',
      label:
        failed.reason ??
        failed.screen?.reason ??
        (failed.screen
          ? 'Incomplete iPhone run'
          : failed.exit === null
            ? 'Command stopped'
            : 'Command exited ' + failed.exit),
    };
  if (entries.every((x) => x.mac === 'check'))
    return {
      state: 'passed',
      label:
        entries.length === 1 ? 'Project Mac check passed' : entries.length + ' Project Mac checks passed',
    };
  const phones = entries.filter((j) => j.screen);
  if (phones.length) {
    const steps = phones.reduce((n, j) => n + j.screen!.completed, 0);
    return {
      state: 'passed',
      label:
        steps +
        ' iPhone step' +
        (steps === 1 ? '' : 's') +
        ' passed' +
        (entries.length > phones.length ? ' + commands' : ''),
    };
  }
  return {
    state: 'passed',
    label: entries.length === 1 ? 'Command succeeded' : entries.length + ' commands succeeded',
  };
}
