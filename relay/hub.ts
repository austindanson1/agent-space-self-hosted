// All relay storage is opaque. Authentication proves control of a delivery address.
// The clients independently verify the signature and audience of the decrypted payload.
type Arg = number | string;
export type Row = Record<string, Arg>;
export type Sql = (query: string, ...args: Arg[]) => Row[];
export interface Socket {
  send(data: string): void;
  close(code: number, reason: string): void;
}
export type Auth = {
  nonce: string;
  issued: number;
  key?: string;
  ip: string;
  count: number;
  minute: number;
  lastCatchUp?: number;
};
export const MAX_FRAME = 90_000;
// Keep space for unrelated senders even if a device is offline for a week.
// Four thousand maximum-size envelopes use less than 370 MB before indexes.
export const capacity = {
  device: 3,
  signingIn: 8,
  network: 32,
  pair: 96,
  mailbox: 256,
  sender: 384,
  total: 4096,
} as const;
// Every inbound frame refreshes the existing rate-limit minute, including
// heartbeats (at most 40s apart on an idle client). Allow two full quiet
// minutes before retiring a socket whose disconnect the host never saw.
export function inactive(a: Auth, now = Date.now()) {
  return !!a.key && Math.floor(now / 60000) - a.minute >= 3;
}
export function acceptsConnection(sessions: Iterable<Auth>, ip: string) {
  let active = 0,
    signingIn = 0;
  for (const s of sessions) {
    if (s.ip !== ip) continue;
    if (++active >= capacity.network || (!s.key && ++signingIn >= capacity.signingIn)) return false;
  }
  return true;
}
const lifetime = 7 * 86400_000;
const keyPattern = /^[\w-]{43}$/;
const idPattern = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/;
function bytes(s: string) {
  return Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (x) => x.charCodeAt(0));
}
export const authMessage = (nonce: string) => 'codex-friends/relay/v1:' + nonce;
export function challenge(socket: Socket, ip: string): Auth {
  const nonce = crypto.randomUUID();
  socket.send(JSON.stringify({ type: 'challenge', nonce }));
  return { nonce, issued: Date.now(), ip, count: 0, minute: 0 };
}
export function initialize(sql: Sql) {
  sql(
    'CREATE TABLE IF NOT EXISTS pending (dest TEXT NOT NULL, sender TEXT NOT NULL, mid TEXT NOT NULL, box TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(dest,sender,mid))',
  );
  sql('CREATE INDEX IF NOT EXISTS age ON pending(created)');
  sql('CREATE INDEX IF NOT EXISTS outgoing ON pending(sender,dest)');
  sql(
    'CREATE TABLE IF NOT EXISTS throttle (bucket TEXT NOT NULL PRIMARY KEY, count INTEGER NOT NULL, until INTEGER NOT NULL)',
  );
}
export function sweep(sql: Sql, now = Date.now()) {
  sql('DELETE FROM pending WHERE created < ?', now - lifetime);
  sql('DELETE FROM throttle WHERE until < ?', now);
}
export function consume(sql: Sql, subject: string, max: number, now = Date.now()) {
  const until = (Math.floor(now / 60000) + 1) * 60000;
  const res = sql(
    'INSERT INTO throttle VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET count = CASE WHEN until<=? THEN 1 ELSE count+1 END, until=? WHERE until<=? OR count<? RETURNING count',
    subject,
    until,
    now,
    until,
    now,
    max,
  );
  return Number(res[0]?.count) <= max;
}
function frame(socket: Socket, data: unknown) {
  socket.send(JSON.stringify(data));
}
export function drain(sql: Sql, key: string, socket: Socket, before = Date.now()) {
  // A full mailbox requires eleven batches. A reconnect must not reset this
  // budget or duplicate messages can repeatedly consume all delivery capacity.
  if (!consume(sql, 'sync:' + key, 18)) {
    frame(socket, { type: 'busy' });
    return;
  }
  const rows = sql(
    'SELECT sender,mid,box FROM pending WHERE dest=? AND created>=? AND created<=? ORDER BY rowid LIMIT 24',
    key,
    Date.now() - lifetime,
    before,
  );
  for (const r of rows) frame(socket, { type: 'envelope', from: r.sender, id: r.mid, box: r.box });
}
export async function route(
  sql: Sql,
  s: Socket,
  session: Auth,
  raw: string,
  target: (key: string) => Socket[],
) {
  if (raw.length > MAX_FRAME || new TextEncoder().encode(raw).length > MAX_FRAME) throw Error();
  const m = JSON.parse(raw),
    now = Date.now();
  const minute = Math.floor(now / 60000);
  if (session.minute !== minute) {
    session.count = 0;
    session.minute = minute;
  }
  if (++session.count > 500) throw Error();
  if (!session.key) {
    if (
      m.type !== 'prove' ||
      typeof m.key !== 'string' ||
      !keyPattern.test(m.key) ||
      typeof m.sig !== 'string' ||
      m.sig.length !== 86 ||
      now - session.issued > 20000
    )
      throw Error();
    const k = await crypto.subtle.importKey('raw', bytes(m.key), 'Ed25519', false, ['verify']);
    const ok = await crypto.subtle.verify(
      'Ed25519',
      k,
      bytes(m.sig),
      new TextEncoder().encode(authMessage(session.nonce)),
    );
    if (!ok || session.key) throw Error();
    if (target(m.key).length >= capacity.device) {
      frame(s, { type: 'busy' });
      s.close(4003, 'Device busy');
      return;
    }
    session.key = m.key;
    frame(s, { type: 'ready' });
    drain(sql, m.key, s);
    return;
  }
  if (m.type === 'ping') {
    frame(s, { type: 'pong' });
    // An open socket can miss a push during sleep. Use the existing heartbeat
    // to catch up only unacknowledged envelopes with their original IDs.
    // Idle mailboxes spend no sync credit, and fresh pushes get time to land.
    if (session.lastCatchUp === undefined || now - session.lastCatchUp >= 30_000) {
      session.lastCatchUp = now;
      const before = now - 15_000;
      if (
        sql(
          'SELECT 1 FROM pending WHERE dest=? AND created>=? AND created<=? LIMIT 1',
          session.key,
          now - lifetime,
          before,
        ).length
      )
        drain(sql, session.key, s, before);
    }
    return;
  }
  if (m.type === 'sync') {
    drain(sql, session.key, s);
    return;
  }
  if (typeof m.id !== 'string' || !idPattern.test(m.id)) throw Error();
  if (m.type === 'ack' && typeof m.from === 'string' && keyPattern.test(m.from)) {
    sql('DELETE FROM pending WHERE dest=? AND sender=? AND mid=?', session.key, m.from, m.id);
    return;
  }
  if (
    m.type !== 'send' ||
    typeof m.to !== 'string' ||
    !keyPattern.test(m.to) ||
    typeof m.box !== 'string' ||
    m.box.length < 120 ||
    !/^[-\w]+$/.test(m.box) ||
    m.to === session.key
  )
    throw Error();
  if (!consume(sql, 'net:' + session.ip, 240) || !consume(sql, 'from:' + session.key, 120)) {
    frame(s, { type: 'busy' });
    return;
  }
  // A small per-device backlog bounds storage when peers disappear.
  if (
    !sql('SELECT 1 AS existing FROM pending WHERE dest=? AND sender=? AND mid=?', m.to, session.key, m.id)
      .length
  ) {
    if (
      Number(sql('SELECT COUNT(*) AS n FROM pending WHERE dest=? AND sender=?', m.to, session.key)[0].n) >=
        capacity.pair ||
      Number(sql('SELECT COUNT(*) AS n FROM pending WHERE dest=?', m.to)[0].n) >= capacity.mailbox
    ) {
      // A stalled recipient shouldn't stall all the sender's other conversations.
      frame(s, { type: 'busy', id: m.id, to: m.to });
      return;
    }
    if (
      Number(sql('SELECT COUNT(*) AS n FROM pending WHERE sender=?', session.key)[0].n) >=
        capacity.sender ||
      Number(sql('SELECT COUNT(*) AS n FROM pending')[0].n) >= capacity.total
    ) {
      frame(s, { type: 'busy' });
      return;
    }
    sql('INSERT INTO pending VALUES(?,?,?,?,?)', m.to, session.key, m.id, m.box, now);
    for (const t of target(m.to)) {
      try {
        frame(t, { type: 'envelope', from: session.key, id: m.id, box: m.box });
      } catch {
        /* queued until reconnect */
      }
    }
  }
  frame(s, { type: 'sent', id: m.id, to: m.to, online: target(m.to).length > 0 });
}
