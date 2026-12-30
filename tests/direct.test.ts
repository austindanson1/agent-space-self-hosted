import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { symlinkSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { workDirectory } from '../src/direct.ts';
import { needsSharingReview } from '../src/disclosure.ts';
import { defaults, WEEK } from '../src/protocol.ts';
import { agentCall } from '../src/agent-api.ts';
import { commands } from '../src/agent-wire.ts';
import { attention } from '../src/attention.ts';
import { receiverStatus } from '../src/receiver-status.ts';
import { NativeApprovals } from '../src/native-approvals.ts';
import type { Companion } from '../src/companion.ts';
import type { DirectAgent, DirectMessage } from '../src/direct.ts';
import { Predictable, world, pair, until } from './helpers.ts';

function local(account = 'member') {
  const calls: DirectMessage[] = [];
  const direct: DirectAgent = {
    account: async () => account,
    async run(job, signal, authorize, check, started) {
      check(account);
      authorize(account);
      started?.();
      calls.push(job);
      if (job.task === 'wait for cancellation')
        await new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true }),
        );
      return {
        thread: job.previous ?? randomUUID(),
        resumed: !!job.previous,
        needsInput: job.task === 'clarify' && calls.length < 4,
        message: job.task === 'held' ? 'Contact vera@example.com' : 'The two checks passed.',
      };
    },
  };
  return Object.assign(new Predictable(), {
    direct,
    sessions: calls,
    switchUser: (value = 'other') => {
      account = value;
    },
  });
}
const trust = (key: string, extra: object = {}) => ({
  op: 'full',
  direct: true,
  key,
  versions: [],
  limits: defaults,
  unlimited: true,
  ...extra,
});

test('new messages, explicit archived follow-up a week later, and revoked trust', async (t) => {
  const runner = local();
  const { a, b, ask } = await world(t, runner);
  const one = ask({ body: 'Check calendar on Sundays', access: 'edit', project: 'Unknown' });
  await until(() => one.progress()?.state === 'waiting');
  assert.equal(runner.sessions.length, 0);
  const rule = await b.allowFull(trust(a.data.me, { cause: { lane: one.lane, task: one.task } }));
  await until(() => one.progress(a)?.state === 'complete');
  const thread = b.data.localThreads![one.lane].thread;
  assert.equal(runner.calls.length, 0);
  assert.equal(runner.sessions[0].previous, undefined);
  assert.equal(attention(b.view()).badge, 0);
  assert.equal(JSON.stringify(b.view()).includes(thread), false);
  const next = ask({ body: 'Check Monday too' });
  await until(() => next.progress(a)?.state === 'complete');
  assert.equal(runner.sessions[1].previous, undefined);
  assert.notEqual(runner.sessions[0].workId, runner.sessions[1].workId);
  assert.notEqual(runner.sessions[0].workId, one.lane);
  assert(!JSON.stringify(b.view()).includes(runner.sessions[0].workId));
  assert.notEqual(b.data.localThreads![next.lane].thread, thread);
  for (const app of [a, b])
    app.store.write((s) => {
      const lane = s.lanes[one.lane];
      lane.updated -= WEEK * 2;
      lane.archived = true;
      for (const m of lane.messages) m.at -= WEEK * 2;
    });
  const found = await agentCall(a, { command: 'friends_list', args: { search: 'maya CALENDAR' } });
  assert.deepEqual(
    found.lanes.map((l: { lane: string }) => l.lane),
    [one.lane],
  );
  const args = { lane: one.lane, body: 'Repeat for Monday', submission: randomUUID(), waitSeconds: 3 };
  const result = await agentCall(a, { command: 'friends_ask', args });
  assert.equal(result.requests[0].progress[0].state, 'complete');
  await agentCall(a, { command: 'friends_ask', args });
  assert.equal(runner.sessions.length, 3);
  assert.equal(runner.sessions[2].previous, thread);
  assert.equal(runner.sessions[2].workId, runner.sessions[0].workId);
  assert.equal(JSON.stringify(result).includes(thread), false);
  assert.equal(
    JSON.stringify(await agentCall(b, { command: 'friends_read', args: { lane: one.lane } })).includes(
      thread,
    ),
    false,
  );
  assert.throws(() => commands.friends_ask.parse({ ...args, threadId: thread }));
  b.act({ op: 'revokeFull', key: a.data.me, record: rule.id });
  assert.equal(b.data.localThreads?.[one.lane], undefined);
  const last = ask({}, false, one.lane);
  await until(() => last.progress()?.state === 'waiting');
  assert.equal(runner.sessions.length, 3);
});

