import { useState } from 'react';
import {
  ArrowRight,
  FlaskConical,
  FolderGit2,
  LoaderCircle,
  Link2,
  LockKeyhole,
  PlugZap,
  Settings2,
  ShieldCheck,
} from 'lucide-react';
import { Avatar, Brand, Form, IconBtn, RunButton, first, useApp } from './common.tsx';
import { ConnectionLink } from './connection.tsx';
import { InviteLink } from './pairing.tsx';
import { Orbit } from './orbit.tsx';

export function Home({ link }: { link: string | null }) {
  const { d, act, practice, modal } = useApp();
  const [name, set] = useState(d.name),
    [relay, setRelay] = useState(d.relay);
  return (
    <main className="entry intro-screen">
      <header className="entry-head">
        <Brand />
        <RunButton run={practice} className="quiet">
          <FlaskConical />
          Try demo
        </RunButton>
      </header>
      <section className="intro-main">
        <div className="intro-graphic">
          <Orbit />
        </div>
        <div className="intro-form">
          <h1>
            Join your <span>team.</span>
          </h1>
          <p>Use the relay address from your invite.</p>
          <Form
            onSubmit={async () => {
              await act({ op: 'setup', name, relay, limits: d.limits });
              if (link) modal({ kind: 'invite', link });
            }}
          >
            <label>
              Display name
              <input
                value={name}
                onChange={(e) => set(e.target.value)}
                placeholder="Your name"
                maxLength={48}
                required
                autoFocus
              />
            </label>
            <label>
              Team relay
              <input
                value={relay}
                onChange={(e) => setRelay(e.target.value)}
                placeholder="wss://relay.example.org"
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                maxLength={300}
                required
              />
            </label>
            <button className="primary full" disabled={!name.trim() || !relay.trim()}>
              {link ? 'Open invite' : 'Continue'}
              <ArrowRight />
            </button>
          </Form>
        </div>
      </section>
    </main>
  );
}

export function FirstFriend() {
  const { d, modal, practice, connection: c } = useApp();
  const pair = d.pending[0],
    inbound = pair?.side === 'incoming';
  const title = pair ? (inbound ? 'Confirm ' : 'Waiting for ') + first(pair.other.name) : '';
  const canInstall = d.native && c.status?.signedIn && ['missing', 'update'].includes(c.status.plugin);
  return (
    <main className="entry">
      <header className="entry-head">
        <Brand />
        <div className="entry-tools">
          <ConnectionLink />
          <IconBtn label="Projects" onClick={() => modal({ kind: 'projects' })}>
            <FolderGit2 />
          </IconBtn>
          <IconBtn label="Profile and settings" onClick={() => modal({ kind: 'settings' })}>
            <Settings2 />
          </IconBtn>
        </div>
      </header>
      <section className="entry-body">
        <div className="entry-graphic">
          <Orbit />
        </div>
        <div className="entry-content">
          {pair ? (
            <>
              <h1>{title}</h1>
              <p>Compare codes on a channel you trust.</p>
              <button className="primary" onClick={() => modal({ kind: 'invite' })}>
                <ShieldCheck />
                Show code
              </button>
            </>
          ) : canInstall || c.busy === 'installing' ? (
            <>
              <h1>
                Connect <span>Codex</span>
              </h1>
              <p>Ask friends from any new Codex chat.</p>
              <button className="primary" disabled={!!c.busy} onClick={c.install}>
                {c.busy ? <LoaderCircle className="spin" /> : <PlugZap />}
                {c.busy
                  ? 'Installing…'
                  : c.status?.plugin === 'update'
                    ? 'Update plugin'
                    : 'Install Codex plugin'}
              </button>
              <button className="link" onClick={() => modal({ kind: 'invite' })}>
                Pair first
                <ArrowRight />
              </button>
              {c.issue && <p className="hint red">{c.issue}</p>}
            </>
          ) : (
            <>
              <h1>
                Invite a <span>friend</span>
              </h1>
              <p>
                {d.paused
                  ? 'Your agent is paused.'
                  : 'Ask Codex to text or email an invite, or copy it here.'}
              </p>
              <div className="entry-actions">
                <InviteLink />
                <button className="soft" onClick={() => modal({ kind: 'invite', join: true })}>
                  <Link2 />
                  Use invite
                </button>
              </div>
            </>
          )}
        </div>
      </section>
      <footer className="entry-foot">
        <button className="profile-chip" onClick={() => modal({ kind: 'settings' })}>
          <Avatar small name={d.name} />
          <span>{d.name}</span>
          <i
            className={'lamp ' + (d.paused ? 'paused' : d.online)}
            aria-label={d.paused ? 'Paused' : d.online}
          />
        </button>
        {d.online === 'live' ? (
          <span className="tiny">
            <LockKeyhole />
            End-to-end encrypted
          </span>
        ) : (
          <span className="tiny">
            {d.online === 'busy' ? 'Relay busy' : d.online === 'connecting' ? 'Connecting…' : 'Offline'}
          </span>
        )}
        <RunButton run={practice} className="quiet">
          <FlaskConical />
          Try practice
        </RunButton>
      </footer>
    </main>
  );
}
