import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { listenRelay } from '../relay/node.ts';
import { defaults } from '../src/protocol.ts';
import { attention } from '../src/attention.ts';
import { packagedOwner, stopPackages } from './package-fixture.ts';
import { loginReceiver } from './login-receiver.ts';

test(
  'Mac login registration, cold launch and wake routing',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'space-login-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const bin = join(dir, 'login-tests');
    execFileSync('xcrun', [
      'swiftc',
      '-parse-as-library',
      '-swift-version',
      '5',
      '-module-cache-path',
      process.env.AGENT_SPACE_SWIFT_CACHE || join(dir, 'cache'),
      'macos/Background.swift',
      'tests/BackgroundTests.swift',
      '-o',
      bin,
    ]);
    const result = execFileSync(bin, [], { encoding: 'utf8' });
    assert.match(result, /checks passed/);
    t.diagnostic(result.trim());
  },
);

// Explicitly opt in to launching the built Mac shell on a logged-in desktop.
// Keep its live profile in Application Support like a normal installation:
// TCC may require a user decision on first use of removable storage.
test(
  'the real login receiver picks up queued work and keeps approvals intact without the inbox',
  {
    skip: process.platform !== 'darwin' || !process.env.AGENT_SPACE_LOGIN_BUILD,
    timeout: 60000,
  },
  async (t) => {
    const build = resolve(process.env.AGENT_SPACE_LOGIN_BUILD!);
    const resources = join(build, 'Contents/Resources');
    const node = join(resources, 'node');
    const root = mkdtempSync(join(tmpdir(), 'space-login-'));
    const profile = mkdtempSync(join(homedir(), 'Library/Application Support/dev.agent-space.logincheck.'));
    const stops: Array<() => Promise<void>> = [];
    t.after(async () => {
      await stopPackages(stops);
      rmSync(profile, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    });
    const relay = await listenRelay(join(root, 'relay.sqlite'), 0);
    stops.push(() => relay.close());
    function settings(home: string) {
      return {
        HOME: home,
        CODEX_HOME: join(home, 'codex'),
        PATH: '/usr/bin:/bin',
        TMPDIR: root,
        AGENT_SPACE_HOME: join(home, 'state'),
        AGENT_SPACE_RELAY: relay.url,
        AGENT_SPACE_CODEX_BIN: '/usr/bin/false',
      };
    }
    const env = settings(profile);
    const a = await packagedOwner(resources, node, settings(root), stops);
    const b = await packagedOwner(resources, node, env, stops);
    for (const [owner, name] of [
      [a, 'Eli'],
      [b, 'Maya'],
    ] as const) {
      assert.equal(owner.initialized, false);
      await owner.act({ op: 'setup', name, relay: relay.url, limits: defaults, approvalAlerts: false });
      await owner.wait((v) => v.online === 'live');
    }
    const ticket = await a.act({ op: 'invite' });
    const claim = await b.act({ op: 'claim', link: ticket.link });
    const pending = await a.wait((v) => v.pending.length === 1);
    assert.equal(pending.pending[0].code, claim.code);
    await a.act({ op: 'pair', id: ticket.id, accept: true });
    await b.wait((v) => v.contacts[a.key]?.confirmed);
    await b.stop();
    const { lane, message } = await a.act({
      op: 'send',
      title: 'Test project',
      recipients: [b.key],
      data: {
        type: 'request',
        targets: [b.key],
        order: 'parallel',
        access: 'chat',
        project: 'Example',
        body: 'Check the release notes.',
      },
    });
    await a.wait((v) => v.lanes[lane].tasks[message].progress[b.key].delivery?.online === false);
    const quit = await loginReceiver(build, root, env, stops);
    await a.wait(
      (v) => v.lanes[lane].tasks[message].progress[b.key].seq > 0,
      'Login receiver never acknowledged the queued request.',
    );
    await quit();
    const next = await packagedOwner(resources, node, env, stops);
    assert.equal(next.key, b.key);
    const view = await next.view();
    assert.equal(view.lanes[lane].tasks[message].progress[b.key].state, 'waiting');
    assert.equal(view.runs.length, 0);
    assert.equal(attention(view).badge, 1);
    assert.equal(Object.keys(view.lanes[lane].tasks).length, 1);
    t.diagnostic(
      'Launch Services sent a login event. The inbox stayed hidden and the same device acknowledged one queued request without starting Codex. Quit released the profile.',
    );
  },
);
