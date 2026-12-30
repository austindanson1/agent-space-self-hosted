import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, Copy, Link2, LockKeyhole, ShieldCheck } from 'lucide-react';
import { Avatar, Form, RunButton, Sheet, first, time, useApp, type Dialog } from './common.tsx';

export function InviteLink({ details = false }: { details?: boolean }) {
  const { d, act, modal } = useApp();
  const [copied, set] = useState(''),
    [failed, fallback] = useState('');
  const request = useRef('');
  const active = d.invitations.filter((i) => i.expires > Date.now());
  async function copy(asLink: boolean, existing?: string) {
    let value: string;
    if (existing) {
      value = (await act({ op: 'copyActivePrompt', id: existing })).prompt;
    } else if (asLink) {
      value = (await act({ op: 'invite' })).link;
    } else {
      if (!request.current) request.current = crypto.randomUUID();
      value = (await act({ op: 'makePrompt', submission: request.current })).prompt;
      request.current = '';
    }
    fallback('');
    try {
      if (d.native) (window as any).webkit.messageHandlers.friends.postMessage({ op: 'copy', value });
      else await navigator.clipboard.writeText(value);
      set(existing || (asLink ? 'link' : 'prompt'));
      setTimeout(() => set(''), 2600);
    } catch {
      fallback(value);
    }
  }
  const enabled = d.online === 'live';
  return (
    <div className="invite-link">
      <RunButton className="primary" disabled={!enabled || copied === 'prompt'} run={() => copy(false)}>
        {copied === 'prompt' ? <Check /> : <Copy />}
        {copied === 'prompt' ? 'Prompt copied' : 'Copy invite prompt'}
      </RunButton>
      {failed && (
        <label>
          Copy privately
          <input
            autoFocus
            readOnly
            value={failed}
            onFocus={(e) => e.currentTarget.select()}
            onClick={(e) => e.currentTarget.select()}
          />
        </label>
      )}
      {details ? (
        <>
          <RunButton
            className="link alt-invite"
            disabled={!enabled || copied === 'link'}
            run={() => copy(true)}
          >
            {copied === 'link' ? 'Link copied' : 'Copy a 15-minute link instead'}
          </RunButton>
          {active.length > 0 && (
            <div className="open-invites">
              {active.map((i) => (
                <div className="expiry" key={i.id}>
                  <span>
                    {i.prompt ? 'Prompt' : 'Link'} ·{' '}
                    {new Date(i.expires).toDateString() === new Date().toDateString()
                      ? 'today'
                      : 'tomorrow'}{' '}
                    {time(i.expires)}
                  </span>
                  {i.prompt && (
                    <RunButton
                      className="link"
                      disabled={!enabled || copied === i.id}
                      run={() => copy(false, i.id)}
                    >
                      {copied === i.id ? 'Copied' : 'Copy again'}
                    </RunButton>
                  )}
                  <RunButton className="link" run={() => act({ op: 'withdraw', id: i.id })}>
                    Revoke
                  </RunButton>
                </div>
              ))}
            </div>
          )}
        </>
      ) : active.length > 0 ? (
        <div className="expiry">
          <button className="link" onClick={() => modal({ kind: 'invite' })}>
            {active.length === 1 ? 'Manage invite' : `Manage ${active.length} invites`}
          </button>
        </div>
      ) : (
        <small>{enabled ? 'One use · 24 hours' : 'Waiting for a connection…'}</small>
      )}
    </div>
  );
}

function PairCard({ p }: { p: ReturnType<typeof useApp>['d']['pending'][number] }) {
  const { act, modal, notify } = useApp();
  async function accept(yes: boolean) {
    await act({ op: 'pair', id: p.id, accept: yes });
    modal();
    notify(yes ? first(p.other.name) + ' added' : 'Invitation declined');
  }
  return (
    <div className="pair-card">
      <div className="inline">
        <Avatar name={p.other.name} />
        <strong>{p.other.name}</strong>
      </div>
      <p>Compare codes with {first(p.other.name)} on a trusted channel.</p>
      <div className="fingerprint">{p.code}</div>
      <div className="actions">
        {p.side === 'incoming' ? (
          <>
            <RunButton className="quiet" run={() => accept(false)}>
              Decline
            </RunButton>
            <RunButton className="primary" run={() => accept(true)}>
              <ShieldCheck />
              Codes match
            </RunButton>
          </>
        ) : (
          <>
            <span className="tiny">Waiting for {first(p.other.name)} to confirm</span>
            <RunButton
              className="link"
              run={async () => {
                await act({ op: 'withdraw', id: p.id });
                modal();
              }}
            >
              Cancel
            </RunButton>
          </>
        )}
      </div>
    </div>
  );
}

