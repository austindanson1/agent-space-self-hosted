import type {
  DurableObjectState,
  DurableObjectNamespace,
  WebSocket as CFSocket,
  Request as CFRequest,
  Response as CFResponse,
} from '@cloudflare/workers-types';
import {
  acceptsConnection,
  challenge,
  consume,
  inactive,
  initialize,
  route,
  sweep,
  type Auth,
  type Sql,
} from './hub.ts';
type Env = { RELAY: DurableObjectNamespace };
declare const WebSocketPair: { new (): { 0: CFSocket; 1: CFSocket } };
const output = (body: string | null, status: number, socket?: CFSocket) =>
  new Response(body, { status, ...(socket ? { webSocket: socket } : {}) }) as unknown as CFResponse;
function current(socket: CFSocket): Auth | undefined {
  if (socket.readyState !== 1) return;
  const session: Auth = socket.deserializeAttachment();
  if (!inactive(session)) return session;
  socket.close(4004, 'Reconnect');
}
export default {
  async fetch(request: CFRequest, env: Env) {
    const url = new URL(request.url);
    if (url.pathname === '/health' && request.method === 'GET' && !url.search)
      return Response.json({ ok: true, protocol: 1 });
    if (
      request.method !== 'GET' ||
      url.pathname !== '/' ||
      url.search ||
      request.headers.has('Origin') ||
      request.headers.get('Upgrade')?.toLowerCase() !== 'websocket'
    )
      return output('Agent Space encrypted delivery', 404);
    return env.RELAY.get(env.RELAY.idFromName('mailbox-v1')).fetch(request);
  },
};
export class Mailbox {
  state: DurableObjectState;
  sql: Sql;
  constructor(state: DurableObjectState, _env: Env) {
    this.state = state;
    this.sql = (query, ...params) => state.storage.sql.exec(query, ...params).toArray() as ReturnType<Sql>;
    initialize(this.sql);
  }
  async fetch(req: CFRequest) {
    const addr = req.headers.get('cf-connecting-ip') || 'local';
    const ip = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(addr))),
    ).join('.');
    const sockets = this.state.getWebSockets();
    const active = sockets.map(current).filter((a): a is Auth => !!a);
    // Include closing sockets in the absolute resource limit until the host releases them.
    if (sockets.length >= 256 || !acceptsConnection(active, ip) || !consume(this.sql, 'connect:' + ip, 45))
      return output('Try later', 429);
    const pair = new WebSocketPair();
    this.state.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment(challenge(pair[1], ip));
    const alarm = await this.state.storage.getAlarm();
    if (!alarm || alarm > Date.now() + 30000) await this.state.storage.setAlarm(Date.now() + 30000);
    return output(null, 101, pair[0]);
  }
  async webSocketMessage(socket: CFSocket, raw: string | ArrayBuffer) {
    try {
      if (typeof raw !== 'string') throw Error();
      const a = current(socket);
      if (!a) return;
      await route(this.sql, socket, a, raw, (key) =>
        this.state.getWebSockets().filter((t) => current(t)?.key === key),
      );
      socket.serializeAttachment(a);
    } catch {
      socket.close(4001, 'Invalid message');
    }
  }
  webSocketClose(socket: CFSocket) {
    socket.close(1000, 'Closed');
  }
  webSocketError(socket: CFSocket) {
    socket.close(1011, 'Connection lost');
  }
  async alarm() {
    sweep(this.sql);
    let needsAuth = false;
    for (const ws of this.state.getWebSockets()) {
      const a = current(ws);
      if (!a) continue;
      if (!a.key && Date.now() - a.issued > 20000) ws.close(4002, 'Sign in again');
      else if (!a.key) needsAuth = true;
    }
    if (
      needsAuth ||
      this.sql('SELECT 1 FROM throttle LIMIT 1').length ||
      this.sql('SELECT 1 FROM pending LIMIT 1').length ||
      this.state.getWebSockets().length
    )
      await this.state.storage.setAlarm(Date.now() + (needsAuth ? 30000 : 3600000));
  }
}
