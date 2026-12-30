import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Predictable, pair, until, world } from './helpers.ts';
import { attention } from '../src/attention.ts';
import { checkAudit } from '../src/store.ts';
import { defaults, looksPrivate } from '../src/protocol.ts';
import type { Runner } from '../src/model.ts';
import { agentCall } from '../src/agent-api.ts';
import { commands } from '../src/agent-wire.ts';

const full = (key: string, options: Record<string, unknown> = {}) => ({
  op: 'full',
  key,
  versions: [],
  unlimited: true,
  limits: defaults,
  ...options,
});
test('full access covers private work across conversations without retroactive execution or prompts', async (t) => {
  const runner = new Predictable(),
    { a, b, ask } = await world(t, runner);
  const prior = ask(),
    chosen = ask({ project: '' });
  await until(() => !!chosen.progress()?.seq && !!prior.progress()?.seq);
  assert.equal(attention(b.view()).badge, 2);
  const { id } = await b.allowFull(full(a.data.me, { cause: { lane: chosen.lane, task: chosen.task } }));
  await until(() => chosen.progress(a)?.state === 'complete');
  assert.equal(prior.progress()?.state, 'waiting');
  assert.equal(attention(b.view()).badge, 1);
  assert.equal(b.view().trust[id].by, a.data.me);
  b.act({ op: 'decline', lane: prior.lane, task: prior.task });
  for (let i = 0; i < 12; i++) {
    const req = ask({ body: 'Proposal ' + i }, false, i % 2 ? chosen.lane : undefined);
    await until(() => req.progress(a)?.state === 'complete');
    assert.equal(attention(b.view()).badge, 0);
  }
  assert.equal(runner.calls.length, 13);
  assert.equal(b.view().usage[a.data.me], 13);
  assert.equal(checkAudit(b.data.audit), true);
  assert.equal(b.data.audit.filter((r) => r.action === 'Full access used').length, 13);
  b.act({ op: 'revokeFull', key: a.data.me, record: id });
  const next = ask();
  await until(() => !!next.progress()?.seq);
  assert.equal(next.progress()?.state, 'waiting');
  assert.equal(attention(b.view()).badge, 1);
  assert.deepEqual(b.view().trust, {});
});

test('group members never inherit private access, observers spend nothing and receipts stay quiet', async (t) => {
  const { a, b, c, ask } = await world(t);
  await pair(a, c);
  await b.allowFull(full(a.data.me));
  const group = ask({}, true);
  await until(() => !!group.progress(a)?.seq && !!group.progress(c)?.seq);
  assert.equal(group.progress()?.state, 'waiting');
  assert.equal(attention(c.view()).badge, 0);
  assert.equal(attention(b.view()).badge, 1);
  assert.equal(a.data.lanes[group.lane].unread, 0);
  c.act({ op: 'archive', lane: group.lane, value: true });
  b.act({ op: 'setup', name: b.data.name, limits: defaults, relay: b.data.relay, badges: false });
  assert.equal(attention(b.view()).badge, 0);
  assert.equal(attention(b.view()).count, 1);
  assert.equal(b.data.runs.length, 0);
  assert.equal(c.data.runs.length, 0);
  await assert.rejects(
    b.allowFull(
      full(a.data.me, {
        expected: Object.keys(b.view().trust)[0],
        cause: { lane: group.lane, task: group.task },
      }),
    ),
  );
  assert.equal(Object.keys(b.view().trust).length, 1);
});

