// Explicitly opt into network tests. No existing profiles or real agent calls are used.
import { test } from 'node:test';
import { agentCall } from '../src/agent-api.ts';
import assert from 'node:assert/strict';
import { world, until, pair } from './helpers.ts';
import { defaults, validateRelay } from '../src/protocol.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const relay = validateRelay(process.env.AGENT_SPACE_TEST_RELAY || '');
test('three synthetic devices: offline queue, exact edit, scoped trust and group handoff', async (t) => {
  const { a, b, c, ask, client, dir } = await world(t, undefined, relay);
  const file = join(dir, 'Plan.md');
  writeFileSync(file, 'Release: TBD');
  b.act({ op: 'project', name: 'Studio', target: file });
  await pair(a, c);
  await b.close();
  const edit = ask({ access: 'edit', body: 'Set a proposed delivery day.' });
  const replay = structuredClone(a.data.outbox.find((x) => x.id === edit.task)!);
  assert(replay);
  await until(() => !a.data.outbox.length, 'Queue did not accept the offline request.', 12000);
  const owner = client('Maya');
  await until(() => edit.progress(owner), 'Assignment lost during reconnect.', 20000);
  const grant = edit.allow('project', true, owner);
  await until(() => edit.progress(a)?.state === 'complete', 'No release confirmation.', 16000);
  assert.equal(readFileSync(file, 'utf8'), 'Release: Friday');
  assert.equal(edit.progress(a).editSaved, true);
  assert.equal(c.data.lanes[edit.lane], undefined);
  a.store.write((s) => s.outbox.push(replay));
  a.act({ op: 'send', lane: edit.lane, data: { type: 'note', body: 'Replay checkpoint.' } });
  await until(
    () => owner.data.lanes[edit.lane].messages.some((m) => m.body === 'Replay checkpoint.'),
    'Replay checkpoint missing',
    15000,
  );
  assert.equal(owner.data.runs.length, 1);
  assert.equal(owner.data.lanes[edit.lane].messages.filter((m) => m.request === edit.task).length, 1);
  await owner.link.stop();
  const next = ask({ access: 'edit', body: 'Try a different day.' });
  await until(() => !a.data.outbox.length, 'Second queue did not settle.', 16000);
  owner.act({ op: 'revoke', grant });
  owner.link.start();
  await until(() => next.progress(owner), 'Second request unavailable', 18000);
  assert.equal(next.progress(owner).state, 'waiting');
  owner.act({ op: 'decline', lane: next.lane, task: next.task });
  const team = ask({ targets: [c.data.me], body: 'Confirm the schedule.' }, true);
  await until(
    () => team.progress(owner, c.data.me) && team.progress(c, c.data.me),
    'Group did not reach both members.',
    18000,
  );
  c.act({
    op: 'approve',
    lane: team.lane,
    task: team.task,
    grant: { scope: 'once', autoShare: true, limits: defaults },
  });
  await until(
    () =>
      team.progress(owner, c.data.me).state === 'complete' &&
      team.progress(a, c.data.me).state === 'complete',
    'Group reply unavailable',
    18000,
  );
  assert.equal(owner.data.runs.length, 1);
  assert.equal(c.data.runs.length, 1);
  assert.equal(a.data.runs.length, 0);
  assert.equal(owner.data.lanes[team.lane].messages.length, 2);
  const quick = await agentCall(a, {
    command: 'friends_ask',
    args: {
      body: 'Which date?',
      recipients: [c.data.me],
      project: 'Studio',
      submission: 'fast-answer-warm-up',
      waitSeconds: 0,
    },
  });
  const { task, lane } = quick.requests[0];
  await until(() => c.data.lanes[lane]?.tasks[task], 'No warm-up request', 12000);
  c.act({ op: 'approve', task, lane, grant: { scope: 'project', autoShare: true, limits: defaults } });
  await until(
    () => a.data.lanes[lane]?.tasks[task].progress[c.data.me].state === 'complete',
    'No warm-up result.',
    12000,
  );
  const inline = await agentCall(a, {
    command: 'friends_ask',
    args: {
      body: 'Confirm the day',
      recipients: [c.data.me],
      project: 'Studio',
      submission: 'return-first-answer',
    },
  });
  assert.equal(inline.requests[0].progress[0].state, 'complete');
  assert.equal(inline.requests[0].progress[0].reply, 'Friday works.');
  await c.close();
  owner.act({ op: 'remove', key: a.data.me });
  await until(
    () => !owner.data.outbox.length && a.data.lanes[team.lane].closed,
    'Closure did not reach creator.',
    15000,
  );
  const observer = client('Leo');
  await until(() => observer.data.lanes[team.lane].closed, 'Returning member did not get closure.', 18000);
  assert.equal(observer.data.runs.length, 3);
  assert.equal(owner.data.runs.length, 1);
});
