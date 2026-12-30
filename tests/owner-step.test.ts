import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { NativeApprovals } from '../src/native-approvals.ts';
import { attention } from '../src/attention.ts';
import { agentCall } from '../src/agent-api.ts';
import type { DirectAgent, DirectMessage } from '../src/direct.ts';
import { defaults } from '../src/protocol.ts';
import { RunFailure } from '../src/run-failure.ts';
import { Predictable, world, until } from './helpers.ts';

const privateStep = 'Check the pending invitation for the sample project on your Mac.';
function setup() {
  const calls: DirectMessage[] = [];
  const direct: DirectAgent = {
    account: async () => 'local-test-user',
    async run(job, _signal, authorize, check) {
      check('local-test-user');
      authorize('local-test-user');
      calls.push(job);
      const needsOwner = !job.ownerFollowup && job.task !== 'Different request';
      return {
        message: needsOwner ? privateStep : 'The demo is running.',
        ownerStep: needsOwner
          ? job.task === 'Get a human opinion'
            ? 'owner_reply'
            : 'owner_action'
          : undefined,
        needsInput: false,
        thread: job.previous ?? randomUUID(),
        resumed: !!job.previous,
      };
    },
  };
  return Object.assign(new Predictable(), { direct, sessions: calls });
}
const trust = (key: string) => ({
  op: 'full',
  direct: true,
  key,
  versions: [],
  limits: defaults,
  unlimited: true,
});

test('a step only the receiver can take stays local and never raises an approval notification', async (t) => {
  const runner = setup();
  const { a, b, ask } = await world(t, runner);
  const notices: string[] = [];
  const alerts = new NativeApprovals(b, (frame) => {
    if (frame.kind === 'approvals') notices.push(...frame.entries.map((e) => e.task));
  });
  alerts.start();
  t.after(() => alerts.close());
  await b.allowFull(trust(a.data.me));
  const { lane, task, progress } = ask({ body: 'Get the game running and ask the player for feedback.' });
  await until(() => progress(a)?.state === 'review');
  const seq = progress().seq;
  const step = { op: 'continueLocal', lane, task, seq };
  const paused = b.data.lanes[lane].tasks[task];
  const binding = b.data.localThreads![lane];
  assert.equal(paused.draft, undefined);
  assert.equal(paused.reason, privateStep);
  assert.equal(attention(b.view()).badge, 1);
  assert.equal(attention(a.view()).badge, 0);
  assert.equal(JSON.stringify(a.view()).includes(privateStep), false);
  assert.equal(JSON.stringify(b.view()).includes(binding.thread), false);
  for (const who of [a, b]) {
    const result = await agentCall(who, { command: 'friends_read', args: { lane, task, waitSeconds: 0 } });
    assert.equal(JSON.stringify(result).includes(privateStep), false);
    assert.equal(result.tasks[0].progress[0].clarification, undefined);
    assert.equal(result.tasks[0].nextRead, undefined);
  }
  assert.throws(() => a.act({ op: 'answer', lane, task, seq, target: b.data.me, body: 'Continue.' }));
  assert.throws(() => b.act({ op: 'release', lane, task, body: privateStep }));
  assert.throws(() => b.act({ ...step, seq: seq + 1 }));
  b.act({ op: 'pause', paused: true });
  assert.throws(() => b.act(step));
  b.act({ op: 'pause', paused: false });
  assert.equal(b.data.runs.length, 1);
  assert.deepEqual(b.view().continuable, [lane + ':' + task]);
  const hint = 'Use the web fixture in our staging folder.';
  b.act({ ...step, hint });
  assert.throws(() => b.act(step));
  await until(() => progress(a)?.state === 'complete');
  assert.equal(progress(a).message, 'The demo is running.');
  assert.equal(b.data.runs.length, 2);
  assert.equal(runner.sessions[1].previous, binding.thread);
  assert.equal(runner.sessions[1].ownerHint, hint);
  assert.equal(runner.sessions[1].ownerName, 'Maya');
  assert.equal(
    JSON.stringify([a.view(), b.view(), a.data.lanes[lane], b.data.lanes[lane]]).includes(hint),
    false,
  );
  assert.equal(JSON.stringify(runner.sessions[1].history).includes(hint), false);
  assert.equal(b.data.localThreads?.[lane].ownerHint, undefined);
  for (const who of [a, b])
    assert(
      !JSON.stringify(
        await agentCall(who, { command: 'friends_read', args: { lane, task, waitSeconds: 0 } }),
      ).includes(hint),
    );
  assert.equal(runner.sessions[1].ownerFollowup, true);
  assert.equal(runner.sessions[1].workId, runner.sessions[0].workId);
  assert.equal(JSON.stringify(runner.sessions[1].history).includes(privateStep), false);
  assert.equal(attention(b.view()).badge, 0);
  assert.deepEqual(notices, []);
  assert.equal(JSON.stringify(b.data.audit).includes(privateStep), false);
  assert.equal(JSON.stringify(a.view()).includes(privateStep), false);
  assert.deepEqual(b.view().continuable, []);
});