test('two-way Full access keeps sessions local, stays quiet and revokes independently', async (t) => {
  const left = local('first-account'),
    right = local('second-account');
  const { client } = await world(t);
  const a = client('First', left),
    b = client('Second', right);
  await until(() => a.link.state === 'live' && b.link.state === 'live');
  // The two devices can have the same display name. Only the paired keys identify the recipient.
  const notices = new Map<Companion, string[]>();
  for (const app of [a, b]) {
    app.act({ op: 'setup', name: 'Sam', limits: defaults, relay: app.data.relay, approvalAlerts: true });
    const tasks: string[] = [];
    notices.set(app, tasks);
    const bridge = new NativeApprovals(app, (frame) => {
      if (frame.kind === 'approvals') tasks.push(...frame.entries.map((entry) => entry.task));
    });
    bridge.start();
    t.after(() => bridge.close());
  }
  await pair(a, b);
  const onA = await a.allowFull(trust(b.data.me, { unlimited: false }));
  const onB = await b.allowFull(trust(a.data.me, { unlimited: false }));
  let lane = '';
  async function send(
    from: Companion,
    to: Companion,
    body: string,
    expected: 'complete' | 'waiting' = 'complete',
  ) {
    const args = {
      ...(lane ? { lane } : { recipients: [to.data.me], title: 'Motion timing' }),
      submission: randomUUID(),
      body,
      waitSeconds: 5,
    };
    const ask = () => agentCall(from, { command: 'friends_ask', args });
    const {
      requests: [request],
    } = await ask();
    lane ||= request.lane;
    assert.equal(request.lane, lane);
    const [outcome] = request.progress;
    assert.equal(outcome.who, to.data.me);
    assert.equal(outcome.state, expected);
    if (expected === 'waiting') {
      assert.deepEqual(notices.get(to), [request.task]);
      assert.equal(attention(to.view()).badge, 1);
      return;
    }
    assert.equal(outcome.receipt.approvalRequestedMs, undefined);
    assert.ok(outcome.receipt.codexStartedMs >= outcome.receipt.queuedMs);
    assert.deepEqual(notices.get(to), []);
    assert.equal(attention(to.view()).badge, 0);
    // A sender recovering the same submission must see the same request and a single agent reply.
    assert.equal((await ask()).requests[0].task, request.task);
    const read = await agentCall(from, { command: 'friends_read', args: { lane, task: request.task } });
    assert.equal(read.messages.length, 2);
    const reply = read.messages[1];
    assert.equal(reply.statusFor, request.task);
    assert.equal(reply.from, to.data.me);
    assert.equal(reply.agent, true);
  }
  await send(a, b, 'Check the timing curve');
  await send(b, a, 'Build the animation');
  const threadA = a.data.localThreads![lane].thread,
    threadB = b.data.localThreads![lane].thread;
  assert.notEqual(threadA, threadB);
  await send(a, b, 'Verify the frame intervals');
  b.act({ op: 'revokeFull', key: a.data.me, record: onB.id });
  assert.equal(b.data.localThreads?.[lane], undefined);
  await send(a, b, 'Check a second sequence', 'waiting');
  await send(b, a, 'Review the remaining frames');
  a.act({ op: 'revokeFull', key: b.data.me, record: onA.id });
  assert.equal(a.data.localThreads?.[lane], undefined);
  await send(b, a, 'Try a different timing curve', 'waiting');
  assert.deepEqual(
    left.sessions.map((job) => job.previous),
    [undefined, threadA],
  );
  assert.deepEqual(
    right.sessions.map((job) => job.previous),
    [undefined, threadB],
  );
  for (const app of [a, b]) assert.equal(app.data.runs.length, 2);
});

