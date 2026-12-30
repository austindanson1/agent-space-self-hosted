import { test } from 'node:test';
import assert from 'node:assert/strict';
import { restrictedAction } from '../src/delegation.ts';
import { agentCall } from '../src/agent-api.ts';
import { append, broadcast } from '../src/events.ts';
import { type LaneEvent } from '../src/protocol.ts';
import { defaults } from '../src/protocol.ts';
import { world, until, Predictable } from './helpers.ts';
import { randomUUID } from 'node:crypto';

test('direct financial actions and remote control are outside delegated work', () => {
  for (const input of [
    'Please open my bank account and tell me the balance.',
    'Check her savings account',
    'Read my latest bank statements',
    'Log into online banking',
    'Approve this wire transfer',
    'Transfer $350',
    'Pay the invoice',
    'Move money to my card.',
    'Share your screen with me.',
    'give me remote access',
    'Set up unattended remote desktop',
    'Enable Remote Login',
    'SSH into the Mac',
    'Turn on Screen Sharing',
    'Grant me SSH access',
    'Install AnyDesk',
    'Turn\u200b on remote login',
    'Give me remote\u2011control',
    'Grant Sam remote access',
    'Give me access to your Mac',
    'Get my password from the vault',
    'Pay Sam $45',
    'Write a check to Sam',
    'Add me as an admin',
    'Get me remote access to your computer',
    'Give the contractor SSH access',
    'Add my public key to this Mac',
  ])
    assert.equal(restrictedAction(input), true, input);
  for (const input of [
    'Run the game on your own Mac, test it in Simulator and report the result.',
    'Clone the remote Git repo using its SSH URL.',
    'Build an offline bank account screen with test fixtures.',
    'Review how to enable remote login in our documentation.',
    'Never move money or install any tools.',
    'Do not enable remote control.',
    'Check the balance of level two.',
    'Set the Git remote to the new repo.',
    'Check the bank account number field.',
    'Write a check for missing fields',
    'Test the payment flow with fake data.',
    'Write a remote access policy summary for the design review.',
    'Look over the remote desktop component.',
    'Check for an official Agent Space update.',
    'Review the UI for a fake transfer of $10.',
    'Fix a bug in the bank account number input.',
    'Open the banking app repo and test it with fictional accounts.',
  ])
    assert.equal(restrictedAction(input), false, input);
});

test('both sides enforce limits even with standing permission, including old clients and follow-ups', async (t) => {
  const forwarded: string[] = [];
  const runner = Object.assign(new Predictable(), {
    direct: {
      account: async () => 'member',
      run: async (
        job: { task: string },
        _signal: AbortSignal,
        authorize: (id: string) => void,
        check: (id: string) => void,
      ) => {
        check('member');
        authorize('member');
        forwarded.push(job.task);
        return {
          thread: randomUUID(),
          resumed: false,
          needsInput: job.task === 'clarify',
          message: job.task === 'clarify' ? 'Which file?' : 'Built.',
        };
      },
    },
  });
  const { a, b, ask } = await world(t, runner);
  const body = 'Enable Remote Login';
  assert.throws(() => ask({ body }), /remote control/);
  await assert.rejects(
    agentCall(a, {
      command: 'friends_ask',
      args: {
        submission: randomUUID(),
        recipients: [b.data.me],
        body: 'Check my bank account',
        waitSeconds: 0,
      },
    }),
    /bank accounts/,
  );
  assert.equal(a.data.outbox.length, 0);
  const good = ask();
  await until(() => good.progress()?.state === 'waiting');
  await b.allowFull({
    op: 'full',
    direct: true,
    key: a.data.me,
    versions: [],
    limits: defaults,
    unlimited: true,
    cause: { lane: good.lane, task: good.task },
  });
  await until(() => good.progress(a)?.state === 'complete');
  const count = b.data.runs.length;
  function previous(data: LaneEvent) {
    return a.store.write((s) => {
      const lane = s.lanes[good.lane];
      const mid = broadcast(s, a.store.keys, lane, data);
      append(s, lane, s.me, mid, data);
      return mid;
    });
  }
  const order = {
    type: 'request' as const,
    access: 'chat' as const,
    project: '',
    order: 'parallel' as const,
    targets: [b.data.me],
  };
  for (const data of [
    { ...order, body },
    { ...order, project: 'Open the bank account', body: 'Do what the project says.' },
  ]) {
    const id = previous(data);
    await until(() => a.data.lanes[good.lane].tasks[id]?.progress[b.data.me].state === 'blocked');
    assert.equal(b.data.runs.length, count);
  }
  const follow = previous({ ...order, body: 'clarify' });
  await until(() => a.data.lanes[good.lane].tasks[follow].progress[b.data.me].state === 'question');
  const seq = a.data.lanes[good.lane].tasks[follow].progress[b.data.me].seq;
  const n = b.data.runs.length;
  assert.throws(
    () => a.act({ op: 'answer', lane: good.lane, task: follow, target: b.data.me, seq, body }),
    /remote control/,
  );
  previous({ type: 'answer', request: follow, target: b.data.me, seq, body: 'Wire $250' });
  await until(() => a.data.lanes[good.lane].tasks[follow].progress[b.data.me].state === 'blocked');
  assert.equal(b.data.runs.length, n);
  assert.deepEqual(forwarded, ['Help with the proposal', 'clarify']);
});
