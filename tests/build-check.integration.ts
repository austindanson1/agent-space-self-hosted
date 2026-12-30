// Exercise the compiled plugin against an installed-format legacy receiver, then
// upgrade the same disposable profile. Only the account setup uses a scripted CLI.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import manifest from '../package.json' with { type: 'json' };
import { listenRelay } from '../relay/node.ts';
import { attention } from '../src/attention.ts';
import { releaseBuild } from '../src/mac-release.ts';
import { defaults, validateRelay } from '../src/protocol.ts';
import { packagedOwner, packagedPlugin, stopPackages } from './package-fixture.ts';

test(
  'a legacy receiver stays quiet, then answers an app check after upgrading',
  {
    timeout: 75000,
    skip: process.platform !== 'darwin',
  },
  async (t) => {
    const previous = process.env.AGENT_SPACE_OLDER_BUILD;
    assert(previous, 'Provide the 0.8.5 Mac Resources directory.');
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'space-check-')));
    const stops: (() => Promise<void>)[] = [];
    t.after(async () => {
      await stopPackages(stops);
      rmSync(base, { recursive: true, force: true });
    });
    let endpoint = process.env.AGENT_SPACE_TEST_RELAY;
    if (!endpoint) {
      const server = await listenRelay(join(base, 'mail.sqlite'), 0);
      stops.push(() => server.close());
      endpoint = server.url;
    }
    const relay = validateRelay(endpoint);
    const current = process.env.AGENT_SPACE_CANDIDATE_BUILD;
    const expected = { version: manifest.version, build: releaseBuild(manifest.version) };
    async function device(name: string, build: string | undefined, upgrade = false) {
      const home = join(base, name);
      const main = resolve(build ?? 'dist');
      const plugin = resolve(build ? join(build, 'marketplace') : '.', 'plugins/agent-space');
      const version: string = JSON.parse(readFileSync(join(plugin, 'plugin.json'), 'utf8')).version;
      assert.equal(version, build === previous ? '0.8.5' : expected.version);
      const fixture = join(home, 'codex.mjs');
      if (!upgrade) {
        mkdirSync(home, { mode: 0o700 });
        copyFileSync('tests/fixtures/clarification.mjs', fixture);
        chmodSync(fixture, 0o700);
      }
      const env = {
        HOME: home,
        TMPDIR: base,
        PATH: process.env.PATH ?? '',
        AGENT_SPACE_HOME: join(home, 'state'),
        CODEX_HOME: join(home, 'codex'),
        AGENT_SPACE_CODEX_BIN: fixture,
        AGENT_SPACE_HOST_POLICY: '1',
        AGENT_SPACE_MAC_VERSION: version,
        AGENT_SPACE_MAC_BUILD: releaseBuild(version),
      };
      const command = existsSync(join(main, 'node')) ? join(main, 'node') : process.execPath;
      const owner = await packagedOwner(main, command, env, stops);
      assert.equal(owner.initialized, upgrade);
      if (!upgrade) await owner.act({ op: 'setup', name, relay, limits: defaults, approvalAlerts: true });
      await owner.wait((v) => v.online === 'live');
      return { ...owner, plugin, command, home, env };
    }
    const a = await device('Eli', current);
    const b = await device('Maya', previous);
    const { call } = await packagedPlugin(
      { command: a.command, args: [join(a.plugin, 'bridge.cjs')], env: a.env, cwd: a.home },
      expected.version,
      stops,
    );
    assert.deepEqual((await call('friends_list')).localApp, expected);
    const ticket = await a.act({ op: 'invite' });
    const claim = await b.act({ op: 'claim', link: ticket.link });
    const pending = await a.wait((v) => v.pending.length === 1);
    assert.equal(pending.pending[0].code, claim.code);
    await a.act({ op: 'pair', id: ticket.id, accept: true });
    await b.wait((v) => !!v.contacts[a.key]);
    const rule = await b.act({
      op: 'full',
      key: a.key,
      direct: true,
      versions: [],
      unlimited: false,
      limits: defaults,
    });
    const compare = () => call('friends_check_build', { target: b.key, ...expected });
    async function quiet(device: typeof a) {
      const view = await device.view();
      assert.equal(view.runs.length, 0);
      assert.equal(Object.keys(view.lanes).length, 0);
      assert.equal(attention(view).badge, 0);
      assert(!existsSync(join(device.home, 'turns')));
    }
    assert.deepEqual(await compare(), { status: 'unconfirmed', expected });
    await quiet(a);
    await quiet(b);
    t.diagnostic('0.8.5 stayed unconfirmed without an assignment, run or badge.');
    await b.stop();
    const next = await device('Maya', current, true);
    assert.equal(next.key, b.key);
    assert.equal((await next.view()).trust[rule.id].by, a.key);
    // Leave both model executables unavailable during the actual comparison.
    for (const device of [a, next]) rmSync(join(device.home, 'codex.mjs'));
    assert.deepEqual(await compare(), { status: 'matched', expected });
    await quiet(a);
    await quiet(next);
    await next.act({ op: 'revokeFull', record: rule.id, key: a.key });
    assert.deepEqual(await compare(), { status: 'unconfirmed', expected });
    await quiet(a);
    await quiet(next);
    t.diagnostic('Same profiles matched without Codex. Revocation prevented the next reply.');
  },
);
