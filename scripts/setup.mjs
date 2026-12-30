// One entry point for an authorized, reviewed source checkout.
// Setup never creates a login item, confirms a pairing or upgrades an existing application.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import assert from 'node:assert/strict';
import { checkRelay } from '../src/relay-check.ts';
const { values } = parseArgs({
  options: {
    relay: { type: 'string' },
    name: { type: 'string' },
    portable: { type: 'boolean' },
    'invite-stdin': { type: 'boolean' },
  },
});
assert(values.name, 'Provide a display name with --name.');
const server = values.relay ?? process.env.AGENT_SPACE_RELAY;
assert(server, 'Provide --relay with your team’s server address. See docs/self-hosting.md.');
const relay = await checkRelay(server);
process.env.AGENT_SPACE_RELAY = relay;
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const flags = ['setup', '--name', values.name];
const ask = values['invite-stdin'];
function run(bin, ...args) {
  const proc = spawnSync(bin, args, { stdio: ['ignore', 'inherit', 'inherit'] });
  if (proc.status !== 0) throw Error('Check ' + bin + ' before retrying.');
}
function finish(bin, script, portable) {
  const args = ['--disable-warning=ExperimentalWarning', script, ...flags];
  if (portable) args.push('--portable');
  if (ask) args.push('--invite-stdin');
  const p = spawnSync(bin, args, { stdio: 'inherit' });
  process.exitCode = p.status ?? 1;
}
process.umask(0o077);
const mac = process.platform === 'darwin' && !values.portable;
if (!mac && ask)
  throw Error(
    'For portable pairing, start without --invite-stdin and use the join command in a second terminal.',
  );
if (mac) {
  const name = 'Agent Space.app';
  const home = join(homedir(), 'Applications');
  const target = join(home, name);
  const occupied = (path) => !!lstatSync(path, { throwIfNoEntry: false });
  assert(
    !occupied(target) && !occupied(join('/Applications', name)),
    'An application already exists. Use the installed Agent Space plugin or open your known copy and choose Connect Codex.',
  );
  run(process.execPath, 'scripts/build.mjs');
  const account = execFileSync(process.execPath, ['dist/cli.cjs', 'codex-path'], {
    encoding: 'utf8',
  }).trim();
  assert(account.startsWith('/'), 'Install the Codex CLI and sign in with ChatGPT first.');
  process.env.AGENT_SPACE_CODEX_BIN = account;
  run(process.execPath, 'dist/cli.cjs', 'doctor');
  run(process.execPath, 'scripts/mac.mjs');
  mkdirSync(home, { recursive: true });
  const built = resolve(process.env.AGENT_SPACE_BUILD_DIR || 'build', name);
  run('/usr/bin/codesign', '--verify', '--deep', '--strict', built);
  const temp = mkdtempSync(join(home, '.friends-'));
  try {
    const next = join(temp, name);
    run('/usr/bin/ditto', built, next);
    assert(!occupied(target), 'An installation already exists.');
    run('/bin/mv', '-n', next, target);
    assert(!existsSync(next), 'Another installation appeared. Check it before continuing.');
    run('/usr/bin/diff', '-qr', built, target);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  const plist = join(target, 'Contents/Info.plist');
  const meta = (k) =>
    execFileSync('/usr/bin/plutil', ['-extract', k, 'raw', plist], { encoding: 'utf8' }).trim();
  assert(
    lstatSync(target).isDirectory() &&
      meta('CFBundleIdentifier') === 'org.agentspace.selfhosted' &&
      meta('CFBundleShortVersionString') === version,
    'Another app or version exists. Do not overwrite it.',
  );
  run('/usr/bin/codesign', '--verify', '--deep', '--strict', target);
  const dir = join(target, 'Contents/Resources');
  const node = join(dir, 'node'),
    cli = join(dir, 'cli.cjs');
  run(
    '/usr/bin/open',
    '--env',
    'AGENT_SPACE_CODEX_BIN=' + account,
    '--env',
    'AGENT_SPACE_RELAY=' + relay,
    target,
  );
  finish(node, cli, false);
} else {
  run(process.execPath, 'scripts/build.mjs');
  finish(process.execPath, resolve('dist/cli.cjs'), true);
}