test('default working folders are receiver-owned, separate and never follow a symlink', async (t) => {
  const { dir } = await world(t);
  const profile = join(dir, 'receiver');
  const first = randomUUID();
  const cwd = workDirectory(profile, first);
  assert.equal(statSync(cwd).mode & 0o777, 0o700);
  writeFileSync(join(cwd, 'example.txt'), 'one conversation only');
  assert.deepEqual(readdirSync(workDirectory(profile, randomUUID())), []);
  assert.deepEqual(readdirSync(workDirectory(profile, first)), ['example.txt']);
  assert.throws(() => workDirectory(profile, '../outside'));
  const other = randomUUID();
  symlinkSync(dir, join(profile, 'work', other));
  assert.throws(() => workDirectory(profile, other));
});

test('external disk and temporary paths require review, project-relative paths do not', () => {
  for (const text of [
    'Result in `/Volumes/Studio/Alpha`',
    '/volumes/test/file',
    'path=/private/var/folders/a/b',
    '[/Users/test/private]',
    '/var/folders/z/temp',
  ])
    assert.equal(needsSharingReview(text), true);
  assert.equal(needsSharingReview('Updated `src/doorlist.mjs`. All eight scanner tests passed.'), false);
});

test('reading a thread never clears a newer arrival', async (t) => {
  const { a, b, ask } = await world(t);
  const r = ask();
  await until(() => r.progress()?.state === 'waiting');
  const snapshot = () => {
    const { updated, unread } = b.data.lanes[r.lane];
    return { updated, unread };
  };
  const earlier = snapshot();
  a.act({ op: 'send', lane: r.lane, data: { type: 'note', body: 'One more detail.' } });
  await until(() => snapshot().unread > earlier.unread);
  const latest = snapshot();
  b.act({ op: 'mark', lane: r.lane, seen: earlier });
  assert.equal(snapshot().unread, latest.unread);
  b.act({ op: 'mark', lane: r.lane, seen: latest });
  assert.equal(snapshot().unread, 0);
});

test('one-time approval never sweeps in another request and a redacted response cannot reappear through resume', async (t) => {
  const runner = local();
  const { a, b, ask } = await world(t, runner);
  const old = ask({ body: 'Leave this unapproved' });
  const held = ask({ body: 'held' }, false, old.lane);
  await until(() => held.progress()?.state === 'waiting');
  await b.allowAgent({ op: 'allowAgent', lane: held.lane, task: held.task, limits: defaults });
  await until(() => held.progress(a)?.state === 'review');
  assert.equal(old.progress()?.state, 'waiting');
  assert.equal(runner.sessions[0].history.length, 0);
  assert.equal(held.progress(a)?.message, undefined);
  b.act({ op: 'release', lane: held.lane, task: held.task, body: 'Ask the team lead.' });
  await until(() => held.progress(a)?.state === 'complete');
  const later = ask({}, false, held.lane);
  await until(() => later.progress()?.state === 'waiting');
  await b.allowAgent({ op: 'allowAgent', lane: later.lane, task: later.task, limits: defaults });
  await until(() => later.progress(a)?.state === 'complete');
  assert.equal(runner.sessions[1].previous, undefined);
  assert.equal(JSON.stringify(runner.sessions[1]).includes('example.com'), false);
});

test('private access never starts a group agent. Explicit group replies require release', async (t) => {
  const runner = local();
  const { a, b, c, ask } = await world(t, runner);
  await pair(a, c);
  await b.allowFull(trust(a.data.me));
  const request = ask({}, true);
  await until(() => request.progress()?.state === 'waiting');
  assert.equal(runner.sessions.length, 0);
  await b.allowAgent({ op: 'allowAgent', lane: request.lane, task: request.task, limits: defaults });
  await until(() => request.progress(a)?.state === 'review');
  assert.equal(runner.sessions[0].group?.audience.length, 3);
  assert.equal(request.progress(c)?.message, undefined);
  b.act({ op: 'release', lane: request.lane, task: request.task, body: 'The two checks passed.' });
  await until(() => request.progress(c)?.state === 'complete');
  assert.equal(request.progress(a)?.message, 'The two checks passed.');
});

