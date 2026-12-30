import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentCall } from '../src/agent-api.ts';
import { defaults, WEEK } from '../src/protocol.ts';
import { pair, until, world } from './helpers.ts';

test('an ongoing private question grant stays personal, bounded and revocable', async (t) => {
  const { a, b, c, ask } = await world(t);
  await pair(a, c);
  const q = ask({ project: '' });
  await until(() => q.progress());
  const permission = q.allow('friend');
  await until(() => q.progress(a).state === 'complete');
  b.act({ op: 'close', lane: q.lane });
  const second = ask({ project: '' });
  await until(() => second.progress(a).state === 'complete');
  const project = ask(),
    group = ask({ project: '' }, true);
  await until(() => project.progress() && group.progress());
  for (const blocked of [project, group]) {
    assert.equal(blocked.progress().state, 'waiting');
    assert.throws(() => blocked.allow('friend'), /Only private questions/);
  }
  assert.equal(b.data.runs.length, 2);
  assert.equal(b.data.runs[1].grant, permission);
  b.act({ op: 'revoke', grant: permission });
  const last = ask({ project: '' });
  await until(() => last.progress());
  assert.equal(last.progress().state, 'waiting');
  assert.equal(b.view().usage[a.data.me], 2);
});

test('removing a shared friend closes the lane on all devices, including a returning observer', async (t) => {
  const { a, b, c, client, ask } = await world(t);
  await pair(a, c);
  const q = ask({}, true);
  await until(() => q.progress() && q.progress(c));
  q.allow('project', false);
  await until(() => q.progress().state === 'review');
  await c.close();
  b.act({ op: 'remove', key: a.data.me });
  await until(() => a.data.lanes[q.lane].closed && !b.data.outbox.length);
  const guest = client('Leo');
  await until(() => guest.data.lanes[q.lane].closed);
  assert.equal(guest.data.lanes[q.lane].messages.length, 1);
  assert.equal(guest.data.runs.length, 0);
  assert.equal(b.data.lanes[q.lane].tasks[q.task].draft, undefined);
  assert.throws(
    () => guest.act({ op: 'send', lane: q.lane, data: { type: 'note', body: 'Is this still open?' } }),
    /closed/,
  );
});

test('private batch delivery and task retrieval survive retries and long conversations', async (t) => {
  const { a, b, c } = await world(t);
  await pair(a, c);
  const multi = {
    op: 'separate',
    submission: 'all-private-fixture',
    recipients: [b.data.me, c.data.me],
    title: 'Options',
    data: {
      type: 'request',
      targets: [b.data.me, c.data.me],
      body: 'Review the options',
      access: 'chat',
      project: '',
      order: 'parallel',
    },
  };
  const sent = a.act(multi);
  assert.deepEqual(a.act(multi), sent);
  assert.throws(() => a.act({ ...multi, recipients: multi.recipients.slice().reverse() }));
  assert.equal(Object.keys(a.data.lanes).length, 2);
  assert.notEqual(sent[0].lane, sent[1].lane);
  const { lane, message: task } = sent[0];
  await until(() => b.data.lanes[lane] && c.data.lanes[sent[1].lane]);
  assert(!c.data.lanes[lane]);
  assert(!b.data.lanes[sent[1].lane]);
  b.act({ op: 'reply', lane, task, body: 'Keep it simple.' });
  await until(() => a.data.lanes[lane].messages.length === 2);
  for (let i = 0; i < 34; i++) a.act({ op: 'send', lane, data: { type: 'note', body: 'Follow-up ' + i } });
  const raw = await agentCall(a, { command: 'friends_read', args: { lane } });
  assert.equal(raw.earlierMessages, 6);
  const targeted = await agentCall(a, { command: 'friends_read', args: { lane, task } });
  assert.deepEqual(
    targeted.messages.map((m: any) => m.body),
    ['Review the options', 'Keep it simple.'],
  );
  assert.equal(targeted.tasks.length, 1);
  await assert.rejects(() => agentCall(a, { command: 'friends_read', args: { lane: sent[1].lane, task } }));
  await until(() => a.data.outbox.length === 0);
  assert.equal(a.data.runs.length + b.data.runs.length + c.data.runs.length, 0);
});

test('stale unsent work expires with an audit event and no model call', async (t) => {
  const { a, b, ask } = await world(t);
  await a.link.stop();
  const q = ask();
  a.store.write((s) => {
    s.outbox[0].at -= WEEK + 5000;
    s.lanes[q.lane].tasks[q.task].at -= WEEK + 5000;
  });
  a.link.start();
  await until(() => a.link.state === 'live' && a.data.outbox.length === 0);
  assert.equal(a.data.audit.at(-1)?.action, 'Delivery unconfirmed');
  const view = await agentCall(a, { command: 'friends_read', args: { lane: q.lane } });
  assert.equal(view.tasks[0].progress[0].state, 'delivery_unconfirmed');
  assert(!q.progress());
  assert.equal(b.data.runs.length, 0);
});