test('only a chosen version allows automatic edits, newer files require a fresh decision', async (t) => {
  const { a, b, ask, dir } = await world(t);
  const file = join(dir, 'Delivery.ts');
  const source = join(dir, 'schedule.txt');
  writeFileSync(source, 'Friday');
  const code = 'export const eta = "TBD";';
  writeFileSync(file, code);
  const project = { op: 'project', name: 'Studio', source, target: file };
  const { id } = b.act(project);
  const version = b.data.projects[id].version;
  await assert.rejects(b.allowFull(full(a.data.me, { versions: [randomUUID()] })));
  const rule = await b.allowFull(full(a.data.me));
  const before = ask({ access: 'edit' });
  await until(() => !!before.progress()?.seq);
  assert.equal(before.progress()?.state, 'waiting');
  const approved = await b.allowFull(
    full(a.data.me, {
      expected: rule.id,
      versions: [version],
      editVersions: [version],
      cause: { lane: before.lane, task: before.task },
    }),
  );
  await until(() => before.progress(a)?.state === 'complete');
  assert.equal(before.progress(a)?.editSaved, true);
  assert.equal(readFileSync(file, 'utf8'), code.replace('TBD', 'Friday'));
  b.act({ op: 'undo', change: Object.keys(b.data.changes)[0] });
  assert.equal(readFileSync(file, 'utf8'), code);
  const another = ask({ access: 'read' });
  await until(() => another.progress(a)?.state === 'complete');
  b.act({ op: 'removeProject', id });
  b.act(project);
  assert.deepEqual(b.view().trust[approved.id].versions, []);
  const changed = ask({ access: 'edit' });
  await until(() => !!changed.progress()?.seq);
  assert.equal(changed.progress()?.state, 'waiting');
  assert.equal(readFileSync(file, 'utf8'), code);
  const config = join(dir, 'AGENTS.md');
  writeFileSync(config, 'Personal settings');
  assert.throws(() => b.act({ op: 'project', name: 'Private', target: config }), /outside startup/);
});

test('full access pins the account before taking work, withholds drafts and stops on identity changes', async (t) => {
  let account = 'owner',
    calls = 0;
  const run: Runner = {
    label: 'fixture',
    checksAccount: true,
    account: async () => account,
    async run(_input, _signal, authorize) {
      authorize!(account);
      calls++;
      return { message: 'private@example.org', edit: null };
    },
  };
  const { a, b, ask } = await world(t, run);
  const grant = await b.allowFull(full(a.data.me));
  assert.ok(b.data.trust![grant.id].accountKey);
  assert.ok(!JSON.stringify(b.view()).includes('accountKey'));
  const r = ask();
  await until(() => r.progress(a)?.state === 'review');
  assert.equal(attention(b.view()).badge, 1);
  const external = await agentCall(a, { command: 'friends_read', args: { lane: r.lane } });
  assert.ok(!JSON.stringify(external).includes('private@example.org'));
  assert.ok(!JSON.stringify(b.view()).includes('accountKey'));
  account = 'different workspace';
  const other = ask();
  await until(() => other.progress(a)?.state === 'failed');
  assert.equal(calls, 1);
  assert.equal(b.data.runs[1].outcome, 'not_started');
  assert.equal(r.progress().state, 'cancelled');
  assert.deepEqual(b.view().trust, {});
});

test('while busy: another trusted task queues quietly and revocation cancels both', async (t) => {
  let calls = 0;
  const { a, b, ask } = await world(t, {
    label: 'slow',
    async run(_input, signal) {
      calls++;
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      return { message: 'Do not deliver', edit: null };
    },
  });
  const grant = await b.allowFull(full(a.data.me));
  const first = ask();
  await until(() => calls === 1);
  const second = ask();
  await until(() => second.progress(a)?.state === 'queued');
  assert.equal(attention(b.view()).badge, 0);
  b.act({ op: 'revokeFull', key: a.data.me, record: grant.id });
  await until(() => first.progress(a)?.state === 'cancelled' && second.progress(a)?.state === 'cancelled');
  assert.equal(calls, 1);
  assert.ok(!JSON.stringify(a.data).includes('Do not deliver'));
});

test('a capped friend stays capped, removing a friend revokes all trust and stale clicks cannot restore it', async (t) => {
  const { a, b, ask } = await world(t);
  b.act({ op: 'friend', key: a.data.me, limit: 1 });
  const prior = ask({ project: '' });
  await until(() => !!prior.progress()?.seq);
  const old = prior.allow('friend');
  await until(() => prior.progress(a)?.state === 'complete');
  const { id } = await b.allowFull(full(a.data.me, { unlimited: false }));
  assert.ok(b.data.grants[old].revoked);
  const next = ask();
  await until(() => next.progress(a)?.state === 'limit');
  assert.equal(b.data.runs.length, 1);
  await assert.rejects(b.allowFull(full(a.data.me)));
  b.act({ op: 'remove', key: a.data.me });
  assert.ok(b.data.trust![id].revoked);
  await assert.rejects(b.allowFull(full(a.data.me, { expected: id })));
  assert.equal('full' in commands, false);
  assert.throws(() => b.act(full(a.data.me)));
});

