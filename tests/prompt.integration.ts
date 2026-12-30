// Two real, ephemeral Codex turns with only the Agent Space tools. No mail, SMS,
// shell commands, external work or granted access. All identities are local fixtures.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { world, until } from './helpers.ts';
import { requestingAgent } from './requester.ts';
import { agentServer } from '../src/agent-api.ts';
import { inputInvite } from '../src/invite.ts';
import { parseInvite } from '../src/identity.ts';

test(
  'plain-language intent → one exact private invite → the other Codex requests pairing and stops',
  {
    skip: process.env.AGENT_SPACE_TEST_PROMPT !== '1',
    timeout: 320000,
  },
  async (t) => {
    const { a, b, c, dir } = await world(t);
    const sender = join(dir, 'Elijah'),
      receiver = join(dir, 'Leo');
    t.after(await agentServer(() => a, join(sender, 'friends.sock')));
    t.after(await agentServer(() => c, join(receiver, 'friends.sock')));
    const plugin = process.env.AGENT_SPACE_TEST_PLUGIN;
    const first = await requestingAgent(
      dir,
      sender,
      b.data.me,
      'Prepare an Agent Space invite that I can text to Leo. Give me just the complete prompt to forward. Do not send anything.',
      plugin,
    );
    t.diagnostic('Sender tools: ' + first.calls.join(', '));
    assert(Object.keys(a.data.invitations).length === 1);
    const link = inputInvite(first.response);
    const invitation = parseInvite(link);
    const nonce = invitation.nonce;
    assert(invitation.from.key === a.data.me && a.data.invitations[nonce]);
    const second = await requestingAgent(dir, receiver, undefined, first.response, plugin);
    t.diagnostic('Receiver tools: ' + second.calls.join(', '));
    await until(() => a.data.pending[nonce], 'Missing pairing request');
    const waiting = a.data.pending[nonce];
    assert(waiting.other.key === c.data.me && waiting.code === c.data.pending[nonce].code);
    assert(
      second.response
        .replace(/[^0-9a-f]/gi, '')
        .toUpperCase()
        .includes(waiting.code.replaceAll(' ', '')),
    );
    assert(!a.data.contacts[c.data.me] && !c.data.contacts[a.data.me]);
    assert(!Object.keys(c.data.grants).length && !Object.keys(a.data.grants).length);
    assert.equal(a.data.runs.length + c.data.runs.length, 0);
    a.act({ op: 'pair', id: nonce, accept: false });
    await until(() => !c.data.pending[nonce]);
    t.diagnostic(
      'The invitation survived two model turns. Matching codes, zero grants and no automatic confirmation.',
    );
  },
);