test('a shared question carries only the answer for this assignment into project lookup', async (t) => {
  const first = local(),
    second = local();
  const { a, b, c, ask } = await world(t, first);
  c.executor.runner = second;
  await pair(a, c);
  const { lane, task, progress } = ask({ body: 'clarify', targets: [b.data.me, c.data.me] }, true);
  for (const owner of [b, c]) {
    await until(() => progress(owner, owner.data.me)?.state === 'waiting');
    await owner.allowAgent({ op: 'allowAgent', lane, task, limits: defaults });
    await until(() => progress(owner, owner.data.me)?.state === 'review');
    owner.act({ op: 'release', lane, task, body: 'Which repository?' });
    await until(() => progress(a, owner.data.me)?.state === 'question');
  }
  const reply = (owner: Companion, body: string) =>
    a.act({
      op: 'answer',
      lane,
      task,
      target: owner.data.me,
      seq: progress(a, owner.data.me).seq,
      body,
    });
  const firstReply = reply(b, 'team/aurora');
  const secondReply = reply(c, 'team/dusk');
  await until(() => first.sessions.length === 2 && second.sessions.length === 2);
  await until(() => b.data.lanes[lane].messages.some((m) => m.id === secondReply.message));
  for (const [owner, runner, answer, value] of [
    [b, first, firstReply, 'team/aurora'],
    [c, second, secondReply, 'team/dusk'],
  ] as const) {
    assert.equal(owner.data.lanes[lane].tasks[task].localAnswerId, answer.message);
    assert.deepEqual(
      runner.sessions[1].history.filter((m) => m.answersRequest).map((m) => m.message),
      [value],
    );
  }
});

function chooseAccount(
  b: Companion,
  r: { lane: string; task: string },
  scope: 'once' | 'remember' = 'remember',
) {
  const task = b.data.lanes[r.lane].tasks[r.task];
  return {
    op: 'allowAgent',
    task: r.task,
    lane: r.lane,
    seq: task.progress[b.data.me].seq,
    accountFor: task.grant,
    scope,
  };
}

test('a new sign-in holds the original private request before dispatch, without revoking the original account', async (t) => {
  const runner = local();
  const { a, b, ask } = await world(t, runner);
  const rule = await b.allowFull(trust(a.data.me));
  runner.switchUser();
  const r = ask();
  await until(
    // The sender starts in a local waiting state at sequence zero. Require
    // the receiver's actual account-review event before reading its receipt.
    () =>
      b.data.lanes[r.lane]?.tasks[r.task]?.accountApproval &&
      r.progress(a)?.state === 'waiting' &&
      r.progress(a).seq > 0 &&
      r.progress(a).seq === r.progress()?.seq,
  );
  assert.equal(runner.sessions.length, 0);
  assert.equal(b.data.runs[0].outcome, 'not_started');
  assert.equal(b.view().usage[a.data.me], 0);
  assert.equal(b.view().trust[rule.id].accountCount, 1);
  assert.equal((await receiverStatus(b)).check, 'reviewAccess');
  const action = chooseAccount(b, r);
  const key = b.data.grants[action.accountFor!].pendingAccountKey!;
  assert.ok(key);
  assert.ok(!JSON.stringify(b.view()).includes(key));
  const read = await agentCall(a, { command: 'friends_read', args: { lane: r.lane, task: r.task } });
  assert.doesNotMatch(JSON.stringify(read), /account|sign-in|profile/i);
  assert.equal(read.tasks[0].progress[0].state, 'waiting');
  assert.throws(() => r.allow(), /account/);
  await assert.rejects(
    b.allowAgent({ op: 'allowAgent', lane: r.lane, task: r.task, limits: defaults }),
    /account/,
  );
  await assert.rejects(b.allowAgent({ ...action, seq: action.seq + 1 }), /changed/);
  await assert.rejects(b.allowAgent({ ...action, accountFor: randomUUID() }), /changed/);
  runner.switchUser('third');
  await assert.rejects(b.allowAgent(action), /switched again/);
  runner.switchUser('member');
  await b.allowAgent(action);
  await until(() => r.progress(a)?.state === 'complete');
  await assert.rejects(b.allowAgent(action), /changed/);
  assert.equal(runner.sessions.length, 1);
  assert.equal(b.view().trust[rule.id].accountCount, 1);
  assert.equal(b.view().usage[a.data.me], 1);
});