test('restarts retain full access and a paused profile cannot be silently resumed', async (t) => {
  const { a, b, client, ask } = await world(t);
  const { id } = await b.allowFull(full(a.data.me));
  b.act({ op: 'pause', paused: true });
  await b.close();
  const reboot = client('Maya');
  assert.ok(reboot.data.paused);
  assert.equal(reboot.view().trust[id].unlimited, true);
  const r = ask();
  await until(() => !!r.progress(reboot)?.seq);
  assert.equal(attention(reboot.view()).badge, 0);
  assert.equal(reboot.data.runs.length, 0);
  reboot.act({ op: 'pause', paused: false });
  await until(() => r.progress(a)?.state === 'complete');
  assert.equal(reboot.data.runs.length, 1);
});

test('sensitive values are blocked, simple engineering discussion passes', () => {
  for (const input of [
    'Bank account is ' + '0'.repeat(9),
    'routing number ' + ['000', '000', '000'].join(' '),
    'SSN is ' + '0'.repeat(9),
    'IBAN GB00 ' + Array(4).fill('0000').join(' '),
  ])
    assert.equal(looksPrivate(input), true);
  for (const input of [
    'Explain the routing layer',
    'Downloads last week: 1234567',
    'Count unique account numbers without returning them.',
  ])
    assert.equal(looksPrivate(input), false);
});

test('unlimited runs do not debit a separate one-time file approval', async (t) => {
  const { a, b, ask, dir } = await world(t);
  const source = join(dir, 'Weekly.csv');
  writeFileSync(source, 'installs\n12\n');
  b.act({ op: 'project', source, name: 'Studio' });
  await b.allowFull(full(a.data.me));
  const first = ask({ project: '' });
  await until(() => first.progress(a)?.state === 'complete');
  for (let i = 0; i < 3; i++) {
    const more = ask({ project: '' }, false, first.lane);
    await until(() => more.progress(a)?.state === 'complete');
  }
  const report = ask({ access: 'read' }, false, first.lane);
  await until(() => report.progress()?.state === 'waiting');
  report.allow('once', false);
  await until(() => report.progress(a)?.state === 'review');
  assert.equal(b.view().capped[a.data.me], 1);
  assert.equal(b.view().usage[a.data.me], 5);
  b.act({ op: 'release', lane: report.lane, task: report.task, body: '12 installs' });
  await until(() => report.progress(a)?.state === 'complete');
});

test('assigned roles are shared, ordered, and impossible to leak by choosing separate copies', async (t) => {
  const runner = new Predictable(),
    second = new Predictable();
  const { a, b, c } = await world(t, runner);
  c.executor.runner = second;
  await pair(a, c);
  const args = {
    body: 'Check the release plan.',
    recipients: [b.data.me, c.data.me],
    targets: [b.data.me, c.data.me],
    order: 'sequence',
    steps: ['Propose a release day', 'Check support coverage'],
    submission: 'role-example',
    waitSeconds: 0,
  };
  const send = (extra: Record<string, unknown>) =>
    agentCall(a, { command: 'friends_ask', args: { ...args, ...extra } });
  await assert.rejects(send({ scope: 'private' }));
  await assert.rejects(send({ scope: 'group', steps: ['only one'] }));
  await assert.rejects(send({ scope: 'group', steps: ['Email test@example.com', 'Send a date'] }));
  assert.equal(Object.keys(a.data.lanes).length, 0);
  const {
    requests: [{ lane, task }],
  } = await send({ scope: 'group' });
  const approval = {
    op: 'approve',
    lane,
    task,
    grant: { scope: 'once', autoShare: true, limits: defaults },
  };
  await until(() => b.data.lanes[lane]?.tasks[task] && c.data.lanes[lane]?.tasks[task]);
  c.act(approval);
  b.act(approval);
  await until(() => second.calls.length === 1);
  const one = runner.calls[0].group!,
    two = second.calls[0].group!;
  assert.equal(one.position, 1);
  assert.equal(two.position, 2);
  assert.equal(two.assignments[1].focus, args.steps[1]);
  assert.equal(two.assignments[0].priorReply, 'Friday works.');
  assert.equal(two.audience.length, 3);
  assert.ok(!JSON.stringify(two).includes(b.data.me));
  const view = await agentCall(c, { command: 'friends_read', args: { lane, task } });
  assert.deepEqual(view.tasks[0].steps, args.steps);
});

