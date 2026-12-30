import { z } from 'zod';

export const MAX_MEMBERS = 8;
export const CAP = 90_000;
export const WEEK = 604_800_000;
export const promptLifetime = 86_400_000;
export const PK = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const id = z.uuid();
const display = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[^\p{C}<>]+$/u);
export const projectName = z
  .string()
  .trim()
  .max(48)
  .regex(/^[\p{L}\p{N} _.'()-]*$/u);
export const text = z
  .string()
  .trim()
  .min(1)
  .max(8000)
  .refine((t) => !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(t));
export const person = z.strictObject({ key: PK, name: display });
export type Person = z.infer<typeof person>;
export const laneSpec = z.strictObject({
  id,
  title: z
    .string()
    .trim()
    .min(1)
    .max(88)
    .regex(/^[^\p{C}]+$/u),
  members: z.array(person).min(2).max(MAX_MEMBERS),
  signature: z.string().length(86),
});
export type LaneSpec = z.infer<typeof laneSpec>;
export const Access = z.enum(['chat', 'read', 'edit']);
export type Access = z.infer<typeof Access>;
export const status = z.enum([
  'waiting',
  'queued',
  'working',
  'stopping',
  'question',
  'review',
  'complete',
  'declined',
  'cancelled',
  'failed',
  'limit',
  'blocked',
  'undone',
]);
export type Status = z.infer<typeof status>;
const time = z.number().int().nonnegative().max(8_640_000_000_000_000);
// Positions align with targets. Each instruction is part of the shared
// conversation and cannot be sent to a different audience as a private copy.
export const steps = z
  .array(text.max(360))
  .min(2)
  .max(MAX_MEMBERS - 1);
// A visible task requirement is compatible with strict older receivers.
// It can prevent a wasted turn. It can never enable writes or alter a grant.
export const workspaceRequirement = '\n\nRequires a writable workspace.';
export const request = z.strictObject({
  type: z.literal('request'),
  body: text,
  agent: z.literal(true).optional(),
  targets: z
    .array(PK)
    .min(1)
    .max(MAX_MEMBERS - 1),
  project: projectName,
  access: Access,
  order: z.enum(['parallel', 'sequence']),
  steps: steps.optional(),
});
export type RequestData = z.infer<typeof request>;
export const update = z.strictObject({
  type: z.literal('status'),
  agent: z.literal(true).optional(),
  editSaved: z.literal(true).optional(),
  request: id,
  state: status,
  seq: z.number().int().min(1).max(10000),
  body: text.optional(),
});
// Separate envelope so older clients still receive the ordinary completion.
export const patch = z.strictObject({
  type: z.literal('patch'),
  request: id,
  seq: z.int().min(1).max(10000),
  branch: z.string().regex(/^codex\/friends-[a-f0-9]{8}$/),
  diff: z.string().min(1).max(24000),
});
export const patchLabel = ' · Patch attached';
const nonce = z.string().regex(/^[A-Za-z0-9_-]{32}$/);
export const invitation = z.strictObject({
  v: z.literal(1),
  from: person,
  relay: z.string().max(300),
  nonce,
  expires: time,
});
export type Invite = z.infer<typeof invitation>;
const hello = z.strictObject({ kind: z.literal('hello'), nonce, name: display });
const accept = z.strictObject({ kind: z.literal('accept'), nonce });
const deny = z.strictObject({ kind: z.literal('deny'), nonce });
// A build comparison is never a conversation event. Older companions discard
// these two envelopes without reserving a run or creating an approval.
const buildCheck = z.strictObject({
  kind: z.literal('buildCheck'),
  build: z.string().regex(/^[1-9]\d{0,8}$/),
});
const buildResult = z.strictObject({
  kind: z.literal('buildResult'),
  request: id,
  matches: z.boolean(),
});
export type BuildPacket = z.infer<typeof buildCheck> | z.infer<typeof buildResult>;
export const laneEvent = z.discriminatedUnion('type', [
  request,
  update,
  patch,
  z.strictObject({ type: z.literal('answer'), request: id, target: PK, seq: z.int().min(1), body: text }),
  // Keep the answer itself readable by older strict decoders. This optional
  // receipt identifies the sending surface and contains no instructions.
  z.strictObject({ type: z.literal('answerOrigin'), request: id, answer: id, agent: z.boolean() }),
  z.strictObject({ type: z.literal('note'), body: text, agent: z.literal(true).optional() }),
  z.strictObject({ type: z.literal('cancel'), request: id }),
  z.strictObject({ type: z.literal('close') }),
]);
export type LaneEvent = z.infer<typeof laneEvent>;
const action = z.strictObject({ kind: z.literal('event'), lane: laneSpec, data: laneEvent });
export const packet = z.strictObject({
  v: z.literal(1),
  id,
  at: time,
  from: PK,
  data: z.discriminatedUnion('kind', [
    hello,
    accept,
    deny,
    buildCheck,
    buildResult,
    action,
    z.strictObject({ kind: z.literal('disconnect') }),
  ]),
});
export type Packet = z.infer<typeof packet>;
export type Payload = Packet['data'];

export const limits = z.strictObject({
  weekly: z.int().min(1).max(500),
  lane: z.int().min(1).max(100),
  seconds: z.int().min(10).max(900),
});
export type Limits = z.infer<typeof limits>;
export const defaults: Limits = { weekly: 10, lane: 3, seconds: 600 };
export const grantForm = z.strictObject({
  scope: z.enum(['once', 'lane', 'project', 'friend']),
  autoShare: z.boolean(),
  limits,
});
export type GrantForm = z.infer<typeof grantForm>;

export function validateRelay(raw: string) {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('Enter the full address, starting with wss: or https:');
  }
  if (u.protocol === 'https:') u.protocol = 'wss:';
  if (u.protocol === 'http:') u.protocol = 'ws:';
  if (
    !/^(?:https?|wss?):\/\/[^\s@\\/?#]+\/?$/i.test(raw.trim()) ||
    !['wss:', 'ws:'].includes(u.protocol) ||
    u.username ||
    u.password ||
    u.pathname !== '/' ||
    !/^[a-zA-Z0-9._\[\]:-]+$/.test(u.host) ||
    u.href !== u.origin + '/' ||
    u.href.length > 300
  )
    throw new Error('Use just the relay address. Remove paths, credentials and query strings.');
  if (u.protocol === 'ws:' && !['localhost', '[::1]', '127.0.0.1'].includes(u.hostname))
    throw new Error('For remote relays, use wss: or https: to connect securely.');
  return u.toString();
}

export function assert(ok: unknown, why: string): asserts ok {
  if (!ok) throw new Error(why);
}
export function terminal(s: Status) {
  return ['complete', 'undone', 'cancelled', 'declined', 'failed', 'blocked', 'limit'].includes(s);
}
export function weekStart(now: number) {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.getTime();
}
export function looksPrivate(value: string) {
  const normalized = value.normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/g, '');
  if (
    /(?:-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:sk-(?:proj-)?|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA)[a-zA-Z0-9_-]{16,}|\beyJ[\w-]{12,}\.[\w-]{8,}\.[\w-]{8,}|\b(?:password|passwd|api[_ -]?key|access[_ -]?token|secret|routing number|account number|otp|verification code)\s*[:=]\s*["']?[^\s"']{4,}|\bBearer\s+[a-z\d._-]{10,}|https?:\/\/[^\s\/]+:[^@\s]+@|https?:\/\/(?:share\.)?1password\.com\/s\b|(?:agentspace|codexfriends):\/\/invite|CF1-[\w-]{43}|\b\d{3}-\d{2}-\d{4}\b)/i.test(
      normalized,
    )
  )
    return true;
  if (
    /[?&#](?:access_token|token|api[_-]?key|signature|sig|x-amz-signature|invite_code|reset_token)=[^&#\s]{8,}/i.test(
      normalized,
    )
  )
    return true;
  if (
    /\b(?:routing\s*(?:number|no\.?|#)|bank\s*(?:account|acct)|account\s*(?:number|no\.?|#)|ssn|social security(?: number)?)\s*(?:is\s+|[:=#-]\s*)?\d(?:[ -]?\d){5,19}\b/i.test(
      normalized,
    ) ||
    /\b(?:iban|international bank account number)\s*(?:is\s+|[:=#-]\s*)?[a-z]{2}\d\d(?: ?[a-z0-9]){10,30}\b/i.test(
      normalized,
    )
  )
    return true;
  for (const m of normalized.matchAll(/(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g)) {
    const ds = m[0].replace(/\D/g, '').split('').reverse().map(Number);
    if (ds.reduce((n, d, i) => n + (i % 2 ? (2 * d > 9 ? 2 * d - 9 : 2 * d) : d), 0) % 10 === 0)
      return true;
  }
  return false;
}
// Catch explicit requests to disclose private values without blocking normal
// design work such as "Explain password reset" or "rotate our API keys".
// This is friction for common mistakes. Data isolation is the real boundary.
export function asksForPrivateData(value: string) {
  const normalized = value
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/\s+/g, ' ');
  const ask =
    /(?:^|[\s,])(?:(?:send|give|tell|show|share|provide|paste|reveal|forward|return|print|copy)(?: (?:me|us))?|what(?:'s|’s| is| are)|(?:can|could|may) (?:i|we) (?:have|get|see)) (?:the |your |my |our |their |[\p{L}-]+['’]s )?(?:actual |raw |full )?(?:bank(?:ing)? (?:details|info(?:rmation)?|credentials)|(?:bank )?account numbers?|routing numbers?|(?:online banking )?pass(?:words?|codes?)|api[ _-]?keys?|(?:private|secret) keys?|(?:access|refresh|auth) tokens?|(?:verification|one[- ]time|recovery) codes?|(?:credit|debit) card (?:numbers?|details)|social security numbers?|ssns?|ibans?|recovery phrases?)(?=$|[.?!,;:]| (?:to|with|for|from|in|here|please|and|or|so|on|via)\b)/giu;
  for (const match of normalized.matchAll(ask)) {
    const prefix = normalized.slice(0, match.index).trimEnd();
    if (
      !/(?:^|\s)(?:do not|don['’]t|never|won['’]t|cannot|can['’]t|shouldn['’]t|must not|not to|not|avoid|refuse to|unable to|how to)$/iu.test(
        prefix,
      )
    )
      return true;
  }
  return false;
}
export function publicText(value: string) {
  const clean = text.parse(value);
  assert(
    !asksForPrivateData(clean),
    'Keep requests for credentials or financial details out of Agent Space. Arrange access separately.',
  );
  assert(
    !looksPrivate(clean),
    'This looks like sensitive data. Remove the value and share access separately.',
  );
  return clean;
}
