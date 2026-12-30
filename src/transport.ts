import WebSocket from 'ws';
import { authMessage, MAX_FRAME } from '../relay/hub.ts';
import { sign, pub, seal } from './identity.ts';
import { audit, type Store } from './store.ts';
import { WEEK, type BuildPacket } from './protocol.ts';

export class Connection {
  store: Store;
  socket?: WebSocket;
  state: 'offline' | 'connecting' | 'live' | 'busy' = 'offline';
  retry?: ReturnType<typeof setTimeout>;
  timer?: ReturnType<typeof setInterval>;
  stopped = true;
  delay = 400;
  last = 0;
  sendAt = 0;
  incoming = 0;
  active = new Set<string>();
  deferred = new Map<string, number>();
  notify: () => void = () => {};
  deliver: (from: string, id: string, box: string) => void;
  constructor(store: Store, deliver: Connection['deliver']) {
    this.store = store;
    this.deliver = deliver;
  }
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
    this.timer = setInterval(() => {
      const now = Date.now();
      if (this.socket && now - this.last > 78000) this.socket.terminate();
      else if (this.state === 'live' && this.socket?.readyState === WebSocket.OPEN) {
        if (now - this.last > 30000) this.socket.send('{"type":"ping"}');
        if (this.active.size && now - this.sendAt > 30000) this.socket.terminate();
        this.flush();
      }
    }, 10000).unref();
  }
  async stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    clearInterval(this.timer);
    const ws = this.socket;
    this.socket = undefined;
    this.active.clear();
    this.deferred.clear();
    this.state = 'offline';
    if (ws && ws.readyState !== WebSocket.CLOSED) {
      await new Promise<void>((done) => {
        const timer = setTimeout(() => ws.terminate(), 1300);
        ws.once('close', () => {
          clearTimeout(timer);
          done();
        });
        if (ws.readyState === WebSocket.OPEN) ws.close(1000);
        else ws.terminate();
      });
    }
  }
  switch() {
    this.stop();
    this.start();
  }
  // On wake a dead TCP connection can still report OPEN. Replace the
  // transport, never the device, outbox or executor. Late callbacks from the
  // previous socket are ignored by the existing identity checks in connect().
  resume() {
    if (this.stopped || !this.store.data.relay || this.state === 'busy') return;
    clearTimeout(this.retry);
    const previous = this.socket;
    this.socket = undefined;
    this.active.clear();
    previous?.terminate();
    this.delay = 400;
    this.connect();
  }
  // Reuse the normal authenticated transport, but never leave a build check in
  // the local outbox for a reconnect. Delayed relay deliveries expire at both ends.
  sendCheck(to: string, id: string, data: BuildPacket) {
    const ws = this.socket;
    if (
      !ws ||
      this.state !== 'live' ||
      ws.readyState !== WebSocket.OPEN ||
      this.active.size >= 16 ||
      this.deferred.has(to)
    )
      return false;
    const at = Date.now();
    const box = seal(this.store.keys, to, { v: 1, id, at, from: this.store.data.me, data });
    ws.send(JSON.stringify({ type: 'send', to, id, box }));
    return true;
  }
  flush() {
    const s = this.socket;
    if (!s || this.state !== 'live' || s.readyState !== WebSocket.OPEN) return;
    const now = Date.now();
    if (this.store.data.outbox.some((o) => o.at < now - WEEK)) {
      this.store.write((state) => {
        const old = state.outbox.filter((o) => o.at < now - WEEK);
        state.outbox = state.outbox.filter((o) => o.at >= now - WEEK);
        for (const item of old)
          audit(
            state,
            state.me,
            'Delivery unconfirmed',
            item.lane ?? item.id,
            'Message expired before the relay confirmed it.',
          );
      });
    }
    for (const [recipient, until] of this.deferred) if (now >= until) this.deferred.delete(recipient);
    for (const item of this.store.data.outbox) {
      const label = item.id + item.to;
      if (this.active.has(label) || this.deferred.has(item.to)) continue;
      if (this.active.size >= 16) break;
      if (item.grant && this.store.data.grants[item.grant]?.revoked) continue;
      s.send(JSON.stringify({ type: 'send', to: item.to, id: item.id, box: item.box }));
      this.active.add(label);
      this.sendAt = now;
    }
  }
  connect() {
    const addr = this.store.data.relay;
    if (this.stopped || !addr) return;
    this.state = 'connecting';
    this.notify();
    this.last = Date.now();
    this.incoming = 0;
    const ws = (this.socket = new WebSocket(addr, {
      handshakeTimeout: 9000,
      maxPayload: MAX_FRAME,
      perMessageDeflate: false,
      followRedirects: false,
    }));
    ws.on('message', (buf) => {
      if (this.socket !== ws || ws.readyState !== WebSocket.OPEN) return;
      try {
        this.last = Date.now();
        const msg = JSON.parse(buf.toString());
        switch (msg.type) {
          case 'challenge':
            if (
              this.state !== 'connecting' ||
              typeof msg.nonce !== 'string' ||
              !/^[a-f\d-]{36}$/.test(msg.nonce)
            )
              throw Error();
            ws.send(
              JSON.stringify({
                type: 'prove',
                key: pub(this.store.keys),
                sig: sign(this.store.keys, authMessage(msg.nonce)),
              }),
            );
            break;
          case 'ready':
            this.state = 'live';
            this.delay = 400;
            this.notify();
            this.flush();
            break;
          case 'sent': {
            if (!this.active.delete(msg.id + msg.to)) break;
            this.store.write((s) => {
              const item = s.outbox.find((o) => o.id === msg.id && o.to === msg.to);
              const p = item?.lane ? s.lanes[item.lane]?.tasks[item.id]?.progress[item.to] : undefined;
              if (p && p.seq === 0 && typeof msg.online === 'boolean')
                p.delivery = { at: Date.now(), online: msg.online };
              s.outbox = s.outbox.filter((o) => o.id !== msg.id || o.to !== msg.to);
            });
            this.flush();
            break;
          }
          case 'busy':
            if (typeof msg.to === 'string' && typeof msg.id === 'string') {
              // A stale receipt or a dropped build check must not delay real tasks.
              if (!this.active.delete(msg.id + msg.to)) break;
              this.deferred.set(msg.to, Date.now() + 30000);
              this.flush();
              break;
            }
            this.state = 'busy';
            this.delay = 30000;
            ws.close();
            break;
          case 'envelope': {
            if (this.state !== 'live') throw Error();
            this.deliver(msg.from, msg.id, msg.box);
            ws.send(JSON.stringify({ type: 'ack', from: msg.from, id: msg.id }));
            if (++this.incoming % 24 === 0) ws.send('{"type":"sync"}');
            break;
          }
        }
      } catch {
        ws.terminate();
      }
    });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      if (this.socket !== ws) return;
      this.socket = undefined;
      this.active.clear();
      if (this.state !== 'busy') this.state = 'offline';
      this.notify();
      if (!this.stopped) {
        this.retry = setTimeout(() => this.connect(), this.delay + Math.random() * 300).unref();
        this.delay = Math.min(this.delay * 1.9, 30000);
      }
    });
  }
}