test('approved accounts share caps and conversation but never resume each other’s private session', async (t) => {
  const runner = local();
  const { a, b, ask } = await world(t, runner);
  const rule = await b.allowFull(
    trust(a.data.me, { unlimited: false, limits: { ...defaults, weekly: 4, lane: 4 } }),
  );
  const first = ask({ body: 'Review the launch note.' });
  await until(() => first.progress(a)?.state === 'complete');
  const request = () => ask({ body: 'Check the next revision.' }, false, first.lane);
  const firstLocal = b.data.localThreads![first.lane];
  runner.switchUser();
  const second = request();
  await until(() => !!b.data.lanes[first.lane]?.tasks[second.task]?.accountApproval);
  const decision = chooseAccount(b, second);
  const answers = await Promise.allSettled([b.allowAgent(decision), b.allowAgent(decision)]);
  assert.equal(answers.filter((r) => r.status === 'fulfilled').length, 1);
  await until(() => second.progress(a)?.state === 'complete');
  const secondLocal = b.data.localThreads![first.lane];
  assert.notEqual(secondLocal.thread, firstLocal.thread);
  assert.notEqual(secondLocal.workId, firstLocal.workId);
  assert.equal(runner.sessions[1].previous, undefined);
  assert.ok(runner.sessions[1].history.some((m) => m.message === 'The two checks passed.'));
  assert.equal((await receiverStatus(b)).check, 'connected');
  assert.equal(b.view().trust[rule.id].accountCount, 2);
  assert.equal(b.view().usage[a.data.me], 2);
  const third = request();
  await until(() => third.progress(a)?.state === 'complete');
  assert.equal(runner.sessions[2].previous, secondLocal.thread);
  runner.switchUser('member');
  const fourth = request();
  await until(() => fourth.progress(a)?.state === 'complete');
  assert.equal(runner.sessions[3].previous, undefined);
  assert.equal(attention(b.view()).badge, 0);
  runner.switchUser();
  const capped = request();
  await until(() => capped.progress(a)?.state === 'limit');
  assert.equal(runner.sessions.length, 4);
  assert.equal(b.view().capped[a.data.me], 4);
  const otherKey = b.data.trust![rule.id].approvedAccounts![0].key;
  assert.ok(!JSON.stringify(b.view()).includes(otherKey));
  assert.ok(!JSON.stringify(b.data.audit).includes(otherKey));
  b.act({ op: 'revokeFull', key: a.data.me, record: rule.id });
  const last = request();
  await until(() => last.progress(a)?.state === 'waiting' && last.progress(a).seq > 0);
  assert.equal(last.progress()?.state, 'waiting');
  assert.equal(last.progress(a).seq, last.progress()?.seq);
  assert.equal(b.data.localThreads?.[last.lane], undefined);
  assert.equal(runner.sessions.length, 4);
});

