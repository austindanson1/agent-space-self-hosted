import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { agentCall, agentServer } from '../src/agent-api.ts';
import { commands, resultWait } from '../src/agent-wire.ts';
import { attention } from '../src/attention.ts';
import { fixtureSocket, world, until } from './helpers.ts';

test('the sender gets an answerable question and follows the same assignment to a useful result', async (t) => {
  const { a, b, c } = await world(t, {
    label: 'Report owner',
    async run(d) {
      if (!d.history.length) return { message: 'Which region?', needsInput: true, edit: null };
      assert.equal(d.history.at(-1)?.message, 'West.');
      return { message: 'West grew 12%.', edit: null };
    },
  });
  await b.allowFull({ op: 'full', key: a.data.me, versions: [], unlimited: false, limits: b.data.limits });
  const args = {
    submission: 'region-weekly',
    recipients: [b.data.me],
    body: 'How did our weekly signups change?',
  };
  assert.equal(commands.friends_ask.parse(args).waitSeconds, 45);
  assert(!commands.friends_ask.safeParse({ ...args, waitSeconds: resultWait + 1 }).success);
  const {
    requests: [{ lane, task, progress }],
  } = await agentCall(a, { command: 'friends_ask', args });
  const { question, ...routing } = progress[0].clarification;
  assert.equal(question, 'Which region?');
  assert.deepEqual(routing, { lane, task, seq: 3, target: b.data.me });
  assert.equal(attention(a.view()).badge, 0);
  assert.equal(attention(b.view()).badge, 0);
  assert.equal(attention({ ...a.view(), replying: [] } as ReturnType<typeof a.view>).badge, 1);
  for (const extra of [{ target: c.data.me }, { seq: 4 }, { body: 'Me at someone@example.org' }]) {
    await assert.rejects(() =>
      agentCall(a, { command: 'friends_answer', args: { ...routing, body: 'West.', ...extra } }),
    );
  }
  const answer = { ...routing, body: 'West.' };
  const {
    requests: [reply],
  } = await agentCall(a, { command: 'friends_answer', args: answer });
  assert.equal(reply.lane, lane);
  assert.equal(reply.task, task);
  assert.equal(reply.progress[0].state, 'complete');
  assert.equal(reply.progress[0].reply, 'West grew 12%.');
  assert.equal(b.data.runs.length, 2);
  assert.equal(new Set(b.data.runs.map((r) => r.grant)).size, 1);
  assert.equal(a.data.lanes[lane].messages.at(-2)?.agent, true);
  await until(() => b.data.lanes[lane].messages.at(-2)?.agent === true);
  assert.equal(b.data.lanes[lane].messages.at(-2)?.body, 'West.');
  assert.equal(attention(a.view()).badge + attention(b.view()).badge, 0);
  assert.equal(Object.keys(c.data.lanes).length, 0);
  await assert.rejects(agentCall(a, { command: 'friends_answer', args: answer }));
  const {
    requests: [again],
  } = await agentCall(a, { command: 'friends_ask', args });
  assert.equal(again.progress[0].state, 'complete');
  assert.equal(again.task, task);
  assert.equal(b.data.runs.length, 2);
});

test('a closed sender can resume a clarification without suppressing the owner badge', async (t) => {
  const { a, b } = await world(t, {
    label: 'asynchronous',
    async run(i) {
      return i.history.length
        ? { message: 'Done.', edit: null }
        : { message: 'Which draft?', needsInput: true, edit: null };
    },
  });
  await b.allowFull({ op: 'full', key: a.data.me, versions: [], unlimited: false, limits: b.data.limits });
  const {
    requests: [{ lane, task }],
  } = await agentCall(a, {
    command: 'friends_ask',
    args: { body: 'Update?', submission: 'later-resume', recipients: [b.data.me], waitSeconds: 0 },
  });
  await until(() => a.data.lanes[lane].tasks[task].progress[b.data.me]?.state === 'question');
  assert.equal(attention(a.view()).badge, 1);
  const result = await agentCall(a, { command: 'friends_read', args: { lane, task } });
  const { question, ...routing } = result.tasks[0].progress[0].clarification;
  assert.equal(question, 'Which draft?');
  assert.equal(attention(a.view()).badge, 1);
  const reply = await agentCall(a, { command: 'friends_answer', args: { ...routing, body: 'Draft two.' } });
  assert.equal(reply.requests[0].progress[0].reply, 'Done.');
  assert.equal(attention(a.view()).badge, 0);
});

test('cancelling an MCP wait releases its listener without duplicating or cancelling work', async (t) => {
  let finish!: () => void;
  const hold = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { a, b, dir } = await world(t, {
    label: 'pending',
    async run() {
      await hold;
      return { message: 'All clear.', edit: null };
    },
  });
  const socket = fixtureSocket(t, join(dir, 'Elijah'));
  const stop = await agentServer(() => a, socket);
  const before = a.events.listenerCount('changed');
  await b.allowFull({ op: 'full', key: a.data.me, versions: [], unlimited: false, limits: b.data.limits });
  const args = { submission: 'existing-request', body: 'Check the release.', recipients: [b.data.me] };
  const client = createConnection(socket);
  try {
    await once(client, 'connect');
    client.write(JSON.stringify({ command: 'friends_ask', args }) + '\n');
    await until(() => a.events.listenerCount('changed') > before && b.data.runs.length === 1);
    client.destroy();
    await until(() => a.events.listenerCount('changed') === before);
    finish();
    const {
      requests: [r],
    } = await agentCall(a, { command: 'friends_ask', args });
    assert.equal(r.progress[0].reply, 'All clear.');
    assert.equal(b.data.runs.length, 1);
  } finally {
    finish();
    client.destroy();
    await stop();
  }
});

test('a longer build resumes with bounded reads and one assignment', async (t) => {
  let release!: () => void;
  const hold = new Promise<void>((r) => {
    release = r;
  });
  const { a, b } = await world(t, {
    label: 'busy',
    async run() {
      await hold;
      return { message: 'The tests passed.', edit: null };
    },
  });
  try {
    await b.allowFull({
      op: 'full',
      key: a.data.me,
      versions: [],
      unlimited: false,
      limits: b.data.limits,
    });
    const {
      requests: [job],
    } = await agentCall(a, {
      command: 'friends_ask',
      args: {
        submission: 'a-long-running-task',
        recipients: [b.data.me],
        body: 'Check the change',
        waitSeconds: 1,
      },
    });
    assert.equal(job.progress[0].state, 'working');
    assert.deepEqual(job.nextRead, { lane: job.lane, task: job.task, waitSeconds: 45 });
    const read = await agentCall(a, { command: 'friends_read', args: { ...job.nextRead, waitSeconds: 0 } });
    assert.deepEqual(read.tasks[0].nextRead, job.nextRead);
    const following = agentCall(a, { command: 'friends_read', args: read.tasks[0].nextRead });
    release();
    const done = await following;
    assert.equal(done.tasks[0].progress[0].state, 'complete');
    assert.equal(done.tasks[0].nextRead, undefined);
    assert.equal(done.messages.at(-1).body, 'The tests passed.');
    assert.equal(b.data.runs.length, 1);
    assert.equal(attention(a.view()).badge + attention(b.view()).badge, 0);
  } finally {
    release();
  }
});
