import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  challenge,
  authMessage,
  capacity,
  consume,
  inactive,
  initialize,
  acceptsConnection,
  route,
  sweep,
  type Sql,
  type Auth,
  type Socket,
} from '../relay/hub.ts';
import { newKey, pub, sign, ready } from '../src/identity.ts';
import { pair, until, world } from './helpers.ts';
import worker, { Mailbox } from '../relay/worker.ts';

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  const sql: Sql = (q, ...args) => db.prepare(q).all(...args) as ReturnType<Sql>;
  initialize(sql);
  t.after(() => db.close());
  const frames: { type: string; id?: string; to?: string }[] = [];
  const socket: Socket = {
    send: (raw) => frames.push(JSON.parse(raw)),
    close: () => frames.push({ type: 'closed' }),
  };
  const session = (key?: string): Auth => ({ ...challenge(socket, 'test'), key });
  const send = (s: Auth, msg: object, targets: Socket[] = []) =>
    route(sql, socket, s, JSON.stringify(msg), () => targets);
  return { sql, frames, session, socket, send };
}

test('network limits isolate a burst of sign-ins and preserve access after the next minute', (t) => {
  const { sql, session } = fixture(t);
  const peers = Array.from({ length: capacity.signingIn }, () => session());
  assert.equal(acceptsConnection(peers, 'test'), false);
  assert.equal(acceptsConnection(peers, 'other'), true);
  peers[0].key = 'connected';
  assert.equal(acceptsConnection(peers, 'test'), true);
  assert.equal(
    acceptsConnection(
      Array.from({ length: capacity.network }, () => session('connected')),
      'test',
    ),
    false,
  );
  assert.equal(consume(sql, 'test', 1, 59000), true);
  assert.equal(consume(sql, 'test', 1, 59001), false);
  assert.equal(sql('SELECT count FROM throttle')[0].count, 1);
  assert.equal(consume(sql, 'test', 1, 60000), true);
  sweep(sql, 120001);
  assert.equal(sql('SELECT 1 FROM throttle').length, 0);
});

test('a device cannot multiply live deliveries or evade the catch-up limit by reconnecting', async (t) => {
  await ready;
  const { session, send, frames, socket, sql } = fixture(t);
  const k = newKey(),
    key = pub(k);
  const proof = (a: Auth) => ({ type: 'prove', key, sig: sign(k, authMessage(a.nonce)) });
  const extra = session();
  await send(extra, proof(extra), Array(capacity.device).fill(socket));
  assert.equal(extra.key, undefined);
  assert.deepEqual(
    frames.slice(-2).map((f) => f.type),
    ['busy', 'closed'],
  );
  const one = session();
  await send(one, proof(one));
  assert.equal(one.key, key);
  assert.equal(frames.at(-1)?.type, 'ready');
  sql('UPDATE throttle SET count=18, until=? WHERE bucket=?', Date.now() + 120000, 'sync:' + key);
  await send(session(key), { type: 'sync' });
  assert.equal(frames.at(-1)?.type, 'busy');
  await assert.rejects(send(one, { type: 'ping', unused: '❄'.repeat(31000) }));
});

test('only authenticated sockets with two whole quiet minutes expire', async (t) => {
  const { session, send } = fixture(t);
  const a = session('a'.repeat(43));
  await send(a, { type: 'ping' });
  const cutoff = (a.minute + 3) * 60000;
  assert.equal(inactive(a, cutoff - 1), false);
  assert.equal(inactive(a, cutoff), true);
  assert.equal(inactive(session(), cutoff), false);
  a.minute -= 2;
  await send(a, { type: 'ping' });
  assert.equal(inactive(a, cutoff - 1), false);
});