test('a reply quoting a private answer waits locally even on unlimited access', async (t) => {
  const runner = setup();
  const { a, b, ask } = await world(t, runner);
  await b.allowFull(trust(a.data.me));
  const { lane, task, progress } = ask();
  await until(() => progress(a)?.state === 'review');
  const seq = progress().seq;
  const run = runner.direct.run;
  const privateWords = 'Orchid label belongs to the private build';
  runner.direct.run = async (...args) => ({
    ...(await run(...args)),
    message: 'The demo works. ' + privateWords.toUpperCase() + '.',
  });
  b.act({ op: 'continueLocal', lane, task, seq, hint: 'Use the browser. ' + privateWords + '.' });
  await until(() => progress(a)?.state === 'review' && progress(a).seq > seq);
  assert.match(b.data.lanes[lane].tasks[task].reason!, /quoted your private answer/);
  assert.equal(progress(a).message, undefined);
  assert.equal(JSON.stringify(a.view()).toLowerCase().includes('orchid'), false);
  b.act({ op: 'release', lane, task, body: 'The demo works.' });
  await until(() => progress(a)?.state === 'complete');
  assert.equal(progress(a).message, 'The demo works.');
  assert.equal(b.data.localThreads?.[lane], undefined);
});

test('an unavailable local session discards the queued hint and preserves the error label', async (t) => {
  const runner = setup();
  const { a, b, ask } = await world(t, runner);
  await b.allowFull(trust(a.data.me));
  const { lane, task, progress } = ask();
  await until(() => progress(a)?.state === 'review');
  runner.direct.run = async () => {
    throw new RunFailure('resume');
  };
  b.act({ op: 'continueLocal', lane, task, seq: progress().seq, hint: 'Check the Orchid copy.' });
  await until(() => progress(a)?.state === 'failed');
  assert.match(b.data.lanes[lane].tasks[task].reason!, /resume this Codex session/);
  assert.match(progress(a).message!, /didn’t start/);
  assert.equal(b.data.localThreads?.[lane], undefined);
  assert.equal(JSON.stringify([a.view(), b.data]).includes('Orchid'), false);
});

test('spent runs still let the owner reply personally, without sending the private step', async (t) => {
  const runner = setup();
  const { a, b, ask } = await world(t, runner);
  const { lane, task, progress } = ask();
  await until(() => progress()?.state === 'waiting');
  await b.allowAgent({ op: 'allowAgent', lane, task, limits: { ...defaults, lane: 1 } });
  await until(() => progress(a)?.state === 'review');
  assert.deepEqual(b.view().continuable, []);
  assert.throws(() => b.act({ op: 'continueLocal', lane, task, seq: progress().seq }), /No runs/);
  b.act({ op: 'reply', lane, task, body: 'Holding the hook felt natural.' });
  await until(() => progress(a)?.state === 'complete');
  assert.equal(progress(a).message, 'Holding the hook felt natural.');
  assert.equal(JSON.stringify(a.view()).includes(privateStep), false);
  assert.equal(b.data.runs.length, 1);
  assert.equal(b.data.lanes[lane].tasks[task].ownerStep, undefined);
});

test('revocation or replacing the local session prevents a stale continuation', async (t) => {
  const runner = setup();
  const { a, b, ask } = await world(t, runner);
  const rule = await b.allowFull(trust(a.data.me));
  const { lane, task, progress } = ask();
  await until(() => progress(a)?.state === 'review');
  const prior = b.data.localThreads![lane].thread;
  const step = { op: 'continueLocal', lane, task, seq: progress().seq };
  const followup = ask({ body: 'Different request' }, false, lane);
  await until(() => followup.progress(a)?.state === 'complete');
  assert.equal(runner.sessions[1].previous, undefined);
  assert.notEqual(b.data.localThreads![lane].thread, prior);
  assert.deepEqual(b.view().continuable, []);
  assert.throws(() => b.act(step));
  const held = ask();
  await until(() => held.progress(a)?.state === 'review');
  const old = { op: 'continueLocal', lane: held.lane, task: held.task, seq: held.progress().seq };
  b.act({ op: 'revokeFull', key: a.data.me, record: rule.id });
  await until(() => held.progress(a)?.state === 'cancelled');
  assert.throws(() => b.act(old));
  assert.equal(held.progress(a).message, undefined);
  assert.equal(runner.sessions.length, 3);
});

