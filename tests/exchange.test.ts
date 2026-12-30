import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync } from 'node:fs';
import { pair, world, until, Predictable } from './helpers.ts';
import { checkAudit } from '../src/store.ts';
import { reserve } from '../src/policy.ts';

test('two identities, authenticated relay, approval, verified edit, replay and safe undo', async (t) => {
  const { a, b, dir, ask } = await world(t);
  const file = join(dir, 'Brief.md');
  writeFileSync(file, 'Delivery: TBD');
  b.act({ op: 'project', name: 'Studio', target: file });
  const q = ask({ access: 'edit' });
  await until(() => q.progress()?.state === 'waiting');
  assert.equal(b.data.runs.length, 0);
  assert.equal(readFileSync(file, 'utf8'), 'Delivery: TBD');
  q.allow();
  assert.throws(() => q.allow());
  await until(() => q.progress(a)?.state === 'complete');
  assert.equal(readFileSync(file, 'utf8'), 'Delivery: Friday');
  assert.equal(b.data.runs.length, 1);
  assert.equal(q.progress(a).message, 'Friday works.');
  assert.equal(q.progress(a).editSaved, true);
  const change = Object.values(b.data.changes)[0];
  assert.equal(change.phase, 'applied');
  b.act({ op: 'undo', change: change.id });
  await until(() => q.progress(a).state === 'undone');
  assert.equal(readFileSync(file, 'utf8'), 'Delivery: TBD');
  assert.equal(checkAudit(b.data.audit), true);
  assert(!JSON.stringify(a.view()).includes(file));
});

test('private and group audiences get separate grants, observing costs zero', async (t) => {
  const { a, b, c, ask } = await world(t);
  await pair(a, c);
  const direct = ask();
  await until(() => direct.progress());
  direct.allow('project');
  await until(() => direct.progress(a).state === 'complete');
  const next = ask();
  await until(() => next.progress(a).state === 'complete');
  assert.equal(c.data.lanes[next.lane], undefined);
  const team = ask({}, true);
  await until(() => team.progress() && team.progress(c));
  assert.equal(team.progress().state, 'waiting');
  team.allow('lane');
  await until(() => team.progress(c).state === 'complete');
  assert.equal(c.data.runs.length, 0);
  assert.equal(b.data.runs.length, 3);
  assert.equal(c.data.lanes[team.lane].messages.length, 2);
  assert.throws(() =>
    c.act({
      op: 'approve',
      lane: team.lane,
      task: team.task,
      grant: { scope: 'once', autoShare: true, limits: c.data.limits },
    }),
  );
  assert.equal(c.data.lanes[direct.lane], undefined);
});

test('sequence waits for the prior result, and shares only released context', async (t) => {
  const { a, b, c, ask } = await world(t);
  await pair(a, c);
  const q = ask({ targets: [b.data.me, c.data.me], order: 'sequence' }, true);
  await until(() => q.progress() && q.progress(c));
  q.allow('once', true, c);
  q.allow('once', false);
  await until(() => q.progress().state === 'review');
  assert.equal(c.data.runs.length, 0);
  assert.equal(q.progress(a)?.message, undefined);
  b.act({ op: 'release', lane: q.lane, task: q.task, body: 'Wednesday for design.' });
  await until(() => q.progress(a, c.data.me)?.state === 'complete');
  const calls = (c.executor.runner as Predictable).calls;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].history[0].message, 'Wednesday for design.');
  assert.equal(a.data.runs.length, 0);
});

test('an absent device catches up once and queued work survives a restart', async (t) => {
  const { a, b, client, ask } = await world(t);
  await b.close();
  const q = ask();
  await until(() => a.data.outbox.length === 0);
  const again = client('Maya');
  await until(() => q.progress(again));
  q.allow('lane', true, again);
  await until(() => q.progress(a).state === 'complete');
  await again.close();
  const restored = client('Maya');
  await until(() => restored.link.state === 'live');
  assert.equal(restored.data.runs.length, 1);
  assert.equal(restored.data.lanes[q.lane].messages.length, 2);
});

test('a restart during work explains the interruption without repeating a turn', async (t) => {
  const { a, b, client, ask } = await world(t);
  const q = ask();
  await until(() => q.progress()?.state === 'waiting');
  // Persist the normal reservation without launching the model, as if the
  // receiver exited while the request was outstanding.
  b.executor.stopped = true;
  q.allow();
  b.store.write((s) => {
    const l = s.lanes[q.lane];
    const run = reserve(s, b.store.keys, l, l.tasks[q.task])!;
    run.started = true;
  });
  await until(() => q.progress(a).state === 'working');
  await b.close();
  const runner = new Predictable();
  const again = client('Maya', runner);
  await until(() => q.progress(a).state === 'failed');
  assert.match(q.progress(a).message!, /app restarted during this request/);
  assert.equal(again.data.runs.length, 1);
  assert.equal(again.data.runs[0].outcome, 'interrupted');
  assert.equal(runner.calls.length, 0);
  await again.close();
  const restored = client('Maya', runner);
  await until(() => restored.link.state === 'live');
  assert.equal(restored.data.lanes[q.lane].messages.filter((m) => m.status === 'failed').length, 1);
  assert.equal(runner.calls.length, 0);
});

test('no automatic write when source is code or a read file contributes', async (t) => {
  const { a, b, dir, ask } = await world(t);
  const file = join(dir, 'feature.ts');
  writeFileSync(file, '// TBD');
  b.act({ op: 'project', name: 'Studio', target: file });
  const q = ask({ access: 'edit' });
  await until(() => q.progress());
  q.allow('project');
  await until(() => q.progress().state === 'review');
  assert.equal(readFileSync(file, 'utf8'), '// TBD');
  writeFileSync(file, '// User revised this.');
  b.act({ op: 'release', lane: q.lane, task: q.task, body: 'Ready' });
  await until(() => q.progress(a).state === 'failed');
  assert.equal(readFileSync(file, 'utf8'), '// User revised this.');
  assert.match(q.progress(a).message!, /file change could not be verified/);
  assert.ok(!a.data.lanes[q.lane].messages.some((m) => m.body === 'Ready'));
});

test('revoke an in-progress grant, return no private output, ask next time', async (t) => {
  let ended = false;
  const { a, b, ask } = await world(t, {
    label: 'delayed',
    async run(_, signal) {
      await new Promise((done) => signal.addEventListener('abort', done));
      ended = true;
      return { message: 'private reply', edit: null };
    },
  });
  const q = ask();
  await until(() => q.progress());
  const g = q.allow('project');
  await until(() => q.progress().state === 'working');
  b.act({ op: 'revoke', grant: g });
  await until(() => ended && q.progress(a).state === 'cancelled');
  assert.equal(a.data.lanes[q.lane].messages.length, 1);
  assert(!JSON.stringify(b.data).includes('private reply'));
  const repeat = ask();
  await until(() => repeat.progress());
  assert.equal(repeat.progress().state, 'waiting');
});

test('two chats racing to spend the final weekly run cannot both start', async (t) => {
  const { a, b, ask } = await world(t);
  b.act({ op: 'friend', key: a.data.me, limit: 1 });
  const q = ask(),
    r = ask();
  await until(() => q.progress() && r.progress());
  q.allow();
  r.allow();
  await until(() => [q, r].some((x) => x.progress().state === 'limit'));
  assert.equal(b.data.runs.length, 1);
});
