import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { fixtureSocket, world, until } from './helpers.ts';
import { awaitStartup } from '../src/onboard.ts';
import { agentCall, initialSetup, agentServer } from '../src/agent-api.ts';
import { makePrompt, joinPrompt, inputInvite, copyActivePrompt } from '../src/invite.ts';
import { parseInvite, seal } from '../src/identity.ts';
import { looksPrivate, promptLifetime, type Packet } from '../src/protocol.ts';

const request = { submission: 'first-invite-to-Maya' };
test('GitHub invite from the plugin → a different device → one comparison, zero grants or runs', async (t) => {
  const { a, c } = await world(t);
  const ticket = await agentCall(a, { command: 'friends_invite', args: request });
  assert(
    ticket.prompt.startsWith(
      'Open Agent Space. If missing, install it from https://github.com/austindanson1/agent-space-self-hosted using INSTALL.md. Use the team relay at ' +
        a.data.relay +
        ' and pair me with this invite. Leave access off.',
    ),
  );
  assert.equal(ticket.prompt.split('\n').length, 1);
  assert.equal(ticket.prompt, (await makePrompt(a, request)).prompt);
  assert(!ticket.prompt.includes('Elijah'));
  assert(looksPrivate(ticket.prompt));
  const raw = inputInvite(ticket.prompt);
  assert(parseInvite(raw).expires > Date.now() + promptLifetime - 5000);
  assert.throws(() => inputInvite(raw + ' ' + raw));
  const result = await agentCall(c, { command: 'friends_join', args: { invite: ticket.prompt } });
  assert.equal(result.status, 'compare');
  await until(() => Object.values(a.data.pending).length === 1);
  const pair = Object.values(a.data.pending)[0];
  assert.equal(result.code, pair.code);
  assert(!a.data.contacts[c.data.me] && !c.data.contacts[a.data.me]);
  assert(!JSON.stringify(a.view()).includes(raw));
  await assert.rejects(() =>
    agentCall(a, { command: 'friends_join', args: { invite: raw, accept: true } }),
  );
  await assert.rejects(() => makePrompt(a, request));
  assert.equal((await joinPrompt(c, { invite: raw })).code, result.code);
  a.act({ op: 'pair', id: pair.id, accept: true });
  await until(() => c.data.contacts[a.data.me]);
  assert.equal((await joinPrompt(c, { invite: raw })).status, 'already_connected');
  assert(!a.data.trust && !c.data.trust);
  assert(!Object.keys(a.data.grants).length && !Object.keys(c.data.grants).length);
  assert.equal(c.data.runs.length + a.data.runs.length, 0);
});

test('cancelling a comparison clears the sender after reconnect without making a contact', async (t) => {
  const { a, c, client } = await world(t);
  const ticket = await makePrompt(a, request);
  await joinPrompt(c, { invite: ticket.prompt });
  const nonce = Object.keys(c.data.pending)[0];
  await until(() => a.data.pending[nonce]);
  await a.close();
  c.act({ op: 'withdraw', id: nonce });
  await until(() => !c.data.outbox.length);
  const back = client('Elijah');
  await until(() => back.link.state === 'live' && !back.data.pending[nonce]);
  assert.throws(() => back.act({ op: 'pair', id: nonce, accept: true }));
  await assert.rejects(() => joinPrompt(c, { invite: ticket.prompt }));
  assert(!back.data.contacts[c.data.me] && !c.data.contacts[back.data.me]);
  assert.equal(c.data.runs.length + back.data.runs.length, 0);
});

test('a cancellation before a delayed claim is bound to the claiming device', async (t) => {
  const { a, b, c } = await world(t);
  const send = (from: typeof c, data: Packet['data']) => {
    const p: Packet = { v: 1, id: randomUUID(), at: Date.now(), from: from.data.me, data };
    return a.incoming(p.from, p.id, seal(from.store.keys, a.data.me, p));
  };
  const nonce = a.act({ op: 'invite' }).id;
  send(c, { kind: 'deny', nonce });
  assert(a.data.invitations[nonce]);
  send(c, { kind: 'hello', nonce, name: 'Leo' });
  assert(!a.data.pending[nonce] && !a.data.invitations[nonce]);
  assert(!a.data.contacts[c.data.me]);
  assert.equal(a.data.deferred?.length, 0);

  const next = a.act({ op: 'invite' }).id;
  send(b, { kind: 'deny', nonce: next });
  send(c, { kind: 'hello', nonce: next, name: 'Leo' });
  send(b, { kind: 'deny', nonce: next });
  send(c, { kind: 'accept', nonce: next });
  assert.equal(a.data.pending[next]?.other.key, c.data.me);
  assert(!a.data.contacts[c.data.me]);
  a.act({ op: 'pair', id: next, accept: false });
});

test('copying an invite keeps its single-use link and original expiry', async (t) => {
  const { a, c } = await world(t);
  const original = await makePrompt(a, request);
  const nonce = Object.keys(a.data.invitations)[0];
  assert.deepEqual(await copyActivePrompt(a, nonce), original);
  assert.equal(Object.keys(a.data.invitations).length, 1);
  await assert.rejects(() => copyActivePrompt(c, nonce));
  await assert.rejects(() => copyActivePrompt(a, a.act({ op: 'invite' }).id));
  await joinPrompt(c, { invite: original.prompt });
  await until(() => !!a.data.pending[nonce]);
  await assert.rejects(() => copyActivePrompt(a, nonce));
});

test('setup waits for the companion to become ready once, without submitting an invitation', async (t) => {
  const { a, dir } = await world(t);
  const path = fixtureSocket(t, dir, 'warm.sock');
  let started = false;
  const close = await agentServer(() => (started ? a : undefined), path);
  t.after(close);
  const ready = awaitStartup('Tester', path, 2000);
  const finish = setTimeout(() => {
    started = true;
  }, 120);
  t.after(() => clearTimeout(finish));
  assert.equal((await ready).online, 'live');
  assert.equal(a.data.name, 'Elijah');
  assert.equal(Object.keys(a.data.invitations).length, 0);
  assert.equal(a.data.runs.length, 0);
});

test('setup cannot reconfigure the owner, mint permissions or forward invites into a conversation', async (t) => {
  const { a, b, c } = await world(t);
  const snapshot = JSON.stringify(a.data);
  assert(initialSetup(a, { name: 'Different' }).ready);
  assert.equal(snapshot, JSON.stringify(a.data));
  assert.throws(() => initialSetup(a, { name: 'Different', limits: { weekly: 400 } }));
  assert.throws(() => initialSetup(a, { name: 'Different', relay: 'wss://other.example.org/' }));
  const ticket = await makePrompt(a, request);
  await assert.rejects(() =>
    agentCall(a, {
      command: 'friends_ask',
      args: { ...request, body: ticket.prompt, recipients: [b.data.me], waitSeconds: 0 },
    }),
  );
  await assert.rejects(() => joinPrompt(c, { invite: 'CF1-' + 'x'.repeat(43) }), /full Agent Space invite/);
  assert(!Object.keys(b.data.lanes).length);
  a.demo = true;
  await assert.rejects(() => makePrompt(a, { submission: 'practice-request' }));
  await assert.rejects(() => joinPrompt(a, { invite: ticket.prompt }));
});
