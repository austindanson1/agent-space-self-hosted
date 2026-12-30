import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer, WebSocket } from 'ws';
import {
  acceptsConnection,
  challenge,
  consume,
  inactive,
  initialize,
  route,
  sweep,
  MAX_FRAME,
  type Auth,
  type Sql,
} from './hub.ts';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

export async function listenRelay(file: string, port = 4761, host = '127.0.0.1') {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  const sql: Sql = (q, ...a) => db.prepare(q).all(...a) as ReturnType<Sql>;
  initialize(sql);
  sweep(sql);
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const health = req.method === 'GET' && req.url === '/health';
    res.writeHead(health ? 200 : 404);
    res.end(JSON.stringify(health ? { ok: true, protocol: 1 } : { error: 'Use an Agent Space client.' }));
  });
  const sessions = new Map<WebSocket, Auth>();
  function retireIdle() {
    const now = Date.now();
    for (const [socket, session] of sessions) {
      if (!inactive(session, now)) continue;
      sessions.delete(socket);
      socket.terminate();
    }
  }
  const ws = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME, perMessageDeflate: false });
  server.on('upgrade', (req, sock, head) => {
    const ip = createHash('sha256')
      .update(req.socket.remoteAddress || 'local')
      .digest('hex');
    retireIdle();
    if (
      req.headers.origin !== undefined ||
      req.method !== 'GET' ||
      req.url !== '/' ||
      sessions.size >= 512 ||
      !acceptsConnection(sessions.values(), ip) ||
      !consume(sql, 'connect:' + ip, 60)
    ) {
      sock.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    ws.handleUpgrade(req, sock, head, (c) => {
      c.on('error', () => c.terminate());
      const session = challenge(c, ip);
      sessions.set(c, session);
      const timer = setTimeout(() => {
        if (!session.key) c.terminate();
      }, 21000);
      c.once('close', () => {
        clearTimeout(timer);
        sessions.delete(c);
      });
      let tail = Promise.resolve();
      let queued = 0;
      c.on('message', (raw, isBinary) => {
        // Do not build an unbounded promise chain while the proof is in flight.
        if (isBinary || queued >= 64 || c.bufferedAmount > 48 * MAX_FRAME) {
          c.terminate();
          return;
        }
        queued++;
        tail = tail
          .then(async () => {
            if (inactive(session)) return c.terminate();
            if (c.readyState === WebSocket.OPEN)
              await route(sql, c, session, raw.toString(), (key) =>
                Array.from(sessions)
                  .filter(([ws, a]) => a.key === key && ws.readyState === WebSocket.OPEN && !inactive(a))
                  .map(([c]) => c),
              );
          })
          .catch(() => {
            c.close(4001, 'Invalid message');
          })
          .finally(() => {
            queued--;
          });
      });
    });
  });
  const cleanup = setInterval(() => {
    retireIdle();
    sweep(sql);
  }, 60000).unref();
  server.listen(port, host);
  try {
    await once(server, 'listening');
  } catch (err) {
    clearInterval(cleanup);
    db.close();
    throw err;
  }
  return {
    url: 'ws://' + host + ':' + (server.address() as AddressInfo).port + '/',
    async close() {
      clearInterval(cleanup);
      for (const c of sessions.keys()) c.terminate();
      ws.close();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      db.close();
    },
  };
}
