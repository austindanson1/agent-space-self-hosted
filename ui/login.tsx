import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Orbit, X } from 'lucide-react';
import { IconBtn, useApp } from './common.tsx';

type LoginState = {
  op: 'loginState';
  state: 'off' | 'on' | 'approval' | 'unavailable';
  offer: 'true' | 'false';
};

// This setting belongs to the installed Mac app. It never goes through the
// companion API, the shared profile or the "Save settings" request.
export function LoginControl({ offer = false }: { offer?: boolean }) {
  const { d, notify } = useApp();
  const [status, setStatus] = useState<LoginState>();
  const enabling = useRef(false);
  const announce = useRef(notify);
  announce.current = notify;
  useEffect(() => {
    if (!d.native || d.demo) return;
    function read(e: Event) {
      const detail = (e as CustomEvent<LoginState>).detail;
      if (detail.op !== 'loginState') return;
      setStatus(detail);
      if (enabling.current && detail.state === 'on') {
        announce.current('Starts in the menu bar at login');
      }
      enabling.current = false;
    }
    function refresh() {
      (window as any).webkit?.messageHandlers?.friends?.postMessage({ op: 'loginState' });
    }
    window.addEventListener('friends', read);
    window.addEventListener('focus', refresh);
    refresh();
    return () => {
      window.removeEventListener('friends', read);
      window.removeEventListener('focus', refresh);
    };
  }, [d.native, d.demo]);

  if (!status || !d.native || d.demo) return null;
  if (offer) {
    if (status.offer !== 'true') return null;
    return (
      <div className="login-offer">
        <button
          type="button"
          data-login-choice="enableLogin"
          onClick={(event) => {
            enabling.current = event.isTrusted;
          }}
        >
          <Orbit />
          <span>
            <strong>Open at login</strong>
            <small>Stay available after a restart.</small>
          </span>
        </button>
        <IconBtn label="Dismiss login suggestion" data-login-choice="dismissLogin">
          <X />
        </IconBtn>
      </div>
    );
  }
  const needsSettings = status.state === 'unavailable' || status.state === 'approval';
  return (
    <div className="rule inline between">
      <span>
        <strong id="login-label">Open at login</strong>
        <small>
          {needsSettings
            ? 'Check Agent Space in Mac Login Items.'
            : 'Start quietly in the menu bar on this Mac.'}
        </small>
      </span>
      {needsSettings ? (
        <button type="button" className="link" data-login-choice="openLoginItems">
          Login Items <ArrowUpRight aria-hidden="true" />
        </button>
      ) : (
        <button
          type="button"
          role="switch"
          className="login-switch"
          aria-labelledby="login-label"
          aria-checked={status.state === 'on'}
          data-login-choice={status.state === 'off' ? 'enableLogin' : 'disableLogin'}
        />
      )}
    </div>
  );
}
