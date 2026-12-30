import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { agentCall } from '../src/agent-api.ts';
import { append } from '../src/events.ts';
import { unseal } from '../src/identity.ts';
import { speaker } from '../ui/reply-text.ts';
import { pair, until, world } from './helpers.ts';

for (const order of ['early', 'late', 'legacy'] as const)
  test('clarification attribution · ' + order, async (t) => {
    const { a, b, c, ask } = await world(t, {
      label: 'Owner',
      async run(input) {
        if (!input.history.length) return { message: 'Which platform?', needsInput: true, edit: null };
        assert.equal(input.history.at(-1)?.message, 'Android');
        return { message: 'Checked Android.', edit: null };
      },
    });
    const q = ask();
    await until(() => q.progress()?.state === 'waiting');
    q.allow();
    await until(() => q.progress(a).state === 'question' && a.data.outbox.length === 0);
    await a.link.stop();
    const viaAgent = order !== 'late';
    const { task, lane } = q;
    const args = { task, lane, target: b.data.me, seq: q.progress(a).seq, body: 'Android' };
    if (viaAgent) await agentCall(a, { command: 'friends_answer', args: { ...args, waitSeconds: 0 } });
    else a.act({ op: 'answer', ...args });
    assert.equal(a.data.outbox.length, 2);
    const [answer, origin] = a.data.outbox;
    const packet = unseal(b.store.keys, a.data.me, answer.id, answer.box);
    assert(packet.data.kind === 'event');
    assert.deepEqual(packet.data.data, {
      type: 'answer',
      request: task,
      target: b.data.me,
      seq: args.seq,
      body: 'Android',
    });
    const receipt = unseal(b.store.keys, a.data.me, origin.id, origin.box);
    assert(receipt.data.kind === 'event');
    const label = receipt.data.data;
    assert.deepEqual(label, { type: 'answerOrigin', request: task, answer: answer.id, agent: viaAgent });
    assert.throws(() => unseal(c.store.keys, a.data.me, origin.id, origin.box));
    const deliver = (item: typeof answer) => b.incoming(a.data.me, item.id, item.box);
    const read = () => agentCall(b, { command: 'friends_read', args: { task, lane, waitSeconds: 0 } });
    if (order === 'early') {
      deliver(origin);
      assert.equal(b.data.deferred?.length, 1);
      assert.equal(q.progress().state, 'question');
      assert.equal(b.data.runs.length, 1);
    }
    deliver(answer);
    await until(() => q.progress()?.state === 'complete');
    const before = await read();
    if (order !== 'early') assert.equal(before.messages.at(-2).agent, undefined);
    if (order === 'late') {
      // Only the original sender can describe the corresponding answer.
      const clone = structuredClone(b.data);
      assert.throws(() => append(clone, clone.lanes[lane], b.data.me, randomUUID(), label));
      assert.throws(() =>
        append(clone, clone.lanes[lane], a.data.me, randomUUID(), { ...label, answer: task }),
      );
      deliver(origin);
    }
    if (order !== 'legacy') {
      deliver(origin);
      const copy = structuredClone(b.data);
      assert.throws(() =>
        append(copy, copy.lanes[lane], a.data.me, randomUUID(), { ...label, agent: !viaAgent }),
      );
    }
    deliver(answer);
    const after = await read();
    const message = after.messages.at(-2);
    assert.equal(message.body, 'Android');
    assert.equal(message.agent, order === 'legacy' ? undefined : viaAgent);
    if (order !== 'legacy') assert.equal(speaker('Eli', false, message), viaAgent ? 'Eli’s agent' : 'Eli');
    assert.equal(after.messages.length, 4);
    assert.equal(after.version, before.version);
    assert.equal(after.updated, before.updated);
    assert.equal(after.unread, before.unread);
    assert.equal(b.data.runs.length, 2);
    assert.equal(b.data.deferred?.length ?? 0, 0);
    assert.equal(Object.keys(c.data.lanes).length, 0);
  });

test('group clarification shows the same author to an observer without giving them work', async (t) => {
  const { a, b, c, ask } = await world(t, {
    label: 'Group check',
    async run(input) {
      return input.history.length
        ? { message: 'Release notes checked.', edit: null }
        : { message: 'Which release?', needsInput: true, edit: null };
    },
  });
  await pair(a, c);
  const q = ask({ body: 'Check the release notes.' }, true);
  await until(() => q.progress()?.state === 'waiting');
  q.allow();
  await until(() => q.progress(a).state === 'question');
  await agentCall(a, {
    command: 'friends_answer',
    args: { task: q.task, lane: q.lane, target: b.data.me, seq: q.progress(a).seq, body: 'December.' },
  });
  await until(() =>
    [b, c].every(
      (peer) =>
        q.progress(peer)?.state === 'complete' &&
        peer.data.lanes[q.lane].messages.some((m) => m.body === 'December.' && m.agent === true),
    ),
  );
  assert.equal(c.data.lanes[q.lane].messages.length, 4);
  assert.equal(c.data.runs.length, 0);
  assert.equal(b.data.runs.length, 2);
  assert.equal(a.data.runs.length, 0);
});
