import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type ApprovalNotice, NativeApprovals } from '../src/native-approvals.ts';
import type { Companion } from '../src/companion.ts';
import type { DirectAgent, DirectMessage } from '../src/direct.ts';
import { defaults } from '../src/protocol.ts';
import { pair, Predictable, until, world } from './helpers.ts';

function device(account = async () => 'local-test-account') {
  const runs: DirectMessage[] = [];
  const direct: DirectAgent = {
    account,
    async run(job, _signal, authorize, check) {
      check('local-test-account');
      authorize('local-test-account');
      runs.push(job);
      return { thread: randomUUID(), resumed: false, needsInput: false, message: 'Ready for review.' };
    },
  };
  return Object.assign(new Predictable(), { direct, runs });
}

function observe(b: Companion) {
  const snapshots: ApprovalNotice[][] = [],
    failed: string[] = [];
  const bridge = new NativeApprovals(b, (frame) => {
    if (frame.kind === 'approvalFailed') failed.push(frame.id);
    else snapshots.push(frame.entries);
  });
  bridge.start();
  return { bridge, snapshots, failed, current: () => snapshots.at(-1) ?? [] };
}

test('only an explicit click approves exactly one task, even with two pending in the same lane', async (t) => {
  const runner = device();
  const { a, b, ask } = await world(t, runner);
  b.act({ op: 'friend', key: a.data.me, limit: 4 });
  const { bridge, snapshots, current } = observe(b);
  const first = ask({ body: 'Check the release notes.' });
  const second = ask({ body: 'Run the test suite.' }, false, first.lane);
  await until(() => current().length === 2);
  const notice = current().find((e) => e.task === second.task)!;
  assert.equal(notice.sender, 'Elijah');
  assert.equal(notice.preview, 'Studio · Run the test suite.');
  assert.equal(notice.audience, 2);
  assert.match(notice.id, /^[0-9a-f]{64}$/);
  const count = snapshots.length;
  b.events.emit('changed');
  bridge.start();
  assert.equal(snapshots.length, count);
  await bridge.allowOnce('0'.repeat(64));
  assert.equal(runner.runs.length, 0);
  await Promise.all([bridge.allowOnce(notice.id), bridge.allowOnce(notice.id)]);
  await until(() => second.progress(a)?.state === 'complete');
  await bridge.allowOnce(notice.id);
  assert.equal(first.progress()?.state, 'waiting');
  assert.deepEqual(
    current().map((e) => e.task),
    [first.task],
  );
  assert.equal(runner.runs.length, 1);
  assert.equal(runner.runs[0].task, 'Run the test suite.');
  const grants = Object.values(b.data.grants);
  assert.equal(grants.length, 1);
  assert.equal(grants[0].request, second.task);
  assert.equal(grants[0].direct, true);
  assert.equal(grants[0].autoShare, true);
  assert.equal(grants[0].scope, 'once');
  assert.equal(grants[0].limits.weekly, 4);
  assert.equal(b.data.runs.length, 1);
  assert.equal(b.data.trust, undefined);
  bridge.close();
});

test('full access and standing conversation grants never emit a notice, even during dispatch', async (t) => {
  const { a, b, ask } = await world(t, device());
  const { bridge, snapshots, current } = observe(b);
  const q = ask();
  await until(() => current().length === 1);
  q.allow('lane');
  await until(() => q.progress(a)?.state === 'complete');
  const checkpoint = snapshots.length;
  const second = ask({}, false, q.lane);
  await until(() => second.progress(a)?.state === 'complete');
  const grant = await b.allowFull({
    op: 'full',
    key: a.data.me,
    direct: true,
    versions: [],
    unlimited: false,
    limits: defaults,
  });
  const direct = ask();
  await until(() => direct.progress(a)?.state === 'complete');
  assert.deepEqual(snapshots.slice(checkpoint).flat(), []);
  b.act({ op: 'pause', paused: true });
  const paused = ask();
  await until(() => paused.progress()?.state === 'waiting');
  b.act({ op: 'pause', paused: false });
  await until(() => paused.progress(a)?.state === 'complete');
  assert.deepEqual(snapshots.slice(checkpoint).flat(), []);
  b.act({ op: 'revokeFull', key: a.data.me, record: grant.id });
  const after = ask();
  await until(() => current()[0]?.task === after.task);
  assert.equal(after.progress()?.state, 'waiting');
  bridge.close();
});

test('only an assigned group member is alerted and Allow once keeps group review', async (t) => {
  const runner = device();
  const { a, b, c, ask } = await world(t, runner);
  await pair(a, c);
  const { bridge, snapshots, current } = observe(b);
  await b.allowFull({
    op: 'full',
    key: a.data.me,
    direct: true,
    versions: [],
    unlimited: false,
    limits: defaults,
  });
  const observer = ask({ targets: [c.data.me] }, true);
  await until(() => observer.progress(c, c.data.me)?.state === 'waiting');
  const g = ask({ steps: ['Check my build.', 'Check my notes.'], targets: [b.data.me, c.data.me] }, true);
  await until(() => current()[0]?.task === g.task);
  const entry = current()[0];
  assert.equal(entry.audience, 3);
  assert.match(entry.preview, /^Studio · Check my build\./);
  assert(!entry.preview.includes('Check my notes.'));
  assert.equal(snapshots.flat().length, 1);
  await bridge.allowOnce(entry.id);
  await until(() => g.progress()?.state === 'review');
  assert.equal(runner.runs.length, 1);
  assert.equal(current().length, 0);
  assert.equal(snapshots.flat().length, 1);
  assert.equal(Object.values(b.data.grants)[0].autoShare, false);
  bridge.close();
});

