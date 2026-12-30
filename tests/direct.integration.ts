// Opt-in, three real local Codex turns. The two Agent Space identities and the checkout
// are disposable. Two QA sessions remain in the selected Codex profile.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Predictable, world, until } from './helpers.ts';
import { LocalCodex } from '../src/direct.ts';
import { defaults } from '../src/protocol.ts';
import { agentCall } from '../src/agent-api.ts';

test(
  'message → real local edit and test → restart and resume → missing thread recovery',
  {
    skip: process.env.AGENT_SPACE_REAL_DIRECT !== '1',
    timeout: 330000,
  },
  async (t) => {
    const runner = Object.assign(new Predictable(), { direct: new LocalCodex() });
    const { a, b, client, dir } = await world(t, runner, process.env.AGENT_SPACE_QA_RELAY);
    // This suite deliberately requires the test owner to have configured Full Access.
    runner.direct = new LocalCodex({ home: process.env.AGENT_SPACE_QA_PROFILE, cwd: dir, hostPolicy: true });
    writeFileSync(join(dir, 'sum.cjs'), 'module.exports = (a,b) => a - b\n');
    writeFileSync(
      join(dir, 'check.cjs'),
      "require('node:assert/strict').equal(require('./sum.cjs')(2,3),5)\n",
    );
    await b.allowFull({
      op: 'full',
      key: a.data.me,
      direct: true,
      versions: [],
      unlimited: true,
      limits: defaults,
    });
    let receiver = b;
    const ask = async (body: string, lane?: string) => {
      const r = (await agentCall(a, {
        command: 'friends_ask',
        args: {
          submission: randomUUID(),
          waitSeconds: 0,
          body,
          ...(lane ? { lane } : { recipients: [b.data.me], title: 'Counter test' }),
        },
      })) as { requests: { task: string; lane: string }[] };
      const result = r.requests[0];
      const progress = () => a.data.lanes[result.lane].tasks[result.task].progress[b.data.me];
      await until(
        () =>
          ['complete', 'question', 'failed', 'review', 'cancelled', 'blocked', 'limit'].includes(
            progress().state,
          ),
        'No reply',
        100000,
      );
      const detail = receiver.data.lanes[result.lane].tasks[result.task];
      assert.equal(progress().state, 'complete', detail.reason ?? progress().state);
      const binding = receiver.data.localThreads![result.lane];
      assert(binding);
      assert(!JSON.stringify(receiver.view()).includes(binding.thread));
      assert(
        !JSON.stringify(
          await agentCall(a, { command: 'friends_read', args: { lane: result.lane } }),
        ).includes(binding.thread),
      );
      return { ...result, thread: binding.thread, answer: progress().message! };
    };
    const first = await ask(
      'This is a local smoke test. In the current folder only, fix sum.cjs so it adds two numbers. Run node check.cjs. Touch only sum.cjs and reply exactly “Sum passed. Theme is glacier.” if the command passed. No external actions.',
    );
    assert.match(first.answer, /glacier/i);
    assert.match(readFileSync(join(dir, 'sum.cjs'), 'utf8'), /\+/);
    t.diagnostic('First message completed. Receiver changed the fixture and ran the check.');
    await b.close();
    receiver = client('Maya', runner);
    await until(() => receiver.link.state === 'live', 'Receiver could not reconnect', 15000);
    const matches = (await agentCall(a, { command: 'friends_list', args: { search: 'Maya glacier' } })) as {
      lanes: { lane: string }[];
    };
    assert.equal(matches.lanes[0].lane, first.lane);
    const second = await ask(
      'Only reply with the theme from the earlier answer followed by “39”. No other actions.',
      matches.lanes[0].lane,
    );
    assert.match(second.answer, /glacier.*39/is);
    assert.equal(first.thread, second.thread, 'The second message must resume the first session');
    t.diagnostic('Search found the conversation. Restart reused its original Codex ID.');
    // Simulate a deleted session without deleting, archiving or otherwise touching any real session.
    receiver.store.write((s) => {
      s.localThreads![first.lane].thread = randomUUID();
    });
    const third = await ask(
      'Use the previous shared reply. Reply with the same theme and the number increased by one. No other actions.',
      first.lane,
    );
    assert.match(third.answer, /glacier.*40/is);
    assert.notEqual(third.thread, second.thread);
    assert.equal(receiver.data.runs.length, 3);
    assert.equal(runner.calls.length, 0);
    t.diagnostic('Missing session replaced once. Context survived. No duplicate work or scoped runs.');
  },
);
