import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync, linkSync, readFileSync, symlinkSync, mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { until, world, pair } from './helpers.ts';
import { bindFile, revise, readFile } from '../src/files.ts';
import { unseal, seal, newLane, inviteURL, parseInvite } from '../src/identity.ts';
import { publicText, defaults, validateRelay, type Packet } from '../src/protocol.ts';
import { checkAudit } from '../src/store.ts';

test('pairing requires a single-use link, live confirmation and the right device', async (t) => {
  const { a, b, c, client } = await world(t);
  const d = client('Pond');
  const inv = a.act({ op: 'invite' });
  assert.throws(() => c.act({ op: 'claim', link: inviteURL({ ...parseInvite(inv.link), expires: 1 }) }));
  const claim = c.act({ op: 'claim', link: inv.link });
  await until(() => a.data.pending[inv.id]);
  assert.equal(a.data.pending[inv.id].code, claim.code);
  d.act({ op: 'claim', link: inv.link });
  await until(() => !d.data.outbox.length);
  assert.equal(a.data.pending[inv.id].other.key, c.data.me);
  assert(!a.data.contacts[c.data.me] && !a.data.contacts[d.data.me]);
  assert.throws(() => c.act({ op: 'pair', id: inv.id, accept: true }));
  assert.throws(() =>
    a.act({ op: 'send', recipients: [d.data.me], data: { type: 'note', body: 'Hello' } }),
  );
  a.act({ op: 'pair', id: inv.id, accept: false });
  await until(() => !c.data.pending[inv.id]);
  assert(!a.data.contacts[c.data.me] && !c.data.contacts[a.data.me]);
  a.act({ op: 'remove', key: b.data.me });
  await until(() => b.data.contacts[a.data.me]?.blocked);
  assert.throws(() => b.act({ op: 'claim', link: a.act({ op: 'invite' }).link }));
});

test('queued ciphertext opens only for the recipient and a replay is not charged', async (t) => {
  const { a, b, c, dir, ask, client } = await world(t);
  await b.close();
  const q = ask({ body: 'Fictional picnic schedule' });
  await until(() => !a.data.outbox.length);
  const db = new DatabaseSync(join(dir, 'relay.sqlite'), { readOnly: true });
  const row = db.prepare('SELECT * FROM pending WHERE mid=?').get(q.task)!;
  db.close();
  assert(!JSON.stringify(row).includes('picnic'));
  assert.equal(row.dest, b.data.me);
  const box = String(row.box);
  const p = unseal(b.store.keys, a.data.me, q.task, box);
  assert.equal(p.id, q.task);
  assert.throws(() => unseal(c.store.keys, a.data.me, q.task, box));
  assert.throws(() => unseal(b.store.keys, c.data.me, q.task, box));
  assert.equal(q.progress(a).delivery?.online, false);
  const owner = client('Maya');
  await until(() => q.progress(owner));
  q.allow('project', true, owner);
  await until(() => q.progress(a).state === 'complete');
  owner.incoming(a.data.me, q.task, box);
  owner.incoming(a.data.me, q.task, box);
  assert.equal(owner.data.runs.length, 1);
  assert.equal(owner.data.lanes[q.lane].messages.length, 2);
});

test('a signed group response that arrives before the task survives a restart', async (t) => {
  const { a, b, c, client } = await world(t);
  await pair(a, c);
  const lane = newLane(
    a.store.keys,
    randomUUID(),
    'Schedule',
    [a, b, c].map((x) => ({ key: x.data.me, name: x.data.name })),
  );
  const id = randomUUID();
  const status: Packet = {
    v: 1,
    id: randomUUID(),
    from: b.data.me,
    at: Date.now(),
    data: {
      kind: 'event',
      lane,
      data: { type: 'status', request: id, state: 'complete', seq: 3, body: 'Monday.' },
    },
  };
  c.incoming(b.data.me, status.id, seal(b.store.keys, c.data.me, status));
  assert.equal(c.data.deferred?.length, 1);
  assert.equal(c.data.lanes[lane.id], undefined);
  await c.close();
  const d = client('Leo');
  const request: Packet = {
    v: 1,
    id,
    from: a.data.me,
    at: Date.now(),
    data: {
      kind: 'event',
      lane,
      data: {
        type: 'request',
        body: 'Which day?',
        targets: [b.data.me],
        access: 'chat',
        project: '',
        order: 'parallel',
      },
    },
  };
  d.incoming(a.data.me, id, seal(a.store.keys, d.data.me, request));
  assert.equal(d.data.deferred?.length, 0);
  assert.deepEqual(
    d.data.lanes[lane.id].messages.map((m) => m.body),
    ['Which day?', 'Monday.'],
  );
  assert.equal(d.data.runs.length, 0);
});

