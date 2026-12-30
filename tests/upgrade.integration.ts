// Two shipped versions, disposable identities, no login, grants or model calls.
// The old app issues an invitation. Its owner upgrades before the recipient joins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { listenRelay } from '../relay/node.ts';
import { defaults, validateRelay, workspaceRequirement } from '../src/protocol.ts';
import manifest from '../package.json' with { type: 'json' };
import { packagedOwner, packagedPlugin, stopPackages } from './package-fixture.ts';

function build(path?: string) {
  assert(path, 'Choose verified older and candidate packages. See docs/acceptance.md.');
  const dir = resolve(path);
  const modern = join(dir, 'marketplace/plugins/agent-space');
  const plugin = existsSync(modern) ? modern : join(dir, 'marketplace/plugins/codex-friends');
  const version: string = JSON.parse(readFileSync(join(plugin, 'plugin.json'), 'utf8')).version;
  const node = join(dir, 'node');
  return {
    dir,
    version,
    command: existsSync(node) ? node : process.execPath,
    bridge: join(plugin, 'bridge.cjs'),
  };
}

test(
  'old invitation → sender upgrades → offline exchange → recipient upgrades',
  { timeout: 130000 },
  async (t) => {
    const old = build(process.env.AGENT_SPACE_OLDER_BUILD);
    const next = build(process.env.AGENT_SPACE_CANDIDATE_BUILD);
    assert.notEqual(old.version, next.version, 'Use different package versions.');
    const root = mkdtempSync(join(tmpdir(), 'friends-upgrade-'));
    const stops: (() => Promise<void>)[] = [];
    t.after(async () => {
      await stopPackages(stops);
      rmSync(root, { recursive: true, force: true });
    });
    let relay = process.env.AGENT_SPACE_TEST_RELAY;
    if (!relay) {
      const service = await listenRelay(join(root, 'relay.sqlite'), 0);
      stops.push(() => service.close());
      relay = service.url;
    }
    relay = validateRelay(relay);
    t.diagnostic(
      old.version +
        ' → ' +
        next.version +
        ' · ' +
        (process.env.AGENT_SPACE_TEST_RELAY ? 'selected relay' : 'loopback'),
    );

    async function open(name: string, pkg: ReturnType<typeof build>, fresh = false) {
      const home = join(root, name);
      if (fresh) mkdirSync(home, { mode: 0o700 });
      const env = {
        HOME: home,
        TMPDIR: root,
        PATH: process.env.PATH || '',
        AGENT_SPACE_HOME: join(home, 'friends'),
        CODEX_HOME: join(home, 'codex'),
        AGENT_SPACE_CODEX_BIN: join(home, 'no-model-for-this-test'),
      };
      const owner = await packagedOwner(pkg.dir, pkg.command, env, stops);
      assert.equal(owner.initialized, !fresh);
      if (fresh) await owner.act({ op: 'setup', name, relay, limits: defaults });
      await owner.wait((s) => s.online === 'live', 'Companion did not connect.');
      const plugin = await packagedPlugin(
        { command: pkg.command, args: [pkg.bridge], env, cwd: home },
        pkg.version,
        stops,
      );
      assert(
        (await plugin.call('friends_list')).me === owner.key,
        'Plugin connected to the wrong profile.',
      );
      return {
        ...owner,
        call: plugin.call,
        async close() {
          await plugin.close();
          await owner.stop();
        },
      };
    }

    const previous = await open('Rowan', old, true);
    const invite = await previous.act({ op: 'invite' });
    await previous.close();
    const sender = await open('Rowan', next);
    assert(sender.key === previous.key, 'Sender identity changed.');
    const other = await open('Robin', old, true);
    const claim = await other.act({ op: 'claim', link: invite.link });
    const pending = await sender.wait(
      (s) => s.pending.length === 1,
      'Could not redeem the pre-upgrade invitation.',
    );
    assert(claim.code && claim.code === pending.pending[0].code, 'The comparison codes differed.');
    assert.equal((await sender.call('friends_list')).friends.length, 0);
    await sender.act({ op: 'pair', id: invite.id, accept: true });
    const paired = await other.wait((s) => s.contacts[sender.key]);
    assert.equal(Object.keys(paired.trust).length, 0);
    assert.equal(paired.runs.length, 0);
    await other.close();

    // Wait for the relay receipt, not the initial local "waiting" state.
    // The candidate's hints must survive offline delivery to an older app
    // whose request schema rejects unknown fields. Keep archived pairs usable.
    const currentSender = next.version === manifest.version;
    const ask = {
      submission: randomUUID(),
      body: currentSender
        ? 'Build the exporter and check for a CSV header.'
        : 'Does the CSV export include a header?',
      ...(currentSender && {
        project: 'Orchard',
        repository: 'example/orchard',
        needsWorkspace: true,
      }),
      recipients: [other.key],
      waitSeconds: 0,
    };
    const { lane, task } = (await sender.call('friends_ask', ask)).requests[0];
    const retry = (await sender.call('friends_ask', ask)).requests[0];
    assert(retry.task === task && retry.lane === lane, 'Retry created another request.');
    await sender.wait((s) => s.waiting === 0, 'Relay did not acknowledge the offline request.');
    const queued = await sender.call('friends_read', { lane, task });
    assert.equal(queued.tasks[0].progress[0].state, 'offline_queued');

    const receiver = await open('Robin', old);
    const inbox = await receiver.wait(
      (s) => s.lanes[lane]?.tasks[task]?.progress[other.key]?.state === 'waiting',
    );
    assert.equal(inbox.lanes[lane].messages.length, 1);
    if (currentSender) {
      const request = inbox.lanes[lane].tasks[task].request;
      assert.equal(request.project, 'Orchard');
      assert.equal(request.body, ask.body + '\n\nRepository · example/orchard' + workspaceRequirement);
      assert.equal(request.access, 'chat');
      assert.equal(Object.keys(inbox.trust).length, 0);
      assert.equal(inbox.runs.length, 0);
    }
    await sender.wait(
      (s) => s.lanes[lane].tasks[task].progress[other.key].seq === 1,
      'No signed receipt from the recipient.',
    );
    const arrived = await sender.call('friends_read', { lane, task });
    assert.equal(arrived.tasks[0].progress[0].state, 'waiting');
    const answer = 'Yes. The first row contains column names.';
    await receiver.act({ op: 'reply', lane, task, body: answer });
    await sender.wait((s) => s.lanes[lane].messages.some((m) => m.body === answer));
    const first = await sender.call('friends_read', { lane });
    assert.equal(first.messages.length, 2);
    assert.equal(first.messages[1].body, answer);
    await sender.close();

    const note = { submission: randomUUID(), lane, body: 'We also cover empty exports.' };
    await receiver.call('friends_note', note);
    await receiver.call('friends_note', note);
    const follow = (
      await receiver.call('friends_ask', {
        lane,
        submission: randomUUID(),
        body: 'Check the column names in the guide.',
        waitSeconds: 0,
      })
    ).requests[0];
    assert.equal(follow.lane, lane);
    await receiver.wait((s) => s.waiting === 0);
    const back = await open('Rowan', next);
    const restored = await back.wait(
      (s) =>
        s.lanes[lane].messages.length >= 4 &&
        s.lanes[lane].tasks[follow.task]?.progress[back.key]?.state === 'waiting',
    );
    assert.equal(restored.lanes[lane].messages.length, 4);
    assert.equal(restored.lanes[lane].messages.filter((m) => m.body === note.body).length, 1);
    await back.act({ op: 'decline', lane, task: follow.task });
    const declined = await receiver.wait(
      (s) => s.lanes[lane].tasks[follow.task].progress[back.key].state === 'declined',
    );
    assert.equal(declined.runs.length, 0);
    await receiver.close();

    const updated = await open('Robin', next);
    assert(updated.key === other.key, 'Recipient identity changed.');
    const thread = await updated.call('friends_read', { lane });
    assert.equal(thread.messages.length, 4);
    assert.equal(thread.tasks.length, 2);
    assert.equal(thread.tasks[1].progress[0].state, 'declined');
    assert.equal((await back.view()).runs.length, 0);
    await back.act({ op: 'remove', key: updated.key });
    const removed = await updated.wait((s) => s.lanes[lane].closed);
    assert.equal(removed.runs.length, 0);
    assert.equal(Object.keys(removed.trust).length, 0);
    t.diagnostic('Both upgrades preserved identity and history. No duplicate work, approvals or runs.');
  },
);