export function Invite({ link, join }: Extract<Dialog, { kind: 'invite' }>) {
  const { d, act, modal, notify } = useApp();
  const [text, write] = useState(link ?? sessionStorage.getItem('pendingInvite') ?? '');
  const [tab, set] = useState(text || join ? 'join' : d.pending.length ? 'pending' : 'create');
  const previous = useRef(d.pending);
  const [notice, announce] = useState('');
  useEffect(() => {
    for (const p of previous.current) {
      if (d.pending.some((row) => row.id === p.id)) continue;
      const friend = d.contacts[p.other.key];
      if (p.side === 'incoming') {
        if (!friend && d.pending.length === 0) {
          announce(
            Date.now() >= p.expires ? 'This invite expired.' : first(p.other.name) + ' cancelled pairing.',
          );
          set('create');
        }
        continue;
      }
      if (friend && !friend.blocked) {
        notify(first(friend.name) + ' added');
        modal();
        return;
      }
      announce(
        Date.now() >= p.expires ? 'This link expired. Ask for a new one.' : 'The invitation was declined.',
      );
      set('join');
    }
    previous.current = d.pending;
  }, [d, modal, notify]);
  if (d.demo)
    return (
      <Sheet title="Practice friends" subtitle="Leave practice to connect a real device.">
        <button className="primary" onClick={() => modal({ kind: 'people' })}>
          View friends
        </button>
      </Sheet>
    );
  const pending = d.pending.length > 0;
  return (
    <Sheet
      title={pending ? 'Confirm a friend' : 'Add a friend'}
      close={() => {
        sessionStorage.removeItem('pendingInvite');
        modal();
      }}
    >
      <div className="stack">
        {d.pending.map((p) => (
          <PairCard p={p} key={p.id} />
        ))}
        {pending && tab === 'pending' ? (
          <button className="link" onClick={() => set('create')}>
            Invite someone else
          </button>
        ) : (
          <>
            <div className="segmented">
              <button aria-pressed={tab !== 'join'} onClick={() => set('create')}>
                Invite
              </button>
              <button aria-pressed={tab === 'join'} onClick={() => set('join')}>
                <Link2 />
                Use invite
              </button>
            </div>
            {notice && (
              <p className="hint" role="status">
                {notice}
              </p>
            )}
            {tab !== 'join' ? (
              <>
                <p className="invite-copy">
                  Send it privately. They paste it into Codex to install and connect.
                </p>
                <InviteLink details />
              </>
            ) : (
              <Form
                onSubmit={async () => {
                  const state = await act({ op: 'joinPrompt', invite: text.trim() });
                  if (state.status === 'already_connected') {
                    notify('Already connected');
                    modal();
                    return;
                  }
                  write('');
                  sessionStorage.removeItem('pendingInvite');
                  announce('');
                  set('pending');
                }}
              >
                <label>
                  Invite prompt or link
                  <textarea
                    autoFocus
                    maxLength={2200}
                    required
                    value={text}
                    onChange={(e) => write(e.target.value)}
                    rows={3}
                    placeholder="Paste your invitation"
                  />
                </label>
                <button className="primary" disabled={!text.trim()}>
                  Compare codes
                  <ArrowRight />
                </button>
              </Form>
            )}
          </>
        )}
        <div className="pair-footer">
          <LockKeyhole />
          <span>Pairing grants no file access or runs.</span>
        </div>
        <small className="relay-host">{new URL(d.relay).host}</small>
      </div>
    </Sheet>
  );
}