test('only requested missing information resumes a task under its original allowance', async (t) => {
  const calls: string[] = [];
  const { a, b, ask } = await world(t, {
    label: 'Clarify',
    async run(data) {
      calls.push(data.history.at(-1)?.message || '-');
      return calls.length === 1
        ? { message: 'Which day?', edit: null, needsInput: true }
        : { message: 'Friday works.', edit: null };
    },
  });
  const q = ask();
  await until(() => q.progress());
  q.allow();
  await until(() => q.progress(a)?.state === 'question');
  const seq = q.progress(a).seq;
  a.act({ op: 'send', lane: q.lane, data: { type: 'note', body: 'An unrelated note' } });
  await until(() => b.data.lanes[q.lane].messages.length === 3);
  assert.equal(calls.length, 1);
  const answer = { op: 'answer', lane: q.lane, task: q.task, target: b.data.me, seq, body: 'Friday' };
  a.act(answer);
  assert.throws(() => a.act(answer));
  await until(() => q.progress(a).state === 'complete');
  assert.deepEqual(calls, ['-', 'Friday']);
  assert.equal(b.data.runs[0].grant, b.data.runs[1].grant);
  assert.equal(new Set(b.data.runs.map((r) => r.task)).size, 1);
});

test('clarifications stop after three runs even when a conversation has more allowance', async (t) => {
  const { a, b, ask } = await world(t, {
    label: 'question loop',
    async run() {
      return { message: 'Which day?', edit: null, needsInput: true };
    },
  });
  const q = ask();
  await until(() => q.progress());
  b.act({
    op: 'approve',
    lane: q.lane,
    task: q.task,
    grant: { scope: 'project', autoShare: true, limits: { ...defaults, lane: 8 } },
  });
  for (let n = 1; n <= 3; n++) {
    await until(() => q.progress(a).state === 'question');
    a.act({
      op: 'answer',
      lane: q.lane,
      task: q.task,
      target: b.data.me,
      seq: q.progress(a).seq,
      body: 'Friday',
    });
  }
  await until(() => q.progress(a).state === 'limit');
  assert.equal(b.data.runs.length, 3);
});

test('a cancelled in-flight run stays stopping until the runner really finishes', async (t) => {
  const { promise, resolve } = Promise.withResolvers<void>();
  let stopped = false;
  const { a, b, ask } = await world(t, {
    label: 'pending',
    async run(_, signal) {
      signal.addEventListener('abort', () => {
        stopped = true;
      });
      await promise;
      return { message: 'Unreleased.', edit: null };
    },
  });
  t.after(() => resolve());
  const q = ask();
  await until(() => q.progress());
  q.allow();
  await until(() => q.progress(a).state === 'working');
  a.act({ op: 'cancel', lane: q.lane, task: q.task });
  await until(() => stopped);
  assert.equal(q.progress().state, 'stopping');
  assert.equal(q.progress(a).state, 'stopping');
  resolve();
  await until(() => q.progress(a).state === 'cancelled');
  assert.equal(b.data.runs[0].outcome, 'cancelled');
  assert(!JSON.stringify(a.data).includes('Unreleased.'));
});

test('recovery reconciles a save between rename and SQLite receipt without another edit or run', async (t) => {
  const { a, b, ask, dir, client } = await world(t);
  const path = join(dir, 'Scope.md');
  writeFileSync(path, 'Next step: TBD');
  b.act({ op: 'project', name: 'Studio', target: path });
  const q = ask({ access: 'edit' });
  await until(() => q.progress());
  q.allow('once', false);
  await until(() => q.progress().state === 'review' && !!b.data.runs[0].end);
  const [change] = Object.values(b.data.changes);
  b.store.write((s) => {
    s.changes[change.id].phase = 'prepared';
  });
  writeFileSync(path, change.after);
  await b.close();
  const restored = client('Maya');
  assert.equal(restored.data.changes[change.id].phase, 'applied');
  assert.equal(q.progress(restored).state, 'review');
  const release = { op: 'release', lane: q.lane, task: q.task, body: 'Saved the schedule.' };
  restored.act(release);
  assert.throws(() => restored.act(release));
  await until(() => q.progress(a).state === 'complete');
  assert.equal(restored.data.runs.length, 1);
  assert.equal(readFileSync(path, 'utf8'), 'Next step: Friday');
  writeFileSync(path, 'Next step: Monday (author edit)');
  assert.throws(() => restored.act({ op: 'undo', change: change.id }));
  assert.equal(readFileSync(path, 'utf8'), 'Next step: Monday (author edit)');
});