test('a code clarification is reviewed even with automatic replies selected', async (t) => {
  const { a, b, dir, ask } = await world(t, {
    label: 'question',
    async run() {
      return { message: 'Which of the two dates?', edit: null, needsInput: true };
    },
  });
  const file = join(dir, 'main.ts');
  writeFileSync(file, '// Tuesday or Friday');
  b.act({ op: 'project', name: 'Studio', target: file });
  const q = ask({ access: 'edit' });
  await until(() => q.progress());
  q.allow('project', true);
  await until(() => q.progress(a).state === 'review');
  assert.equal(a.data.lanes[q.lane].messages.length, 1);
  assert(b.data.lanes[q.lane].tasks[q.task].question);
  assert.equal(readFileSync(file, 'utf8'), '// Tuesday or Friday');
});

test('revoking offline prevents an already queued arrival using standing access', async (t) => {
  const { a, b, ask } = await world(t);
  const q = ask();
  await until(() => q.progress());
  const grant = q.allow('project');
  await until(() => q.progress(a).state === 'complete');
  await b.link.stop();
  const next = ask();
  await until(() => !a.data.outbox.length);
  b.act({ op: 'revoke', grant });
  b.link.start();
  await until(() => next.progress(a).seq > 0);
  assert.equal(next.progress().state, 'waiting');
  assert.equal(b.data.runs.length, 1);
  assert.equal(b.view().usage[a.data.me], 1);
  b.act({
    op: 'approve',
    lane: next.lane,
    task: next.task,
    grant: { scope: 'once', autoShare: true, limits: defaults },
  });
  await until(() => next.progress(a).state === 'complete');
  assert.equal(b.data.runs.length, 2);
});

test('contact details cause local review and MCP cannot release them on its own', async (t) => {
  const email = 'sample' + '@example.invalid';
  const { a, b, ask } = await world(t, {
    label: 'contacts',
    async run() {
      return { message: 'Ask ' + email, edit: null };
    },
  });
  const q = ask();
  await until(() => q.progress());
  q.allow('project', true);
  await until(() => q.progress(a).state === 'review');
  assert(!JSON.stringify(a.data).includes(email));
  await assert.rejects(
    () =>
      agentCall(b, {
        command: 'friends_note',
        args: { submission: 'review-contact', lane: q.lane, body: email },
      }),
    /Review it personally/,
  );
  b.act({
    op: 'release',
    task: q.task,
    lane: q.lane,
    body: 'Contact the owner through the project directory.',
  });
  await until(() => q.progress(a).state === 'complete');
  assert(!JSON.stringify(a.data).includes(email));
  assert.throws(
    () => ask({ body: 'https://example.invalid/approve?signature=' + 'fiction'.repeat(4) }),
    /sensitive/,
  );
});

test('a clarified handoff finishes the original document once and returns a save receipt', async (t) => {
  const { a, b, dir, ask } = await world(t, {
    label: 'draft',
    async run(input) {
      assert.equal(input.target, 'Timing TBD');
      if (!input.history.length) return { message: 'Which milestone?', edit: null, needsInput: true };
      assert.equal(input.history.at(-1)?.message, 'Design on Wednesday.');
      return { message: 'Used the design milestone.', edit: { find: 'TBD', replace: 'Wednesday' } };
    },
  });
  const path = join(dir, 'Notes.md');
  writeFileSync(path, 'Timing TBD');
  b.act({ op: 'project', name: 'Studio', target: path });
  const q = ask({ access: 'edit', body: 'Finish the project timeline.' });
  await until(() => q.progress());
  q.allow();
  await until(() => q.progress(a).state === 'question');
  assert.equal(readFileSync(path, 'utf8'), 'Timing TBD');
  const args = {
    lane: q.lane,
    task: q.task,
    target: b.data.me,
    seq: q.progress(a).seq,
    body: 'Design on Wednesday.',
  };
  await agentCall(a, { command: 'friends_answer', args });
  await until(() => q.progress(a).state === 'complete');
  await assert.rejects(() => agentCall(a, { command: 'friends_answer', args }));
  const view = await agentCall(a, { command: 'friends_read', args: { lane: q.lane, task: q.task } });
  assert.equal(view.tasks[0].progress[0].editSaved, true);
  assert.equal(readFileSync(path, 'utf8'), 'Timing Wednesday');
  assert.equal(Object.keys(b.data.changes).length, 1);
  assert.equal(b.data.runs.length, 2);
  assert.equal(new Set(b.data.runs.map((r) => r.grant)).size, 1);
  const next = ask({ access: 'edit' });
  await until(() => next.progress());
  b.act({ op: 'reply', task: next.task, lane: next.lane, body: 'We should discuss this first.' });
  await until(() => next.progress(a).state === 'complete');
  assert.equal(next.progress(a).editSaved, undefined);
});
