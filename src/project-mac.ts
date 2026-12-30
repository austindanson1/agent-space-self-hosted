// One cold local macOS clone per task. No shared folders, disk passthrough,
// network route, clipboard, sign-in, host shell interpolation or reusable guest.
// The only project input is a tar stream made from validated regular files.
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { createReadStream, mkdirSync, statfsSync, writeFileSync, existsSync, lstatSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { assert } from './protocol.ts';
import { privateLog, TerminalError, type JobResult } from './terminal.ts';
import { verifyTart, pin, type MacTemplate } from './mac-template.ts';
declare const AGENT_SPACE_OFFLINE_SOURCE: string;
const run = promisify(execFile);
const source = async () =>
  typeof AGENT_SPACE_OFFLINE_SOURCE === 'string'
    ? AGENT_SPACE_OFFLINE_SOURCE
    : readFile(new URL('../macos/OfflineMac.c', import.meta.url), 'utf8');
const path = '/usr/bin:/bin:/usr/sbin:/sbin';
type Populate = (
  write: (name: string, content: string | Buffer, executable: boolean) => void,
) => Promise<void>;
type Options = { input?: Buffer; timeout?: number; cleanup?: boolean; limit?: number };
const project = 'cd -P "$HOME/FriendsProject" && test "$PWD" = "$HOME/FriendsProject" || exit 125; ';
const unpack = [
  'set -eu',
  'umask 077',
  'cd "$HOME"',
  'mkdir FriendsProject',
  'cd FriendsProject',
  '/usr/bin/tar -xzf "$HOME/.friends-project.tgz"',
  '/bin/rm "$HOME/.friends-project.tgz"',
  // Seed a new history from just this snapshot. No owner metadata crosses
  // the boundary. git status/diff work normally without a path to a remote.
  'export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1',
  'if /usr/bin/xcode-select -p >/dev/null 2>&1; then ' +
    '/usr/bin/git init --quiet --initial-branch=main --template=; ' +
    '/usr/bin/git config user.name Friends; /usr/bin/git config user.email guest@localhost; ' +
    '/usr/bin/git -c core.compression=1 add -f -- .; ' +
    '/usr/bin/git commit --quiet --allow-empty -m "Local project snapshot"; fi',
].join('; ');
const endpoint =
  'export AGENT_SPACE_PROJECT_MAC=1; export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin; ';
export const guestDevice = /^(?:booted|[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})$/;
export function guestPng(bytes: Buffer) {
  // Pass a bounded inline PNG to the provider. No guest-controlled URL, host
  // file, image decoder or network fetch is involved in this transfer.
  if (
    bytes.length < 45 ||
    bytes.length > 1900000 ||
    !bytes.subarray(0, 16).equals(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')) ||
    !bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex'))
  )
    return;
  const w = bytes.readUInt32BE(16),
    h = bytes.readUInt32BE(20);
  if (w < 1 || h < 1 || w > 4096 || h > 4096 || w * h > 10000000) return;
  return 'data:image/png;base64,' + bytes.toString('base64');
}
export class ProjectMac {
  readonly config: MacTemplate;
  readonly name = 'friends-' + randomBytes(12).toString('hex');
  readonly signal: AbortSignal;
  private dir = '';
  private monitor?: ChildProcess;
  private closed?: Promise<void>;
  private cloneIdentity?: string;
  private ready = false;
  private ended = false;
  private emergency = new AbortController();
  private space?: ReturnType<typeof setInterval>;
  constructor(config: MacTemplate, signal: AbortSignal) {
    this.config = config;
    this.signal = AbortSignal.any([signal, this.emergency.signal]);
  }
  get folder() {
    return join(this.config.storage, 'vms', this.name);
  }
  private env() {
    return {
      PATH: path,
      HOME: this.dir,
      TMPDIR: this.dir,
      TART_HOME: this.config.storage,
      TART_NO_AUTO_PRUNE: '1',
      TART_NO_UPDATE_CHECK: '1',
      TART_NO_TELEMETRY: '1',
    };
  }
  private async tart(args: string[], o: Options = {}) {
    const signal = o.cleanup ? undefined : this.signal;
    signal?.throwIfAborted();
    const child = spawn(this.config.tart, args, {
      cwd: this.dir,
      env: this.env(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const parts: Buffer[] = [],
      err: Buffer[] = [];
    const limit = o.limit ?? 512 * 1024;
    let count = 0,
      failed = false;
    const stop = () => {
      failed = true;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(stop, o.timeout ?? 30000);
    signal?.addEventListener('abort', stop, { once: true });
    const capture = (dest: Buffer[]) => (data: Buffer) => {
      if ((count += data.length) > limit) stop();
      else dest.push(data);
    };
    child.stdout.on('data', capture(parts));
    child.stderr.on('data', capture(err));
    child.stdin.on('error', () => {
      failed = true;
    });
    child.on('error', () => {
      failed = true;
    });
    child.stdin.end(o.input);
    const exit = await new Promise<number | null>((resolve) => child.once('close', resolve));
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    signal?.throwIfAborted();
    if (failed || exit === null)
      throw new TerminalError('The private Mac stopped or exceeded its output limit.');
    return { exit, stdout: Buffer.concat(parts), stderr: Buffer.concat(err) };
  }
  private spaceCheck() {
    for (const dir of [this.dir, this.config.storage]) {
      const st = statfsSync(dir);
      if (st.bavail * st.bsize < 4 * 1024 ** 3)
        throw new TerminalError('More space is needed for the private Mac.');
    }
  }
  private async start(populate: Populate) {
    const { config } = this;
    this.signal.throwIfAborted();
    assert(!this.dir && !this.ended, 'The private Mac stopped.');
    verifyTart(config);
    this.dir = await realpath(await mkdtemp(join(tmpdir(), 'friends-mac-')));
    this.spaceCheck();
    this.space = setInterval(() => {
      try {
        this.spaceCheck();
      } catch {
        this.emergency.abort();
        this.monitor?.stdin?.end();
      }
    }, 2000);
    const c = join(this.dir, 'offline.c'),
      binary = join(this.dir, 'offline'),
      files = join(this.dir, 'project');
    await writeFile(c, await source(), { mode: 0o600, flag: 'wx' });
    const env = {
      ...this.env(),
      COPYFILE_DISABLE: '1',
      CLANG_MODULE_CACHE_PATH: join(this.dir, 'modules'),
    };
    await run('/usr/bin/xcrun', ['clang', '-Os', c, '-o', binary], {
      cwd: this.dir,
      signal: this.signal,
      env,
      timeout: 30000,
    });
    mkdirSync(files, { mode: 0o700 });
    let bytes = 0,
      count = 0;
    await populate((name, content, execute) => {
      assert(
        name.split('/').every((p) => p && !p.startsWith('.') && !/[\\:\p{C}]/u.test(p)),
        'Invalid guest path.',
      );
      if (++count > 30000 || (bytes += Buffer.byteLength(content)) > 1024 ** 3)
        throw new TerminalError('Project exceeds the private Mac snapshot limit.');
      const file = join(files, name);
      mkdirSync(dirname(file), { mode: 0o700, recursive: true });
      writeFileSync(file, content, { flag: 'wx', mode: execute ? 0o700 : 0o600 });
    });
    const archive = join(this.dir, 'snapshot.tar');
    await run('/usr/bin/tar', ['--no-mac-metadata', '-czf', archive, '-C', files, '.'], {
      env,
      signal: this.signal,
      timeout: 60000,
    });
    assert(!existsSync(this.folder), 'Private Mac name collision.');
    // An aborted clone can still have created its destination. Remember the
    // exact directory before propagating the cancellation so close can clean it.
    try {
      const cloned = await this.tart(['clone', config.template, this.name], { timeout: 120000 });
      assert(!cloned.exit, 'Could not clone the template.');
    } finally {
      this.cloneIdentity = this.currentClone();
    }
    assert(this.cloneIdentity, 'Could not verify the private Mac.');
    assert(pin(config) === config.stamp, 'The template changed while cloning.');
    this.signal.throwIfAborted();
    const monitor = spawn(binary, [config.tart, this.name], {
      env,
      cwd: this.dir,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    this.monitor = monitor;
    monitor.stdin.on('error', () => {});
    monitor.once('error', () => this.emergency.abort());
    this.closed = new Promise((resolve) =>
      monitor.once('close', () => {
        if (!this.ended) this.emergency.abort();
        resolve();
      }),
    );
    const until = Date.now() + 180000;
    while (Date.now() < until) {
      this.signal.throwIfAborted();
      const available = await this.tart(['exec', this.name, '/usr/bin/true'], { timeout: 15000 }).catch(
        () => null,
      );
      if (available?.exit === 0) {
        // The guest agent has no stream backpressure for large archives.
        // Send bounded chunks with an acknowledgement after each write.
        let first = true;
        for await (const chunk of createReadStream(archive, { highWaterMark: 8 * 1024 ** 2 })) {
          const transfer = await this.tart(
            [
              'exec',
              '-i',
              this.name,
              '/bin/sh',
              '-c',
              'set -eu; umask 077; cd "$HOME"; /bin/cat ' + (first ? '>' : '>>') + ' .friends-project.tgz',
            ],
            { input: chunk as Buffer, timeout: 30000 },
          );
          if (transfer.exit) throw new TerminalError('Project transfer to the private Mac failed.');
          first = false;
        }
        const out = await this.tart(['exec', this.name, '/bin/sh', '-c', unpack], { timeout: 120000 });
        if (out.exit !== 0) throw new TerminalError('The private Mac could not open the project.');
        this.ready = true;
        return;
      }
      await delay(1000, undefined, { signal: this.signal });
    }
    throw new TerminalError('The private Mac did not start. Check the Tart guest agent.');
  }
  async shell(command: string, check: boolean, populate: Populate, working = () => {}): Promise<JobResult> {
    this.signal.throwIfAborted();
    const start = Date.now();
    if (!this.ready) await this.start(populate);
    assert(!this.ended, 'Private Mac stopped.');
    working();
    // The command travels as stdin to zsh in the VM. No user-provided text
    // ever becomes a Tart option, host argument, file name or host command.
    const out = await this.tart(
      [
        'exec',
        '-i',
        this.name,
        '/bin/sh',
        '-c',
        project + endpoint + 'exec /bin/zsh -f -e -o PIPE_FAIL -s',
      ],
      { input: Buffer.from(command + '\n'), timeout: 3600000, limit: 4 * 1024 ** 2 },
    );
    const output = privateLog(
      (out.stdout.toString() + '\n' + out.stderr.toString())
        .replace(/\/Users\/[^/\s]+/g, '<guest>')
        .replace(/\/Volumes\//g, '<guest-volumes>/'),
      [this.dir, this.config.storage, this.config.tart],
    );
    return {
      receipt: { command, mac: check ? 'check' : 'shell', exit: out.exit, duration: Date.now() - start },
      output,
    };
  }
  async screen(device: string) {
    assert(this.ready && !this.ended && guestDevice.test(device), 'Choose a running guest Simulator.');
    // Some Xcode releases write a literal file named "-" instead of stdout.
    // Use a temporary file entirely inside the guest and read its bytes there.
    const result = await this.tart(
      [
        'exec',
        this.name,
        '/bin/sh',
        '-c',
        'set -eu\numask 077\ncapture=$(/usr/bin/mktemp -d)\ntrap \'/bin/rm -f "$capture/guest.png"; /bin/rmdir "$capture"\' EXIT\n/usr/bin/xcrun simctl io "$1" screenshot --type=png "$capture/guest.png" >/dev/null 2>&1\ntest ! -L "$capture/guest.png" && test -f "$capture/guest.png" || exit 1\n/bin/cat "$capture/guest.png"',
        'sh',
        device,
      ],
      { timeout: 35000, limit: 2000000 },
    );
    if (!result.exit) return guestPng(result.stdout);
  }
  async read(path: string) {
    assert(this.ready && !this.ended, 'Run a private Mac command first.');
    assert(
      path.length <= 380 && path.split('/').every((p) => p && !p.startsWith('.') && !/[\\:\p{C}]/u.test(p)),
      'Invalid guest path.',
    );
    const out = await this.tart(
      [
        'exec',
        this.name,
        '/bin/sh',
        '-c',
        project +
          'parent=$(/usr/bin/dirname "$1"); while test "$parent" != .; do test ! -L "$parent" || exit 125; parent=$(/usr/bin/dirname "$parent"); done; ' +
          'test ! -L "$1" || exit 125; if test -f "$1"; then printf F; /bin/cat "$1"; elif test ! -e "$1"; then printf D; else exit 125; fi',
        'sh',
        './' + path,
      ],
      { limit: 262145 },
    );
    assert(
      !out.exit && !out.stderr.length && (out.stdout[0] === 70 || out.stdout.equals(Buffer.from('D'))),
      'Could not verify the selected source file.',
    );
    return out.stdout[0] === 68
      ? null
      : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(out.stdout.subarray(1));
  }
  private currentClone() {
    const stat = lstatSync(this.folder, { bigint: true, throwIfNoEntry: false });
    return stat?.isDirectory() ? stat.dev + ':' + stat.ino : undefined;
  }
  async close() {
    if (this.ended) return;
    this.ended = true;
    clearInterval(this.space);
    this.monitor?.stdin?.end();
    try {
      if (this.closed) await this.closed;
      if (this.cloneIdentity && existsSync(this.folder)) {
        if (this.cloneIdentity !== this.currentClone())
          throw new TerminalError('The private Mac folder changed. Check it in Tart.');
        await this.tart(['delete', this.name], { cleanup: true, timeout: 60000 });
        if (existsSync(this.folder)) throw new TerminalError('Check the stopped private Mac in Tart.');
      }
    } finally {
      if (this.dir) await rm(this.dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