test('revocation withdraws unreleased output and cannot be bypassed by a matching project name', async (t) => {
  const { a, b, ask, dir } = await world(t);
  const p = join(dir, 'Readme.md');
  writeFileSync(p, 'Next step: TBD');
  const project = b.act({ op: 'project', name: 'Studio', target: p });
  const q = ask({ access: 'edit' });
  await until(() => q.progress());
  q.allow('project', false);
  await until(() => q.progress().state === 'review');
  b.act({ op: 'removeProject', id: project.id });
  assert.throws(() => b.act({ op: 'release', lane: q.lane, task: q.task, body: 'Old result.' }));
  b.act({ op: 'project', name: 'Studio', target: p });
  await until(() => q.progress(a).state === 'cancelled');
  const next = ask({ access: 'edit' });
  await until(() => next.progress());
  assert.equal(next.progress().state, 'waiting');
  assert.equal(b.data.runs.length, 1);
  assert.equal(readFileSync(p, 'utf8'), 'Next step: TBD');
  assert(!JSON.stringify(a.data).includes('Friday works.'));
});

test('host rejects obvious secret values and never transmits a flagged model reply', async (t) => {
  const secret = ['sk', 'proj', 'sample'.repeat(5)].join('-');
  assert.throws(() => publicText(secret));
  assert.throws(() => publicText('verification code: 123456'));
  assert.equal(
    publicText('Write a guide to secure password storage.'),
    'Write a guide to secure password storage.',
  );
  assert.throws(() => validateRelay('ws://public.invalid'));
  assert.throws(() => validateRelay('https://example.invalid/?secret=1'));
  const { a, b, ask } = await world(t, {
    label: 'sensitive',
    async run() {
      return { message: secret, edit: null };
    },
  });
  assert.throws(() => ask({ body: secret }));
  const q = ask();
  await until(() => q.progress());
  q.allow();
  await until(() => q.progress(a).state === 'failed');
  assert(!JSON.stringify(a.data).includes(secret) && !JSON.stringify(b.data).includes(secret));
  assert.ok(checkAudit(b.data.audit));
  const copy = structuredClone(b.data.audit);
  copy[0].action = 'modified';
  assert(!checkAudit(copy));
});

test('file boundaries reject links, hidden files, raw credentials, ambiguous edits and oversized input', async (t) => {
  const { dir } = await world(t);
  const path = join(dir, 'normal.md'),
    link = join(dir, 'linked.md'),
    hidden = join(dir, '.local'),
    huge = join(dir, 'huge.txt');
  writeFileSync(path, 'Safe');
  const bound = bindFile(path);
  symlinkSync(path, link);
  assert.throws(() => bindFile(link));
  linkSync(path, join(dir, 'other.md'));
  assert.throws(() => readFile(bound));
  mkdirSync(hidden);
  writeFileSync(join(hidden, 'secret.txt'), 'fixture');
  assert.throws(() => bindFile(join(hidden, 'secret.txt')));
  writeFileSync(huge, 'A'.repeat(65537));
  assert.throws(() => bindFile(huge));
  writeFileSync(huge, 'password = made-up-test-phrase');
  assert.throws(() => bindFile(huge));
  assert.throws(() => revise('TBD and TBD', { find: 'TBD', replace: 'Friday' }));
  assert.throws(() => revise('Original', { find: 'Original', replace: '' }));
});

test('a standing permission cannot spend a switched Codex account and preflight is free', async (t) => {
  let account = 'local-a';
  let turns = 0;
  const { a, b, ask } = await world(t, {
    label: 'bound',
    checksAccount: true,
    async run(_input, _signal, authorize) {
      authorize!(account);
      turns++;
      return { message: 'A verified reply.', edit: null };
    },
  });
  const q = ask();
  await until(() => q.progress());
  const permission = q.allow('project');
  await until(() => q.progress(a).state === 'complete');
  account = 'local-b';
  const next = ask();
  await until(() => next.progress(a).state === 'failed');
  assert.equal(turns, 1);
  assert.equal(b.view().usage[a.data.me], 1);
  assert.ok(b.data.grants[permission].revoked);
  assert.equal(b.data.runs[1].outcome, 'not_started');
  const again = ask();
  await until(() => again.progress());
  assert.equal(again.progress().state, 'waiting');
});

test('stale read sources, removed memberships and held drafts stay private', async (t) => {
  const { a, b, c, ask, dir } = await world(t);
  await pair(a, c);
  const source = join(dir, 'Weekly.csv');
  writeFileSync(source, 'Day,Visits\nMon,81');
  b.act({ op: 'project', name: 'Studio', source });
  const q = ask({ access: 'read' }, true);
  await until(() => q.progress());
  q.allow('project', false);
  await until(() => q.progress()?.state === 'review');
  writeFileSync(source, 'Day,Visits\nMon,120');
  const release = { op: 'release', lane: q.lane, task: q.task, body: 'Old answer' };
  assert.throws(() => b.act(release), /source changed/);
  b.act({ op: 'remove', key: a.data.me });
  assert.throws(() => b.act(release));
  assert(b.data.lanes[q.lane].closed);
  assert(!JSON.stringify(c.data).includes('Old answer'));
  assert(!JSON.stringify(a.data).includes('Old answer'));
});