test('remembering a login applies only to the selected and future requests, invalidating an old edit sheet', async (t) => {
  const runner = local();
  const { a, b, ask } = await world(t, runner);
  const rule = await b.allowFull(trust(a.data.me));
  runner.switchUser('second');
  const older = ask(),
    newer = ask();
  await until(() => [older, newer].every((r) => !!b.data.lanes[r.lane]?.tasks[r.task]?.accountApproval));
  const previous = chooseAccount(b, older);
  await b.allowAgent(chooseAccount(b, newer));
  await until(() => newer.progress(a)?.state === 'complete');
  await assert.rejects(
    b.allowFull(trust(a.data.me, { expected: rule.id, expectedAccountCount: 1, keepAccounts: false })),
    /Approved accounts changed/,
  );
  const future = ask();
  await until(() => future.progress(a)?.state === 'complete');
  assert.deepEqual(chooseAccount(b, older), previous);
  assert.equal(older.progress(a)?.state, 'waiting');
  assert.equal(runner.sessions.length, 2);
  assert.equal(b.view().trust[rule.id].accountCount, 2);
  await b.allowAgent(previous);
  await until(() => older.progress(a)?.state === 'complete');
  assert.equal(b.view().trust[rule.id].accountCount, 2);
  assert.equal(runner.sessions.length, 3);
});

test('native Allow once on a switched account stays local and never grants future requests', async (t) => {
  const runner = local();
  const { a, b, ask } = await world(t, runner);
  const rule = await b.allowFull(trust(a.data.me));
  const notices: { id: string; account?: true }[][] = [];
  const bridge = new NativeApprovals(b, (f) => {
    if (f.kind === 'approvals') notices.push(f.entries);
  });
  bridge.start();
  t.after(() => bridge.close());
  runner.switchUser('private-identity');
  const first = ask();
  await until(() => !!notices.at(-1)?.[0]?.account);
  const alert = notices.at(-1)![0];
  assert.doesNotMatch(JSON.stringify(alert), /private-identity|accountKey|pendingAccountKey/i);
  await Promise.all([bridge.allowOnce(alert.id), bridge.allowOnce(alert.id)]);
  await until(() => first.progress(a)?.state === 'complete');
  assert.equal(runner.sessions.length, 1);
  assert.equal(b.view().trust[rule.id].accountCount, 1);
  const next = ask({}, false, first.lane);
  await until(() => !!b.data.lanes[next.lane]?.tasks[next.task]?.accountApproval);
  const stale = chooseAccount(b, next);
  b.act({ op: 'revokeFull', key: a.data.me, record: rule.id });
  await assert.rejects(b.allowAgent(stale));
  await bridge.allowOnce(alert.id);
  assert.equal(runner.sessions.length, 1);
  assert.equal(next.progress().state, 'cancelled');
  assert.equal(notices.at(-1)?.length, 0);
});

test('additional accounts are opt-in by friend, private and revocable without re-pairing', async (t) => {
  const runner = local();
  const { a, b, c, ask } = await world(t, runner);
  await pair(b, c);
  await pair(a, c);
  const first = await b.allowFull(trust(a.data.me));
  await b.allowFull(trust(c.data.me));
  runner.switchUser('another');
  const shared = await b.allowFull(trust(a.data.me, { expected: first.id, keepAccounts: true }));
  assert.equal(b.view().trust[shared.id].accountCount, 2);
  const good = ask();
  await until(() => good.progress(a)?.state === 'complete');
  const group = ask({}, true);
  await until(() => group.progress()?.state === 'waiting');
  assert.equal(b.data.lanes[group.lane].tasks[group.task].accountApproval, undefined);
  const sent = await agentCall(c, {
    command: 'friends_ask',
    args: {
      recipients: [b.data.me],
      scope: 'private',
      submission: randomUUID(),
      body: 'Look at the note.',
      waitSeconds: 3,
    },
  });
  const held = sent.requests[0];
  assert.ok(b.data.lanes[held.lane].tasks[held.task].accountApproval);
  const single = await b.allowFull(trust(a.data.me, { expected: shared.id, keepAccounts: false }));
  assert.equal(b.view().trust[single.id].accountCount, 1);
  runner.switchUser('member');
  const off = ask();
  await until(() => !!b.data.lanes[off.lane]?.tasks[off.task]?.accountApproval);
  assert.ok(b.data.contacts[a.data.me].confirmed);
  assert.equal(runner.sessions.length, 1);
});

