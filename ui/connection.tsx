import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, CircleAlert, LoaderCircle, PlugZap, RefreshCw, Terminal } from 'lucide-react';
import { useApp, type Data } from './common.tsx';
import { api } from './network.ts';
import type { PluginState } from '../src/install.ts';
import type { ReceiverStatus } from '../src/receiver-status.ts';

type Diagnostic = ReceiverStatus & {
  plugin: PluginState;
  personal?: boolean;
  separate?: boolean;
  review?: string;
  hint?: string;
};
export function connectionDetail(status?: ReceiverStatus) {
  if (!status) return 'Checking Codex…';
  if (!status.signedIn) {
    if (status.check === 'signIn') return 'Sign in to Codex with ChatGPT, then check again.';
    if (status.check === 'profile') return 'Check your Codex provider and local policy.';
    return 'Open Codex and check the CLI, then check again.';
  }
  if (status.check === 'reviewAccess') return 'Codex access changed. Review grants in Friends.';
  return {
    full: 'Signed in · Full access',
    read: 'Signed in · Read only',
    workspace: 'Signed in · Workspace edits',
    default: status.workspaceAvailable
      ? 'Signed in · Sessions may be read-only. Allow builds in Friends.'
      : 'Signed in · Sessions may be read-only.',
    custom: 'Signed in · Custom settings',
  }[status.mode];
}
export function useConnection(d?: Data) {
  const [status, set] = useState<Diagnostic>();
  const [busy, work] = useState<'checking' | 'installing' | 'linking'>();
  const [issue, report] = useState('');
  const ticket = useRef(0);
  const lastCheck = useRef(0);
  const profile = d?.initialized && !d.demo ? d.me : '';
  const check = useCallback(async () => {
    if (!profile) return;
    const current = ++ticket.current;
    lastCheck.current = Date.now();
    work('checking');
    report('');
    try {
      const info: Diagnostic = await api('connection');
      if (current === ticket.current) set(info);
    } catch {
      if (current === ticket.current) {
        set(undefined);
        report('Couldn’t check Codex. Try again.');
      }
    } finally {
      if (current === ticket.current) work(undefined);
    }
  }, [profile]);
  useEffect(() => {
    set(undefined);
    if (profile) void check();
    return () => {
      ticket.current++;
    };
  }, [check, profile]);
  // Recheck a local failure or a replaced grant without requiring a
  // relaunch. Never use remote conversation activity as a poll trigger.
  const failedRun = d?.runs.findLast((r) => r.outcome === 'not_started')?.id;
  const rules = Object.values(d?.trust ?? {})
    .map((r) => r.id + '.' + r.accountCount)
    .join(',');
  const prior = useRef({ profile, failedRun, rules });
  useEffect(() => {
    if (busy) return;
    const previous = prior.current;
    prior.current = { profile, failedRun, rules };
    if (
      profile &&
      previous.profile === profile &&
      ((failedRun && failedRun !== previous.failedRun) ||
        (status?.check === 'reviewAccess' && previous.rules !== rules))
    )
      void check();
  }, [busy, check, failedRun, profile, rules, status?.check]);
  // Refresh on return, not a timer. Incoming requests check independently,
  // including when the owner has no window open.
  useEffect(() => {
    if (!profile || busy) return;
    const refresh = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastCheck.current > 60000) void check();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [check, busy, profile]);
  useEffect(() => {
    const receive = (event: Event) => {
      const { op, value } = (event as CustomEvent).detail;
      if (op !== 'plugin') return;
      if (value === 'installed') void check();
      else {
        work(undefined);
        report('Installation failed. Check the Codex CLI and try again.');
      }
    };
    window.addEventListener('friends', receive);
    return () => window.removeEventListener('friends', receive);
  }, [check]);
  async function isolate() {
    if (!profile || busy) return;
    work('linking');
    report('');
    const current = ++ticket.current;
    try {
      await api('isolate', { device: profile });
      if (ticket.current === current) await check();
    } catch (err: any) {
      if (ticket.current === current) {
        report(err.message);
        work(undefined);
      }
    }
  }
  function install() {
    if (!d?.native || !profile || busy) return;
    work('installing');
    report('');
    (window as any).webkit.messageHandlers.friends.postMessage({ op: 'plugin' });
  }
  const ready = status?.check === 'connected' && status.plugin === 'installed';
  const receiverIssue =
    !profile || status?.check === 'connected'
      ? undefined
      : status?.check === 'reviewAccess'
        ? 'Review access'
        : status?.check === 'signIn'
          ? 'Sign in to Codex'
          : !status && !issue
            ? 'Checking Codex…'
            : 'Check Codex';
  return {
    status,
    receiverIssue,
    label: status?.check === 'reviewAccess' ? 'Review access' : ready ? 'Codex connected' : 'Connect Codex',
    busy,
    issue,
    check,
    install,
    isolate,
    ready,
  };
}
export function ConnectionLink() {
  const { connection: c, modal, d } = useApp();
  if (d.demo) return null;
  return (
    <button
      className={'connection-link ' + (c.ready ? 'ready' : '')}
      onClick={() => modal({ kind: 'connection' })}
    >
      {c.busy ? <LoaderCircle className="spin" /> : c.ready ? <Check /> : <PlugZap />}
      {c.busy === 'installing' ? 'Installing…' : c.busy ? 'Checking Codex…' : c.label}
      {!c.ready && !c.busy && <ChevronRight />}
    </button>
  );
}
export function SeparateProfile() {
  const { connection: c } = useApp();
  return (
    <div className="profile-link stack">
      <small>Use a separate profile for custom access. Sign in with the same ChatGPT account.</small>
      <button type="button" className="soft" disabled={!!c.busy} onClick={c.isolate}>
        {c.busy === 'linking' ? (
          <>
            <LoaderCircle className="spin" />
            Finish in your browser…
          </>
        ) : (
          'Set up separate profile'
        )}
      </button>
      {c.issue && (
        <p className="hint red" role="alert">
          {c.issue}
        </p>
      )}
    </div>
  );
}
export function Connection() {
  const {
    d,
    connection: { ready, status, busy, check, install, issue },
  } = useApp();
  const plugin = status?.plugin;
  const installed = plugin === 'installed';
  const canInstall = plugin === 'missing' || plugin === 'update';
  function flag(on: boolean) {
    return (
      <span className={'check-flag ' + (on ? 'ok' : '')}>
        {busy ? <LoaderCircle className="spin" /> : on ? <Check /> : <CircleAlert />}
      </span>
    );
  }
  return (
    <div className="connection stack">
      <div className="checks">
        <div>
          {flag(status?.check === 'connected')}
          <div>
            <strong>Local Codex</strong>
            <small>{issue && !status ? 'Connection unconfirmed' : connectionDetail(status)}</small>
          </div>
        </div>
        <div>
          {flag(installed)}
          <div>
            <strong>Agent Space plugin</strong>
            <small>
              {!plugin
                ? 'Checking plugin…'
                : installed
                  ? 'Available in new Codex chats.'
                  : plugin === 'other'
                    ? 'Already paired with a different local profile.'
                    : plugin === 'disabled'
                      ? 'Disabled in Codex. Check your plugins.'
                      : plugin === 'unavailable'
                        ? 'Check your Codex CLI version.'
                        : 'Ask friends directly from Codex.'}
            </small>
          </div>
        </div>
      </div>
      {!ready &&
        canInstall &&
        (d.native ? (
          <button type="button" className="primary full" disabled={!!busy} onClick={install}>
            {busy === 'installing' ? <LoaderCircle className="spin" /> : <PlugZap />}
            {busy === 'installing'
              ? 'Installing…'
              : plugin === 'update'
                ? 'Update plugin'
                : 'Install Codex plugin'}
          </button>
        ) : (
          <p className="hint">
            <Terminal /> Run <code>node browser/cli.cjs install</code> in the download folder, or{' '}
            <code>npm run plugin:install</code> in the source checkout.
          </p>
        ))}
      {issue && (
        <p className="red hint" role="alert">
          {issue}
        </p>
      )}
      <div className="inline between">
        <small>Approved runs use your ChatGPT plan.</small>
        <button type="button" className="link" disabled={!!busy} onClick={check}>
          <RefreshCw />
          Check again
        </button>
      </div>
    </div>
  );
}