test('cancel during account verification, then stale click and removed contact, cannot start work', async (t) => {
  let finish!: (id: string) => void;
  const runner = device(
    () =>
      new Promise((done) => {
        finish = done;
      }),
  );
  const { a, b, ask } = await world(t, runner);
  const { bridge, current, failed } = observe(b);
  const q = ask();
  await until(() => current().length === 1);
  const id = current()[0].id;
  const waiting = bridge.allowOnce(id);
  a.act({ op: 'cancel', lane: q.lane, task: q.task });
  await until(() => current().length === 0);
  finish('local-test-account');
  await waiting;
  await bridge.allowOnce(id);
  ask();
  await until(() => current().length === 1);
  const next = current()[0].id;
  b.act({ op: 'remove', key: a.data.me });
  await bridge.allowOnce(next);
  assert.equal(failed.length, 0);
  assert.equal(runner.runs.length, 0);
  assert.equal(b.data.runs.length, 0);
  assert.equal(Object.keys(b.data.grants).length, 0);
  bridge.close();
});

test('approving in the inbox during a banner account check cannot spend a second run', async (t) => {
  let finish!: (id: string) => void;
  let calls = 0;
  const runner = device(async () => {
    if (++calls === 1)
      return new Promise<string>((resolve) => {
        finish = resolve;
      });
    return 'local-test-account';
  });
  const { a, b, ask } = await world(t, runner);
  const { bridge, current, failed } = observe(b);
  const q = ask();
  await until(() => current().length === 1);
  const delayed = bridge.allowOnce(current()[0].id);
  await b.allowAgent({ op: 'allowAgent', lane: q.lane, task: q.task, limits: defaults });
  finish('local-test-account');
  await delayed;
  await until(() => q.progress(a)?.state === 'complete');
  assert.deepEqual(failed, []);
  assert.deepEqual(current(), []);
  assert.equal(Object.keys(b.data.grants).length, 1);
  assert.equal(runner.runs.length, 1);
  assert.equal(b.data.runs.length, 1);
  bridge.close();
});

test('a prior badge opt-out stays quiet until alerts are enabled independently', async (t) => {
  const { b, ask } = await world(t, device());
  const prefs = { op: 'setup', name: b.data.name, relay: b.data.relay, limits: defaults, badges: false };
  b.act(prefs);
  const { bridge, current } = observe(b);
  const link = ask({ body: 'Check https://example.org/private for the details.' });
  const long = ask({ project: '', body: 'Review  ' + 'a'.repeat(200) });
  await until(() => long.progress()?.state === 'waiting' && link.progress()?.state === 'waiting');
  assert.deepEqual(current(), []);
  b.act({ ...prefs, approvalAlerts: true });
  assert.equal(b.data.badges, false);
  await until(() => current().length === 2);
  assert.equal(current().find((n) => n.task === link.task)?.preview, 'Open Agent Space to read the request.');
  assert.equal(current().find((n) => n.task === long.task)?.preview, 'Review ' + 'a'.repeat(132) + '…');
  bridge.close();
});

test('no alerts from practice, mute, archive, pause, notes or replies. Recover a failed sign-in in the inbox', async (t) => {
  const runner = device(async () => {
    throw Error('synthetic sign-in issue');
  });
  const { a, b, ask } = await world(t, runner);
  const { bridge, current, failed } = observe(b);
  const prefs = (approvalAlerts: boolean) =>
    b.act({ op: 'setup', name: b.data.name, relay: b.data.relay, limits: defaults, approvalAlerts });
  const note = a.act({
    op: 'send',
    recipients: [b.data.me],
    data: { type: 'note', body: 'Just an update.' },
  });
  await until(() => !!b.data.lanes[note.lane]);
  assert.equal(current().length, 0);
  prefs(false);
  const q = ask({ body: 'Check /Users/example/notes.txt for the details.' });
  await until(() => q.progress()?.state === 'waiting');
  assert.equal(current().length, 0);
  prefs(true);
  await until(() => current().length === 1);
  const id = current()[0].id;
  assert(!current()[0].preview.includes('/Users'));
  bridge.setPractice(true);
  assert.deepEqual(current(), []);
  await bridge.allowOnce(id);
  bridge.setPractice(false);
  assert.equal(current()[0].id, id);
  b.act({ op: 'archive', lane: q.lane, value: true });
  await bridge.allowOnce(id);
  b.act({ op: 'archive', lane: q.lane, value: false });
  b.act({ op: 'pause', paused: true });
  await bridge.allowOnce(id);
  assert.equal(failed.length, 0);
  b.act({ op: 'pause', paused: false });
  await until(() => current().length === 1);
  await bridge.allowOnce(id);
  assert.deepEqual(failed, [id]);
  assert.equal(q.progress()?.state, 'waiting');
  assert.equal(b.data.runs.length, 0);
  b.act({ op: 'reply', lane: q.lane, task: q.task, body: 'Handled.' });
  await until(() => q.progress(a)?.state === 'complete');
  assert.equal(current().length, 0);
  bridge.close();
});