test('a personal opinion can only be supplied by the receiver, even on unlimited access', async (t) => {
  const runner = setup();
  const { a, b, ask } = await world(t, runner);
  await b.allowFull(trust(a.data.me));
  const { lane, task, progress } = ask({ body: 'Get a human opinion' });
  await until(() => progress(a)?.state === 'review');
  assert.equal(b.data.lanes[lane].tasks[task].ownerStep, 'owner_reply');
  assert.equal(b.data.localThreads?.[lane], undefined);
  assert.deepEqual(b.view().continuable, []);
  assert.throws(() => b.act({ op: 'continueLocal', lane, task, seq: progress().seq }));
  assert.equal(progress(a).message, undefined);
  b.act({ op: 'reply', lane, task, body: 'I missed the first hook, then the hold felt natural.' });
  await until(() => progress(a)?.state === 'complete');
  const last = a.data.lanes[lane].messages.at(-1)!;
  assert.equal(last.body, 'I missed the first hook, then the hold felt natural.');
  assert(!last.agent);
  assert.equal(runner.sessions.length, 1);
});
test('an already shared question for the owner can be corrected privately once without a new assignment', async (t) => {
  const runner = setup();
  const hint = 'Use the local sample gallery.';
  runner.direct.run = async (job, _signal, authorize, check) => {
    check('local-test-user');
    authorize('local-test-user');
    runner.sessions.push(job);
    return {
      message:
        job.ownerHint === hint
          ? 'Demo built and tested.'
          : 'The platform is unclear. Maya, which app did you mean?',
      needsInput: !job.ownerFollowup,
      thread: job.previous ?? randomUUID(),
      resumed: !!job.previous,
    };
  };
  const { a, b, ask } = await world(t, runner);
  await b.allowFull(trust(a.data.me));
  const { task, lane, progress } = ask();
  await until(() => progress(a)?.state === 'question');
  const saved = b.data.localThreads![lane].thread;
  assert.deepEqual(b.view().continuable, [lane + ':' + task]);
  assert.deepEqual(a.view().continuable, []);
  const seq = progress(a).seq;
  const cmd = { op: 'continueLocal', lane, task, seq, hint };
  assert.throws(() => a.act(cmd));
  assert.throws(() => b.act({ ...cmd, hint: '' }));
  assert.throws(() => b.act({ ...cmd, seq: seq - 1 }));
  assert.equal(b.data.runs.length, 1);
  b.act(cmd);
  assert.throws(() => b.act(cmd));
  await until(() => progress(a)?.state === 'complete');
  assert.equal(b.data.runs.length, 2);
  assert.equal(b.data.localThreads![lane].thread, saved);
  assert.equal(runner.sessions[1].ownerFollowup, true);
  assert.equal(runner.sessions[1].ownerHint, hint);
  assert.equal(a.data.lanes[lane].messages.filter((m) => m.status === 'question').length, 1);
  assert.equal(JSON.stringify([a.view(), b.view()]).includes(hint), false);
  assert.throws(() => a.act({ op: 'answer', lane, task, seq, target: b.data.me, body: 'Late response.' }));
  assert.equal(progress(a).message, 'Demo built and tested.');
});
test('an owner cannot answer a normal question for their coworker', async (t) => {
  const runner = setup();
  runner.direct.run = async (_job, _signal, authorize, check) => {
    check('local-test-user');
    authorize('local-test-user');
    return {
      message: 'Elijah, which target do you use?',
      needsInput: true,
      thread: randomUUID(),
      resumed: false,
    };
  };
  const { a, b, ask } = await world(t, runner);
  await b.allowFull(trust(a.data.me));
  const { task, lane, progress } = ask();
  await until(() => progress(a)?.state === 'question');
  assert.deepEqual(b.view().continuable, []);
  assert.throws(() =>
    b.act({ op: 'continueLocal', lane, task, seq: progress().seq, hint: 'Wrong audience.' }),
  );
  assert.equal(b.data.runs.length, 1);
});