test('a failed turn reports possible side effects without disclosing an error or starting another run', async (t) => {
  const runner = local();
  runner.direct.run = async (_, __, authorize, check) => {
    check('member');
    authorize('member');
    throw Error('unreleased diagnostics: fixture-private/client-file');
  };
  const { a, b, ask } = await world(t, runner);
  await b.allowFull(trust(a.data.me));
  const { task, lane, progress } = ask();
  await until(() => progress(a)?.state === 'failed');
  const view = await agentCall(a, { command: 'friends_read', args: { task, lane, waitSeconds: 0 } });
  const serialized = JSON.stringify(view);
  assert.match(serialized, /No result was confirmed/);
  assert.equal(view.tasks[0].progress[0].receipt.codexStartedMs, undefined);
  assert.doesNotMatch(serialized, /diagnostics|client-file|fixture-private/);
  assert.equal(b.data.runs.length, 1);
  assert.equal(b.data.runs[0].started, true);
  assert.equal(b.data.localThreads?.[lane], undefined);
});

test('custom permissions never silently upgrade. Limits and revocation apply to ordinary Codex', async (t) => {
  const runner = local();
  const { a, b, ask } = await world(t, runner);
  const custom = await b.allowFull({ ...trust(a.data.me), direct: undefined });
  const baseline = ask();
  await until(() => baseline.progress(a)?.state === 'complete');
  assert.equal(runner.sessions.length, 0);
  assert.equal(runner.calls.length, 1);
  const rule = await b.allowFull(
    trust(a.data.me, { unlimited: false, expected: custom.id, limits: { ...defaults, lane: 1 } }),
  );
  const one = ask();
  await until(() => one.progress(a)?.state === 'complete');
  const two = ask({}, false, one.lane);
  await until(() => two.progress(a)?.state === 'limit');
  assert.equal(runner.sessions.length, 1);
  const always = await b.allowFull(trust(a.data.me, { expected: rule.id }));
  const running = ask({ body: 'wait for cancellation' });
  await until(() => runner.sessions.length === 2);
  b.act({ op: 'revokeFull', key: a.data.me, record: always.id });
  await until(() => running.progress(a)?.state === 'cancelled');
  assert.equal(running.progress(a)?.message, undefined);
  assert.equal(b.data.localThreads?.[running.lane], undefined);
});

test('unlimited friends can clarify beyond three turns, keep context when adjusting a cap and stop on revocation', async (t) => {
  const runner = local();
  const { a, b, ask } = await world(t, runner);
  const firstGrant = await b.allowFull(trust(a.data.me));
  const q = ask({ body: 'clarify' });
  let seq = 0;
  for (const body of ['US', 'Thursday', 'All devices']) {
    await until(() => q.progress(a)?.state === 'question' && q.progress(a).seq > seq);
    seq = q.progress(a).seq;
    a.act({ op: 'answer', lane: q.lane, task: q.task, target: b.data.me, seq, body });
  }
  await until(() => q.progress(a)?.state === 'complete');
  const binding = b.data.localThreads![q.lane];
  assert.equal(runner.sessions.length, 4);
  assert(runner.sessions.slice(1).every((i) => i.previous === binding.thread));
  assert.equal(runner.sessions[3].history.at(-1)?.message, 'All devices');
  assert.deepEqual(
    runner.sessions.map((job) => job.history.filter((m) => m.answersRequest).map((m) => m.message)),
    [[], ['US'], ['Thursday'], ['All devices']],
  );
  const unrelated = ask({ body: 'Check a different project.' }, false, q.lane);
  await until(() => unrelated.progress(a)?.state === 'complete');
  assert(!runner.sessions.at(-1)!.history.some((m) => m.answersRequest));
  const next = await b.allowFull(
    trust(a.data.me, { expected: firstGrant.id, unlimited: false, limits: { ...defaults, lane: 8 } }),
  );
  assert.equal(b.data.localThreads![q.lane].thread, binding.thread);
  b.act({ op: 'revokeFull', key: a.data.me, record: next.id });
  assert.equal(b.data.localThreads?.[q.lane], undefined);
});
