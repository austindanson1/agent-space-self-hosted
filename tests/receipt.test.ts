import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { agentCall } from '../src/agent-api.ts';
import { append } from '../src/events.ts';
import { requestReceipt } from '../src/receipt.ts';
import { speaker } from '../ui/reply-text.ts';
import { until, world } from './helpers.ts';

test('a confirmed start is silent, kept once and distinct from a reservation', async (t) => {
  let started: (() => void) | undefined;
  const finish = Promise.withResolvers<void>();
  const { a, b, ask } = await world(t, {
    label: 'fixture',
    async run(_data, _signal, _authorize, _workspace, onTurnStarted) {
      started = onTurnStarted;
      await finish.promise;
      return { message: 'Checks passed.', edit: null };
    },
  });
  t.after(() => finish.resolve());
  const { lane, task, allow, progress } = ask({ project: '' });
  const read = () => agentCall(a, { command: 'friends_read', args: { lane, task, waitSeconds: 0 } });
  await until(() => progress(a)?.state === 'waiting' && progress(a).seq === 1);
  allow('friend');
  await until(() => progress(a)?.state === 'working' && started);
  const before = await read();
  const original = before.tasks[0].progress[0].receipt;
  assert.ok(original.deviceMs >= 0 && original.queuedMs >= original.approvalRequestedMs);
  assert.ok(original.preparingMs >= original.queuedMs);
  assert.equal(original.codexStartedMs, undefined);
  started!();
  started!();
  await until(() => progress(a).receipt?.codex);
  const confirmed = await read();
  assert.equal(confirmed.version, before.version);
  assert.equal(confirmed.unread, before.unread);
  assert.equal(confirmed.updated, before.updated);
  assert.equal(confirmed.messages.length, 1);
  assert.equal(confirmed.tasks[0].progress[0].seq, before.tasks[0].progress[0].seq + 1);
  assert.ok(confirmed.tasks[0].progress[0].receipt.codexStartedMs >= original.preparingMs);
  finish.resolve();
  await until(() => progress(a)?.state === 'complete');
  const latest = await read();
  assert.notEqual(latest.version, before.version);
  assert.equal(latest.messages.length, 2);
  assert.equal(latest.messages[1].agent, true);
  assert.equal(b.data.runs.length, 1);
  assert.equal(
    latest.tasks[0].progress[0].receipt.codexStartedMs,
    confirmed.tasks[0].progress[0].receipt.codexStartedMs,
  );
  const followup = ask({ body: 'Another check.', project: '' }, false, lane);
  await until(() => followup.progress(a)?.state === 'complete');
  assert.equal(followup.progress(a).receipt?.approval, undefined);
  assert.ok(followup.progress(a).receipt?.queued);
  assert.equal(followup.progress(a).receipt?.codex, undefined);
});

test('only a timeout carries a timer notice, attributed to the app', async (t) => {
  const state = Promise.withResolvers<void>();
  const { a, b, ask } = await world(t, {
    label: 'fixture',
    async run(_data, _signal, _authorize, _workspace, onTurnStarted) {
      onTurnStarted?.();
      await state.promise;
      throw Error('Hidden upstream error');
    },
  });
  const job = ask();
  await until(() => job.progress()?.state === 'waiting');
  job.allow();
  await until(() => job.progress(a)?.receipt?.codex);
  b.store.write((s) => {
    s.lanes[job.lane].tasks[job.task].expires = Date.now() - 1;
  });
  state.resolve();
  await until(() => job.progress(a)?.state === 'cancelled');
  const event = a.data.lanes[job.lane].messages.at(-1)!;
  assert.equal(speaker('Maya', false, event), 'Agent Space');
  assert.match(event.body, /timed out/);
  assert.doesNotMatch(event.body, /upstream/);
  assert.equal(b.data.runs.length, 1);
});

test('older peers, skipped delivery events and late duplicates never manufacture a turn', async (t) => {
  const { a, b, ask } = await world(t);
  const { lane, task, progress } = ask();
  await until(() => progress(a)?.seq === 1);
  a.store.write((s) => {
    const l = s.lanes[lane];
    const status = (seq: number, state: 'working' | 'failed', agent?: true, body?: string) =>
      append(s, l, b.data.me, randomUUID(), { type: 'status', request: task, seq, state, agent, body });
    status(3, 'working');
    status(5, 'failed');
    status(4, 'working', true);
    status(6, 'working', true);
  });
  const p = progress(a);
  assert.equal(p.state, 'failed');
  assert.equal(p.seq, 5);
  assert.ok(p.receipt?.preparing);
  assert.equal(p.receipt?.queued, undefined);
  assert.equal(p.receipt?.codex, undefined);
  const legacy = requestReceipt(42, { seq: 3, state: 'failed', received: 60 });
  assert.equal(legacy.lastStatusMs, 18);
  assert.equal(legacy.deviceMs, undefined);
  assert.equal(legacy.codexStartedMs, undefined);
});