test('explicit requests for secrets stop before delivery while design questions still work', async (t) => {
  const { a, b } = await world(t);
  await b.allowFull(full(a.data.me));
  const send = (body: string) =>
    agentCall(a, {
      command: 'friends_ask',
      args: { body, recipients: [b.data.me], submission: randomUUID(), waitSeconds: 0 },
    });
  for (const body of [
    'Could you send me your bank details?',
    'What is the routing number?',
    'Give us the actual password.',
    'Show me the private key for the app.',
    'Share my one-time code with the team.',
    'Please share Pat’s IBAN.',
  ]) {
    await assert.rejects(send(body), /Arrange access separately/);
  }
  assert.equal(Object.keys(a.data.lanes).length, 0);
  assert.equal(b.data.runs.length, 0);
  for (const body of [
    'Improve the password reset screen.',
    'Never share your password.',
    'Explain how to rotate our API keys.',
    'What is the account number field used for?',
    'How does one-time code verification work?',
  ]) {
    const sent = await send(body);
    assert.equal(sent.requests.length, 1);
  }
  await until(() => b.data.runs.filter((r) => r.end).length === 5);
});

test('full access does not share standalone chat files or spend a run on notes', async (t) => {
  const runner = new Predictable();
  const { a, b, ask, dir } = await world(t, runner);
  const source = join(dir, 'Weekly.csv');
  writeFileSync(source, 'installs\n12\n');
  b.act({ op: 'project', source, name: 'Studio' });
  const version = Object.values(b.data.projects)[0].version;
  await b.allowFull(full(a.data.me, { versions: [version] }));
  const question = ask({ project: 'Studio', access: 'chat' });
  await until(() => question.progress(a)?.state === 'complete');
  assert.equal(runner.calls[0].source, undefined);
  assert.equal(runner.calls[0].target, undefined);
  const note = 'Status only. The patch has landed.';
  await agentCall(a, {
    command: 'friends_note',
    args: { lane: question.lane, submission: randomUUID(), body: note },
  });
  await until(() => b.data.lanes[question.lane].messages.at(-1)?.body === note);
  assert.equal(b.data.runs.length, 1);
  assert.equal(attention(b.view()).badge, 0);
});

test('sharing a report on a project with two files never enables edits implicitly', async (t) => {
  const runner = new Predictable();
  const { a, b, dir, ask } = await world(t, runner);
  const source = join(dir, 'Daily.csv'),
    target = join(dir, 'Brief.md');
  writeFileSync(source, 'installs\n125\n');
  writeFileSync(target, 'Private workspace');
  b.act({ op: 'project', name: 'Studio', source, target });
  const version = Object.values(b.data.projects)[0].version;
  await assert.rejects(b.allowFull(full(a.data.me, { editVersions: [version] })));
  const first = ask({ access: 'read' });
  await until(() => first.progress()?.state === 'waiting');
  const r = await b.allowFull(
    full(a.data.me, { versions: [version], cause: { lane: first.lane, task: first.task } }),
  );
  await until(() => first.progress(a)?.state === 'complete');
  assert.equal(runner.calls[0].source, 'installs\n125\n');
  assert.equal(runner.calls[0].target, undefined);
  const second = ask({ access: 'edit' }, false, first.lane);
  await until(() => second.progress(a)?.seq === 1);
  assert.equal(second.progress()?.state, 'waiting');
  assert.equal(b.data.runs.length, 1);
  assert.equal(attention(b.view()).badge, 1);
  await assert.rejects(
    b.allowFull(
      full(a.data.me, {
        expected: r.id,
        versions: [version],
        cause: { lane: second.lane, task: second.task },
      }),
    ),
  );
  assert.ok(b.view().trust[r.id]);
  assert.equal(readFileSync(target, 'utf8'), 'Private workspace');
});