test('a waking Mac can reclaim dead connections without evicting a live peer or losing mail', async (t) => {
  await ready;
  const { sql, session, send } = fixture(t);
  const device = newKey();
  const key = pub(device);
  const now = Date.now();
  const sockets: Socket[] = [];
  function endpoint(state: Auth) {
    const frames: { type: string; id?: string }[] = [];
    const ws = {
      readyState: 1,
      frames,
      deserializeAttachment: () => ({ ...state }),
      serializeAttachment: (a: Auth) => {
        state = { ...a };
      },
      send: (raw: string) => frames.push(JSON.parse(raw)),
      close: () => {
        ws.readyState = 2;
      },
    };
    sockets.push(ws);
    return ws;
  }
  const box = new Mailbox(
    {
      getWebSockets: () => sockets,
      storage: {
        sql: { exec: (q: string, ...args: (string | number)[]) => ({ toArray: () => sql(q, ...args) }) },
        setAlarm: async () => {},
      },
    } as any,
    {} as any,
  );
  async function reconnect() {
    const a = session();
    const ws = endpoint(a);
    await box.webSocketMessage(
      ws as any,
      JSON.stringify({
        type: 'prove',
        key,
        sig: sign(device, authMessage(a.nonce)),
      }),
    );
    return ws;
  }

  // Simulate a hibernated worker. Original timestamps stay old even on sockets
  // that have continued to send heartbeats.
  const old = now - 600_000;
  const original = { ...session(key), issued: old, minute: Math.floor(old / 60000) };
  const active = endpoint({ ...original, minute: Math.floor(now / 60000) });
  const dead = Array.from({ length: capacity.device - 1 }, () => endpoint(original));
  const sender = session('a'.repeat(43));
  const packet = { type: 'send', id: randomUUID(), to: key, box: 'z'.repeat(120) };
  await send(sender, packet);
  const back = await reconnect();
  assert.deepEqual(
    back.frames.map((f) => f.type),
    ['ready', 'envelope'],
  );
  assert.equal(back.frames[1].id, packet.id);
  assert.equal(active.readyState, 1);
  assert(dead.every((ws) => ws.readyState === 2));
  await box.webSocketMessage(back as any, JSON.stringify({ type: 'ack', from: sender.key, id: packet.id }));
  assert.equal(sql('SELECT 1 FROM pending').length, 0);
  assert.equal((await reconnect()).frames[0].type, 'ready');
  assert.equal((await reconnect()).frames[0].type, 'busy');
  assert.equal(active.readyState, 1);

  // A closing WebSocket can still be attached to the Worker. Retiring
  // stale peers must not bypass its hard limit on allocated sockets.
  while (sockets.length < 256) endpoint(original);
  const full = await box.fetch({ method: 'GET', headers: new Headers() } as any);
  assert.equal(full.status, 429);
  assert.equal(active.readyState, 1);
});

test('a saturated friend pair preserves earlier messages, retries and room for other teammates', async (t) => {
  const { session, send, frames, sql } = fixture(t);
  const a = session('a'.repeat(43)),
    b = session('b'.repeat(43)),
    c = session('c'.repeat(43));
  const packet = () => ({ type: 'send', to: b.key, id: randomUUID(), box: 'z'.repeat(120) });
  const first = packet();
  await send(a, first);
  for (let i = 1; i < capacity.pair; i++) await send(a, packet());
  const later = packet();
  await send(a, later);
  assert.deepEqual(frames.at(-1), { type: 'busy', to: b.key, id: later.id });
  await send(a, first);
  assert.equal(frames.at(-1)?.type, 'sent');
  await send(c, packet());
  assert.equal(frames.at(-1)?.type, 'sent');
  await send(b, { type: 'ack', id: first.id, from: a.key });
  await send(a, later);
  assert.equal(frames.at(-1)?.type, 'sent');
  assert.equal(sql('SELECT COUNT(*) AS n FROM pending')[0].n, capacity.pair + 1);
});

test('a full relay refuses new writes while allowing receipts and draining accepted work', async (t) => {
  const { sql, session, send, frames } = fixture(t);
  const a = session('a'.repeat(43)),
    b = session('b'.repeat(43));
  const packet = { type: 'send', to: b.key, id: randomUUID(), box: 'z'.repeat(120) };
  await send(a, packet);
  sql(
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?) INSERT INTO pending SELECT 'd'||i,'s'||i,'msg'||i,'opaque',? FROM n",
    capacity.total - 1,
    Date.now(),
  );
  const later = { ...packet, id: randomUUID() };
  await send(a, later);
  assert.equal(frames.at(-1)?.type, 'busy');
  await send(a, packet);
  assert.equal(frames.at(-1)?.type, 'sent');
  await send(b, { type: 'sync' });
  assert.equal(frames.at(-1)?.id, packet.id);
  await send(b, { type: 'ack', from: a.key, id: packet.id });
  await send(a, later);
  assert.equal(frames.at(-1)?.type, 'sent');
  assert.equal(sql('SELECT COUNT(*) AS n FROM pending')[0].n, capacity.total);
});

test('the Worker serves only health and WebSocket delivery, without an installer or updater', async () => {
  // Unknown requests must not allocate a mailbox, read a body or contact another host.
  const env = {
    get RELAY(): never {
      throw Error('Unexpected mailbox allocation');
    },
  };
  const request = (path: string, method: string) =>
    worker.fetch(
      {
        method,
        url: 'https://relay.example.org' + path,
        headers: new Headers(),
      } as any,
      env,
    );
  for (const path of [
    '/install',
    '/update',
    '/v1/invite/read',
    '/v1/update/appcast.xml',
    '/',
    '/health?debug=1',
  ]) {
    for (const method of ['POST', 'GET']) assert.equal((await request(path, method)).status, 404);
  }
  assert.deepEqual(await (await request('/health', 'GET')).json(), { ok: true, protocol: 1 });
});

