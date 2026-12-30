import type { Companion } from './companion.ts';
import { attention } from './attention.ts';

// The inbox can be completely unloaded at login. Only a coarse connection
// label and the existing decision count travel over the child process pipe.
export function watchAvailability(app: Companion, send: (frame: string) => void) {
  let prior = '';
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const sync = () => {
    clearTimeout(expiry);
    if (app.closed || app.demo) return;
    const s = app.data;
    const now = Date.now();
    const pending = Object.values(s.pending)
      .filter((p) => p.side === 'incoming' && p.invite.expires > now)
      .map((p) => ({ side: p.side, expires: p.invite.expires }));
    if (pending.length) {
      const next = Math.min(...pending.map((p) => p.expires));
      expiry = setTimeout(sync, Math.min(2147483647, next - now + 1)).unref();
    }
    const status = !s.initialized ? 'setup' : s.paused ? 'paused' : app.link.state;
    const { badge } = attention(
      {
        me: s.me,
        lanes: s.lanes,
        badges: s.badges,
        paused: s.paused,
        demo: false,
        pending,
        replying: [...app.replying.keys()],
      },
      now,
    );
    const frame = JSON.stringify({ status, badge });
    if (frame === prior) return;
    prior = frame;
    send(frame);
  };
  app.events.on('changed', sync);
  sync();
  return () => {
    clearTimeout(expiry);
    app.events.off('changed', sync);
  };
}
