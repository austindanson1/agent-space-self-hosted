// Exercise the installed local marketplace from five independent CODEX_HOMEs.
// No real inbox, login, credentials, remote relay, model or account switching.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { listenRelay } from '../relay/node.ts';
import { defaults } from '../src/protocol.ts';
import manifest from '../package.json' with { type: 'json' };
import { packagedOwner, packagedPlugin, stopPackages } from './package-fixture.ts';

for (const slug of ['agent-space', 'codex-friends'])
  test(
    slug + ' · independent Codex homes share a chosen inbox and one submission without access grants',
    {
      timeout: 120000,
      skip: process.platform === 'win32',
    },
    async (t) => {
      const base = realpathSync(mkdtempSync(join(tmpdir(), 'space-homes-')));
      const stops: Array<() => Promise<void>> = [];
      t.after(async () => {
        try {
          await stopPackages(stops);
        } finally {
          rmSync(base, { recursive: true, force: true });
        }
      });
      const temp = join(base, 'tmp');
      mkdirSync(temp, { mode: 0o700 });
      const relay = await listenRelay(join(base, 'mail.sqlite'), 0);
      stops.push(() => relay.close());
      const main = resolve(process.env.AGENT_SPACE_CANDIDATE_BUILD ?? 'dist');
      const version = existsSync(join(main, 'marketplace'))
        ? JSON.parse(readFileSync(join(main, 'marketplace/plugins/agent-space/plugin.json'), 'utf8'))
            .version
        : manifest.version;
      const runtime = existsSync(join(main, 'node')) ? join(main, 'node') : process.execPath;
      const cli = process.env.AGENT_SPACE_CODEX_BIN || 'codex';
      async function open(name: string) {
        const home = join(base, name);
        mkdirSync(home, { mode: 0o700 });
        const env = {
          HOME: home,
          PATH: process.env.PATH ?? '',
          TMPDIR: temp,
          AGENT_SPACE_HOME: join(home, 'Agent Space'),
          AGENT_SPACE_RELAY: relay.url,
          CODEX_HOME: join(home, 'default'),
          AGENT_SPACE_CODEX_BIN: join(home, 'no-model'),
        };
        const owner = await packagedOwner(main, runtime, env, stops);
        await owner.act({ op: 'setup', name, relay: relay.url, limits: defaults });
        await owner.wait((v) => v.online === 'live');
        return { ...owner, env };
      }
      const a = await open('Eli'),
        b = await open('Maya');
      const invite = await a.act({ op: 'invite' });
      const claim = await b.act({ op: 'claim', link: invite.link });
      const pending = await a.wait((v) => v.pending.length === 1);
      assert.equal(claim.code, pending.pending[0].code);
      await a.act({ op: 'pair', id: invite.id, accept: true });
      await b.wait((v) => !!v.contacts[a.key]);
      const market = join(a.env.AGENT_SPACE_HOME, 'marketplace');
      const catalog = slug + '-local';
      if (slug === 'codex-friends') {
        const folder = join(market, '.agents/plugins');
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        writeFileSync(
          join(folder, 'marketplace.json'),
          JSON.stringify({
            name: catalog,
            plugins: [{ name: slug, source: { source: 'local', path: './plugins/' + slug } }],
          }),
        );
      }
      const clients: Array<Awaited<ReturnType<typeof packagedPlugin>>> = [];
      for (let i = 0; i < 5; i++) {
        const profile = join(a.env.HOME, 'Profile ' + i);
        mkdirSync(profile, { mode: 0o700 });
        const env = { ...a.env, CODEX_HOME: profile, AGENT_SPACE_CODEX_BIN: cli };
        const opts = { cwd: a.env.HOME, env, timeout: 20000, encoding: 'utf8' as const };
        const plugin = (...args: string[]) =>
          JSON.parse(execFileSync(cli, ['plugin', ...args, '--json'], opts));
        if (i === 0) execFileSync(runtime, [join(main, 'cli.cjs'), 'install'], opts);
        else {
          plugin('marketplace', 'add', market);
          plugin('add', slug + '@' + catalog);
        }
        const installed = plugin('list', '--marketplace', catalog).installed;
        assert.equal(installed.length, 1);
        assert.equal(installed[0].enabled, true);
        assert.equal(installed[0].version, version);
        assert.equal(installed[0].source.path, join(market, 'plugins', slug));
        const root = join(profile, 'plugins/cache', catalog, slug, version);
        const config = JSON.parse(readFileSync(join(root, 'mcp.json'), 'utf8')).mcpServers.friends;
        assert.equal(config.env.AGENT_SPACE_HOME, a.env.AGENT_SPACE_HOME);
        assert.equal(config.env.AGENT_SPACE_RUNTIME, runtime);
        assert.equal(config.command, 'sh');
        assert.deepEqual(config.args, ['${PLUGIN_ROOT}/launch.sh']);
        assert.ok(existsSync(join(root, 'skills/ask-friends/SKILL.md')));
        const client = await packagedPlugin(
          {
            command: 'sh',
            args: [join(root, 'launch.sh')],
            cwd: root,
            env: { HOME: env.HOME, PATH: env.PATH, CODEX_HOME: profile, TMPDIR: temp, ...config.env },
          },
          version,
          stops,
        );
        const list = await client.call('friends_list');
        assert.equal(list.me, a.key);
        assert.deepEqual(
          list.friends.map((f: { key: string }) => f.key),
          [b.key],
        );
        clients.push(client);
      }
      const request = {
        submission: 'same-handoff-in-each-profile',
        body: 'Which parts of the controller are you editing?',
        recipients: [b.key],
        waitSeconds: 0,
      };
      const requests = await Promise.all(
        clients.map(async (client) => (await client.call('friends_ask', request)).requests[0]),
      );
      const { lane, task } = requests[0];
      assert.ok(requests.every((r) => r.lane === lane && r.task === task));
      const received = await b.wait(
        (v) => v.lanes[lane]?.tasks[task]?.progress[b.key]?.state === 'waiting',
      );
      assert.equal(Object.keys(received.lanes).length, 1);
      assert.equal(Object.keys(received.lanes[lane].tasks).length, 1);
      for (const client of clients) {
        const view = await client.call('friends_read', { lane, task, waitSeconds: 0 });
        assert.equal(view.tasks.length, 1);
        assert.equal(view.tasks[0].task, task);
      }
      for (const view of [received, await a.view()]) {
        assert.equal(view.runs.length, 0);
        assert.equal(Object.keys(view.trust).length, 0);
        assert.equal(Object.keys(view.grants).length, 0);
      }
      t.diagnostic(
        'Five independent plugin caches, one device key, one friendship, one request, no access or model use.',
      );
    },
  );
