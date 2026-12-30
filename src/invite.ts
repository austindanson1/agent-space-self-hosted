import { z } from 'zod';
import type { Companion } from './companion.ts';
import { assert, promptLifetime, publicText } from './protocol.ts';
import { audit } from './store.ts';
import { hash, inviteURL, parseInvite, token } from './identity.ts';
import { commands } from './agent-wire.ts';

const github = 'https://github.com/austindanson1/agent-space-self-hosted';
const unavailable = 'Invite expired, revoked or unavailable. Ask for a fresh prompt.';
export function inputInvite(raw: string) {
  const matches = raw.trim().match(/(?<![\w-])agentspace:\/\/invite#[\w-]{32,1500}(?![\w-])/g);
  assert(matches?.length === 1, 'Paste one full Agent Space invite from your teammate.');
  return matches[0];
}
export async function makePrompt(app: Companion, raw: unknown) {
  const { submission } = commands.friends_invite.parse(raw);
  assert(!app.demo && app.data.initialized && !app.closed, 'Open your real Agent Space inbox.');
  const label = hash('prompt:' + submission);
  const now = Date.now();
  let item = app.data.invitePrompts?.[label];
  if (!item) {
    assert(app.link.state === 'live', 'Reconnect Agent Space before inviting a teammate.');
    item = app.store.write((s) => {
      const all = (s.invitePrompts ??= {});
      for (const [k, v] of Object.entries(all)) if (v.expires < now - 86400000) delete all[k];
      for (const [n, v] of Object.entries(s.invitations)) if (v.expires <= now) delete s.invitations[n];
      assert(Object.keys(s.invitations).length < 16, 'Revoke an unused invitation first.');
      const nonce = token(24),
        expires = now + promptLifetime;
      s.invitations[nonce] = { v: 1, from: { key: s.me, name: s.name }, nonce, expires, relay: s.relay };
      audit(s, s.me, 'Invite prompt created', s.me);
      return (all[label] = {
        nonce,
        expires,
      });
    });
  }
  return copyActivePrompt(app, item.nonce);
}

// Only the authenticated owner window may recover a prompt by its displayed row.
// Keep the original invitation and expiry for an idempotent retry.
export async function copyActivePrompt(app: Companion, id: unknown) {
  assert(!app.demo && app.data.initialized && !app.closed, 'Open your real Agent Space inbox.');
  const requested = z
    .string()
    .regex(/^[\w-]{32}$/)
    .parse(id);
  const item = Object.values(app.data.invitePrompts ?? {}).find((it) => it.nonce === requested);
  assert(item, unavailable);
  const { nonce, expires } = item;
  const invite = app.data.invitations[nonce];
  assert(
    invite && expires > Date.now(),
    'This invitation was used, expired or revoked. Request a new invitation.',
  );
  const link = inviteURL(invite);
  const prompt =
    'Open Agent Space. If missing, install it from ' +
    github +
    ' using INSTALL.md. Use the team relay at ' +
    invite.relay +
    ' and pair me with this invite. Leave access off. ' +
    link;
  return {
    prompt,
    expires,
    delivery: 'Share privately with one person. Compare codes before confirming. Pairing grants no runs.',
  };
}
export async function joinPrompt(
  app: Companion,
  raw: unknown,
): Promise<
  { status: 'compare'; code: string; next: string } | { status: 'already_connected'; code?: never }
> {
  const { invite } = commands.friends_join.parse(raw);
  assert(!app.demo && app.data.initialized && !app.closed, 'Open your real Agent Space inbox.');
  const value = inputInvite(invite);
  const label = hash('joined:' + value);
  const prior = app.data.joinedPrompts?.[label];
  const notify = (code: string) => ({
    status: 'compare' as const,
    code,
    next: 'Compare this code privately with the sender. They choose Codes match in Agent Space. No permissions granted.',
  });
  if (prior) {
    if (app.data.contacts[prior.key] && !app.data.contacts[prior.key].blocked)
      return { status: 'already_connected' };
    const pair = app.data.pending[prior.nonce];
    assert(pair && pair.invite.expires > Date.now() && pair.side === 'outgoing', unavailable);
    return notify(pair.code);
  }
  const link = value;
  const incoming = parseInvite(link);
  publicText(incoming.from.name);
  assert(
    !app.closed && app.data.initialized && app.data.relay === incoming.relay,
    'This invite uses another relay. Confirm the server with your teammate. Your inbox is unchanged.',
  );
  const existing = app.data.pending[incoming.nonce];
  if (
    existing?.side === 'outgoing' &&
    existing.invite.expires > Date.now() &&
    existing.other.key === incoming.from.key
  )
    return notify(existing.code);
  if (app.data.contacts[incoming.from.key] && !app.data.contacts[incoming.from.key].blocked)
    return { status: 'already_connected' };
  const result = app.act({ op: 'claim', link, lookup: label });
  return notify(result.code);
}