test('a missed live delivery catches up on an ordinary ping without a new assignment', async (t) => {
  const { session, send, frames, sql } = fixture(t);
  const a = session('a'.repeat(43)),
    b = session('b'.repeat(43));
  const packet = { type: 'send', to: b.key, id: randomUUID(), box: 'z'.repeat(120) };
  const asleep = { send() {}, close() {} };
  await send(a, packet, [asleep]);
  assert.deepEqual(frames.at(-1), { type: 'sent', id: packet.id, to: b.key, online: true });
  const now = Date.now();
  sql('UPDATE pending SET created=? WHERE mid=?', now - 60_000, packet.id);
  await send(a, { ...packet, id: randomUUID() });
  await send(a, { ...packet, id: randomUUID(), to: 'c'.repeat(43) });
  const old = randomUUID();
  await send(a, { ...packet, id: old });
  sql('UPDATE pending SET created=? WHERE mid=?', now - 8 * 86400_000, old);
  const deliveries = () => frames.filter((f) => f.type === 'envelope').map((f) => f.id);
  await send(b, { type: 'ping' });
  assert.deepEqual(deliveries(), [packet.id]);
  assert.equal(frames.filter((f) => f.type === 'pong').length, 1);
  await send(b, { type: 'ping' });
  assert.deepEqual(deliveries(), [packet.id]);
  await send(b, { type: 'ack', from: a.key, id: packet.id });
  await send(session(b.key), { type: 'ping' });
  assert.deepEqual(deliveries(), [packet.id]);
  assert.equal(sql('SELECT COUNT(*) AS n FROM pending WHERE mid=?', packet.id)[0].n, 0);
});

for (const missed of ['push', 'ack'] as const)
  test('heartbeat recovers a lost ' + missed + ' without repeating a run', async (t) => {
    const { a, b, dir, ask } = await world(t);
    const db = new DatabaseSync(join(dir, 'relay.sqlite'));
    t.after(() => db.close());
    // Exercise the actual inbox and relay, dropping a single frame on the
    // receiver's socket. The relay and both apps remain connected throughout.
    const socket = b.link.socket!;
    const pending = (task: string) => db.prepare('SELECT 1 FROM pending WHERE mid=?').get(task);
    let dropped = false;
    const req = ask();
    if (missed === 'push') {
      const [deliver] = socket.listeners('message');
      socket.removeAllListeners('message');
      socket.on('message', (raw, binary) => {
        const packet = JSON.parse(raw.toString());
        if (!dropped && packet.type === 'envelope' && packet.id === req.task) {
          dropped = true;
          return;
        }
        deliver.call(socket, raw, binary);
      });
    } else {
      const send = socket.send.bind(socket);
      t.mock.method(socket, 'send', (data: string) => {
        const packet = JSON.parse(data);
        if (!dropped && packet.type === 'ack' && packet.id === req.task) {
          dropped = true;
          return;
        }
        send(data);
      });
    }
    await until(() => dropped && req.progress(a)?.delivery?.online !== false && !a.data.outbox.length);
    if (missed === 'ack') {
      await until(() => req.progress()?.state === 'waiting');
      req.allow();
      await until(() => req.progress(a)?.state === 'complete');
    } else {
      assert.equal(req.progress(), undefined);
      assert.equal(req.progress(a)?.delivery?.online, true);
    }
    assert(pending(req.task));
    db.prepare('UPDATE pending SET created=? WHERE mid=?').run(Date.now() - 60000, req.task);
    socket.send('{"type":"ping"}');
    await until(() => !pending(req.task), 'Original delivery never acknowledged');
    if (missed === 'push') {
      await until(() => req.progress()?.state === 'waiting');
      req.allow();
      await until(() => req.progress(a)?.state === 'complete');
    }
    assert.equal(b.link.socket, socket);
    assert.equal(b.data.runs.length, 1);
    assert.equal(b.data.lanes[req.lane].messages.filter((m) => m.request === req.task).length, 1);
    assert.equal(a.data.lanes[req.lane].messages.filter((m) => m.status === 'complete').length, 1);
  });

test('an offline full mailbox does not block another live conversation', async (t) => {
  const { a, b, c } = await world(t);
  await pair(a, c);
  await b.link.stop();
  const note = (to: string, body: string, lane?: string) =>
    a.act({
      op: 'send',
      lane,
      title: 'Catch up',
      recipients: [to],
      data: { type: 'note', body },
    });
  const l = note(b.data.me, 'First').lane;
  for (let i = 1; i <= capacity.pair; i++) note(b.data.me, 'Update ' + i, l);
  await until(() => a.link.deferred.has(b.data.me), 'Recipient did not back off', 12000);
  const live = note(c.data.me, 'Other conversation').lane;
  await until(() => c.data.lanes[live]?.messages[0]?.body === 'Other conversation');
  assert.equal(a.link.state, 'live');
  assert.equal(a.data.outbox.filter((o) => o.to === b.data.me).length, 1);
  b.link.start();
  await until(() => b.data.lanes[l]?.messages.length === capacity.pair, 'Catch up lost a batch', 15000);
  a.link.deferred.set(b.data.me, 0);
  a.link.flush();
  await until(() => b.data.lanes[l]?.messages.length === capacity.pair + 1);
  assert.equal(new Set(b.data.lanes[l].messages.map((m) => m.id)).size, capacity.pair + 1);
  assert.equal(b.data.runs.length, 0);
});
