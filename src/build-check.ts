import { randomUUID } from 'node:crypto';
import type { Companion } from './companion.ts';
import { rememberDelivery } from './events.ts';
import type { MacRelease } from './mac-release.ts';
import { assert, type BuildPacket } from './protocol.ts';
import { audit } from './store.ts';

const lifetime = 12_000;
type Result = 'matched' | 'different' | 'unconfirmed';
type Pending = { id: string; finish: (status: Result) => void };

// One explicit comparison between two live apps. Never infer a build from a
// conversation, enqueue work on timeout, or cache a match for future requests.
export class BuildChecks {
  private app: Companion;
  private pending = new Map<string, Pending>();
  private lastResponse = new Map<string, number>();
  constructor(app: Companion) {
    this.app = app;
  }

  private available(key: string) {
    const { data, closed, demo, link } = this.app;
    const friend = data.contacts[key];
    return (
      !closed &&
      !demo &&
      data.initialized &&
      !data.paused &&
      link.state === 'live' &&
      key !== data.me &&
      !!friend?.confirmed &&
      !friend.blocked
    );
  }

  async compare({ target, version, build }: MacRelease & { target: string }, signal?: AbortSignal) {
    const app = this.app;
    const local = app.executor.runner.direct?.localApp;
    assert(
      local && local.version === version && local.build === build,
      'Verify the requested version and build on this Mac first.',
    );
    assert(
      app.data.contacts[target]?.confirmed && !app.data.contacts[target].blocked,
      'Choose one confirmed friend.',
    );
    const expected = { version, build };
    if (!this.available(target) || signal?.aborted || this.pending.has(target) || this.pending.size >= 8)
      return { status: 'unconfirmed', expected };
    const id = randomUUID();
    const started = Date.now();
    const status = await new Promise<Result>((resolve) => {
      const cancel = () => finish('unconfirmed');
      const changed = () => {
        if (!this.available(target)) cancel();
      };
      const timer = setTimeout(cancel, lifetime);
      const finish = (result: Result) => {
        clearTimeout(timer);
        app.events.off('changed', changed);
        signal?.removeEventListener('abort', cancel);
        this.pending.delete(target);
        const age = Date.now() - started;
        resolve(age >= 0 && age < lifetime && this.available(target) ? result : 'unconfirmed');
      };
      this.pending.set(target, { id, finish });
      app.events.on('changed', changed);
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        if (!app.link.sendCheck(target, id, { kind: 'buildCheck', build })) cancel();
      } catch {
        cancel();
      }
    });
    return { status, expected };
  }

  // Called only after unseal verified the signature, sender, ID and recipient.
  receive(from: string, id: string, at: number, data: BuildPacket) {
    const now = Date.now();
    if (!this.available(from) || Math.abs(at - now) >= lifetime) return;
    if (data.kind === 'buildResult') {
      const pending = this.pending.get(from);
      if (pending?.id === data.request) pending.finish(data.matches ? 'matched' : 'different');
      return;
    }
    const app = this.app;
    const local = app.executor.runner.direct?.localApp;
    const trust = Object.values(app.data.trust ?? {}).find(
      (r) => r.by === from && r.direct && r.accountKey && !r.revoked && r.issued <= at,
    );
    if (!local || !trust) return;
    if (now - (this.lastResponse.get(from) ?? 0) < lifetime) return;
    this.lastResponse.set(from, now);
    app.store.write((s) => {
      rememberDelivery(s, from + ':' + id, now);
      audit(s, from, 'Compared Agent Space builds', id);
    });
    // Never send the installed version, a device identifier, or a reason for silence.
    app.link.sendCheck(from, randomUUID(), {
      kind: 'buildResult',
      request: id,
      matches: local.build === data.build,
    });
  }
}
