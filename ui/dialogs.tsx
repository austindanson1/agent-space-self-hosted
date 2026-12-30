import { useEffect, useState } from 'react';
import { LoginControl } from './login.tsx';
import { PathChoice, ProjectFields, useFolder } from './project.tsx';
import {
  ArrowUpRight,
  ChevronRight,
  GitBranch,
  FileText,
  FolderPlus,
  Pause,
  PenLine,
  Play,
  ShieldOff,
  Trash2,
  UserRoundPlus,
  FlaskConical,
} from 'lucide-react';
import {
  Avatar,
  Budget,
  Disclosure,
  Form,
  IconBtn,
  RunButton,
  Sheet,
  first,
  labels,
  people,
  person,
  scopes,
  shortKey,
  stamp,
  useApp,
  type Dialog,
} from './common.tsx';
import { Compose, GrantSheet } from './compose.tsx';
import { Invite } from './pairing.tsx';
import { Connection } from './connection.tsx';
import { FullAccess, TrustControl } from './trust.tsx';

function Directory() {
  const { d, modal } = useApp();
  const all = Object.values(d.contacts)
    .filter((c) => !c.blocked)
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Sheet title="Friends">
      <div className="items">
        {all.map((c) => (
          <button className="item" key={c.key} onClick={() => modal({ kind: 'friend', key: c.key })}>
            <Avatar name={c.name} />
            <span className="grow">
              <strong>{c.name}</strong>
              <small>{shortKey(c.key)}</small>
            </span>
            <ChevronRight />
          </button>
        ))}
      </div>
      {!all.length && <p className="hint">Confirm a device before sending it work.</p>}
      {!d.demo && (
        <button className="primary full" onClick={() => modal({ kind: 'invite' })}>
          <UserRoundPlus />
          Add friend
        </button>
      )}
    </Sheet>
  );
}
function Friend({ id }: { id: string }) {
  const { d, act, modal, notify, go } = useApp();
  const contact = d.contacts[id];
  const [limit, set] = useState(contact?.limit || 10);
  const used = d.usage[id] || 0;
  const full = Object.values(d.trust).find((r) => r.by === id);
  if (!contact || contact.blocked)
    return (
      <Sheet title="Friend removed">
        <p>Existing conversations are closed.</p>
      </Sheet>
    );
  const now = new Date();
  now.setUTCHours(0, 0, 0, 0);
  now.setUTCDate(now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
  const runs = d.runs.filter(
    (r) => r.outcome !== 'not_started' && r.friend === id && r.start >= now.getTime(),
  );
  const seconds = Math.round(runs.reduce((n, r) => n + ((r.end || Date.now()) - r.start), 0) / 1000);
  const tokens = runs.reduce((count, r) => count + (r.tokens ?? 0), 0);
  const grants = Object.values(d.grants).filter((g) => g.by === id && !g.revoked && g.scope !== 'once');
  return (
    <Sheet title="Friend access">
      <div className="identity">
        <Avatar name={contact.name} big />
        <span>
          <h3>{contact.name}</h3>
          <small>Confirmed device · {shortKey(id)}</small>
        </span>
        <IconBtn label="New message" onClick={() => modal({ kind: 'compose', to: [id] })}>
          <PenLine />
        </IconBtn>
      </div>
      <TrustControl id={id} />
      <div className="rule">
        <Form
          onSubmit={async () => {
            await act({ op: 'friend', key: id, limit });
            notify('Allowance saved');
            modal();
          }}
        >
          <div className="inline between">
            <strong>This week</strong>
            <span className="hint">
              {full?.unlimited
                ? used + (used === 1 ? ' run' : ' runs')
                : (d.capped[id] ?? 0) + ' of ' + contact.limit + ' runs'}
            </span>
          </div>
          {!full?.unlimited && (
            <progress
              aria-label="Runs used this week"
              value={Math.min(d.capped[id] ?? 0, contact.limit)}
              max={contact.limit}
            />
          )}
          {used > 0 && (
            <p className="hint">
              {full?.unlimited && !!d.capped[id]
                ? d.capped[id] + ' of ' + contact.limit + ' limited runs · '
                : used !== d.capped[id] && !full?.unlimited
                  ? used + ' total · '
                  : ''}
              {Math.floor(seconds / 60)}m {seconds % 60}s ·{' '}
              {tokens ? tokens.toLocaleString() + ' tokens reported' : 'Token count unavailable'}
            </p>
          )}
          {!full?.unlimited && (
            <label className="limit-row">
              Weekly limit
              <input
                type="number"
                min={1}
                max={500}
                required
                value={limit || ''}
                onChange={(e) => set(Number(e.target.value))}
              />
            </label>
          )}
          {!full?.unlimited && limit !== contact.limit && (
            <button className="primary">Save allowance</button>
          )}
        </Form>
      </div>
      {(!full || grants.length > 0) && (
        <section className="rule">
          <h3>{full ? 'Other permissions' : 'Permissions'}</h3>
          {!grants.length ? (
            <p className="hint">You decide when a request arrives.</p>
          ) : (
            grants.map((g) => (
              <div className="grant" key={g.id}>
                <div className="inline between">
                  <strong>
                    {labels[g.access]}
                    {g.project ? ' · ' + g.project : ''}
                  </strong>
                  <RunButton
                    className="link red"
                    run={async () => {
                      await act({ op: 'revoke', grant: g.id });
                      notify('Access revoked');
                    }}
                  >
                    Revoke
                  </RunButton>
                </div>
                <p>
                  {scopes[g.scope]} · {g.autoShare ? 'Automatic when eligible' : 'Review replies'}
                  <br />
                  {g.files?.length ? (
                    <>
                      {g.files.join(' → ')}
                      <br />
                    </>
                  ) : null}
                  With {people(d, d.lanes[g.lane]).join(', ')} · {g.limits.lane} runs per conversation
                </p>
                <button className="link" onClick={() => go(g.lane)}>
                  View conversation
                  <ChevronRight />
                </button>
              </div>
            ))
          )}
        </section>
      )}
      <button
        className="link red"
        onClick={() =>
          modal({
            kind: 'confirm',
            title: 'Remove ' + first(contact.name) + '?',
            body: 'Their device is blocked and its permissions revoked. Everyone is asked to close shared conversations. Saved edits remain.',
            label: 'Remove friend',
            run: () => act({ op: 'remove', key: id }),
          })
        }
      >
        <ShieldOff />
        Remove friend
      </button>
    </Sheet>
  );
}
function Project({ name }: { name?: string }) {
  const { d, act, modal, notify } = useApp();
  const [git, select] = useState(true);
  const state = useFolder(name);
  const { folder, title } = state;
  const [source, read] = useState(''),
    [target, edit] = useState('');
  return (
    <Sheet title="Connect a project">
      <Form
        onSubmit={async () => {
          await act({
            op: 'project',
            name: title.trim(),
            ...(git
              ? { repo: folder.trim() }
              : { source: source.trim() || undefined, target: target.trim() || undefined }),
          });
          notify(title.trim() + ' connected');
          modal();
        }}
      >
        <div className="segmented">
          <button type="button" onClick={() => select(true)} aria-pressed={git}>
            <GitBranch />
            Git project
          </button>
          <button type="button" onClick={() => select(false)} aria-pressed={!git}>
            <FileText />
            Individual files
          </button>
        </div>
        <ProjectFields git={git} state={state} />
        {!git && (
          <>
            <PathChoice label="Read source" path={source} set={read} />
            <PathChoice label="Editable file" path={target} set={edit} />
            <p className="hint">
              UTF-8 text up to 64 KiB per file. Share only files safe for the recipient.
            </p>
          </>
        )}
        <button
          className="primary"
          disabled={!title.trim() || (git ? !folder.trim() : !source.trim() && !target.trim()) || d.demo}
        >
          Connect project
        </button>
        <p className="hint">These limits apply to Custom access. Full access uses your regular Codex.</p>
      </Form>
    </Sheet>
  );
}
function Projects() {
  const { d, act, modal } = useApp();
  const list = Object.values(d.projects);
  const [verified, verify] = useState<Record<string, string>>({});
  return (
    <Sheet title="Projects" subtitle="Optional for Custom access. Full access uses your regular Codex.">
      <div className="stack">
        {list.map((p) => (
          <div className="project-block" key={p.id}>
            <div className="inline between">
              <strong>{p.name}</strong>
              {!d.demo && (
                <IconBtn
                  label={'Disconnect ' + p.name}
                  onClick={() =>
                    modal({
                      kind: 'confirm',
                      title: 'Disconnect ' + p.name + '?',
                      body: 'Revoke its permissions and stop pending work. Your files stay in place.',
                      label: 'Disconnect',
                      run: () => act({ op: 'removeProject', id: p.id }),
                    })
                  }
                >
                  <Trash2 />
                </IconBtn>
              )}
            </div>
            {p.repo && (
              <>
                <div className="inline between git-status">
                  <small>
                    Git · {p.repo.base}
                    {d.linkedMacs.includes(p.version) && ' · Project Mac ready'}
                  </small>
                  <RunButton
                    className="link"
                    run={async () => {
                      const { base } = await act({ op: 'checkProject', id: p.id, version: p.version });
                      verify((v) => ({ ...v, [p.version]: base }));
                    }}
                  >
                    {verified[p.version] === p.repo.base ? 'Git verified' : 'Check Git'}
                  </RunButton>
                </div>
                <small>{d.demo ? 'Temporary practice folder' : p.repo.root}</small>
              </>
            )}
            {p.source && <small>Read · {d.demo ? p.source.label : p.source.path}</small>}
            {p.target && <small>Edit · {d.demo ? p.target.label : p.target.path}</small>}
          </div>
        ))}
        {!list.length && <p className="hint">Questions and brainstorming work without files.</p>}
        {!d.demo && (
          <button className="primary" onClick={() => modal({ kind: 'project' })}>
            <FolderPlus />
            Connect project
          </button>
        )}
      </div>
    </Sheet>
  );
}
function Activity() {
  const { d, go } = useApp();
  const [count, more] = useState(35);
  return (
    <Sheet title="Activity" subtitle="Decisions, usage and changes on this device." wide>
      <div className="log">
        {d.audit
          .slice(-count)
          .reverse()
          .map((a) => {
            const subject = d.changes[a.subject]?.task || a.subject;
            const lane = Object.values(d.lanes).find(
              (l) => l.spec.id === subject || l.tasks[subject] || l.spec.id === d.grants[subject]?.lane,
            );
            const task = lane?.tasks[subject];
            const grant = d.grants[subject] || d.grants[task?.grant ?? ''];
            const runs = d.runs.filter((r) => r.task === subject && r.start <= a.at);
            const run = runs.at(-1);
            const p = d.projects[subject];
            const rule = d.trust[a.subject];
            const label =
              d.contacts[a.subject]?.name ??
              lane?.spec.title ??
              p?.name ??
              (rule ? person(d, rule.by) : undefined);
            const meta = a.note && !/^[a-f0-9-]{36}$/i.test(a.note) ? a.note : '';
            const usage =
              a.action === 'Run finished' && run
                ? [
                    Math.max(1, Math.ceil(((run.end ?? a.at) - run.start) / 1000)) + 's',
                    run.tokens && run.tokens.toLocaleString() + ' tokens',
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : '';
            return (
              <details key={a.n}>
                <summary>
                  <span className="event-dot" />
                  <span className="grow">
                    <strong>{a.action}</strong>
                    <small>{[person(d, a.who, lane), label, usage].filter(Boolean).join(' · ')}</small>
                  </span>
                  <time>{stamp(a.at)}</time>
                </summary>
                <div className="record">
                  <span>{new Date(a.at).toLocaleString()}</span>
                  {meta && <span>{meta}</span>}
                  {grant && (
                    <span>
                      {grant.direct ? 'My Codex' : labels[grant.access]} ·{' '}
                      {grant.trust ? (grant.direct ? 'Full access' : 'Custom access') : scopes[grant.scope]}{' '}
                      · {grant.autoShare ? 'Automatic when eligible' : 'Review reply'}
                    </span>
                  )}
                  {run?.unlimited && <span>Unlimited runs</span>}
                  {run?.continuations?.length ? (
                    <span>{1 + run.continuations.length} model runs</span>
                  ) : null}
                  {grant?.files?.length ? <span>{grant.files.join(' → ')}</span> : null}
                  {task && <span>Requested by {person(d, task.from, lane)}</span>}
                  {lane && (
                    <button className="link" onClick={() => go(lane.spec.id)}>
                      Open conversation
                      <ChevronRight />
                    </button>
                  )}
                  <small>
                    Event {a.n} · {a.hash.slice(0, 14)}
                  </small>
                </div>
              </details>
            );
          })}
      </div>
      {count < d.audit.length && (
        <button className="link" onClick={() => more(count + 35)}>
          Show older activity
        </button>
      )}
    </Sheet>
  );
}
function Settings() {
  const { d, act, practice, modal, notify, connection } = useApp();
  const problem = connection.receiverIssue && !connection.busy;
  const [showConnection] = useState(!!problem);
  const [name, set] = useState(d.name),
    [limits, update] = useState(d.limits),
    [relay, url] = useState(d.relay),
    [badges, setBadges] = useState(d.badges !== false),
    [approvalAlerts, setApprovalAlerts] = useState(d.approvalAlerts ?? d.badges ?? true);
  const [systemMuted, setSystemMuted] = useState(false);
  useEffect(() => {
    if (!d.native || d.demo) return;
    function status(e: Event) {
      const { op, blocked } = (e as CustomEvent).detail;
      if (op === 'notificationSettings') setSystemMuted(blocked === 'true');
    }
    function check() {
      (window as any).webkit?.messageHandlers?.friends?.postMessage({ op: 'notificationSettings' });
    }
    window.addEventListener('friends', status);
    window.addEventListener('focus', check);
    check();
    return () => {
      window.removeEventListener('friends', status);
      window.removeEventListener('focus', check);
    };
  }, [d.native, d.demo]);
  return (
    <Sheet title="Settings">
      <div className="rule inline between">
        <span>
          <strong>
            {d.paused
              ? 'Agent paused'
              : d.online !== 'live'
                ? 'Waiting for connection'
                : (connection.receiverIssue ?? 'Agent available')}
          </strong>
          <small>New friends always need approval.</small>
        </span>
        <RunButton className="soft" run={() => act({ op: 'pause', paused: !d.paused })}>
          {d.paused ? (
            <>
              <Play />
              Resume
            </>
          ) : (
            <>
              <Pause />
              Pause
            </>
          )}
        </RunButton>
      </div>
      <LoginControl />
      <Form
        onSubmit={async () => {
          await act({
            op: 'setup',
            name,
            limits,
            relay,
            badges,
            ...(d.native && !d.demo ? { approvalAlerts } : {}),
          });
          modal();
          notify('Settings saved');
        }}
      >
        <label>
          Display name
          <input maxLength={48} required value={name} onChange={(e) => set(e.target.value)} />
        </label>
        {d.native && !d.demo && (
          <label className="check preference">
            <input
              type="checkbox"
              checked={approvalAlerts}
              onChange={(e) => setApprovalAlerts(e.target.checked)}
            />
            Notify me when a request needs approval
          </label>
        )}
        {systemMuted && approvalAlerts && (
          <p className="hint">
            Mac alerts are off.{' '}
            <button
              type="button"
              className="link attention"
              onClick={() =>
                (window as any).webkit?.messageHandlers?.friends?.postMessage({
                  op: 'openNotificationSettings',
                })
              }
            >
              Open Notification Settings <ArrowUpRight aria-hidden="true" />
            </button>
          </p>
        )}
        {!d.demo && (
          <label className="check preference">
            <input type="checkbox" checked={badges} onChange={(e) => setBadges(e.target.checked)} />
            Show a badge when I need to act
          </label>
        )}
        <Disclosure label="Default limits">
          <Budget value={limits} set={update} />
          <p className="hint">
            Defaults apply to new friends. Weekly counts reset Monday at 00:00 UTC. Unlimited runs can use
            your remaining Codex allowance.
          </p>
        </Disclosure>
        {!d.demo && (
          <Disclosure label="Codex connection" open={showConnection || !!problem}>
            <Connection />
          </Disclosure>
        )}
        <Disclosure label="Delivery & privacy">
          <div className="stack">
            <label>
              Relay URL
              <input required value={relay} disabled={d.demo} onChange={(e) => url(e.target.value)} />
            </label>
            <p className="hint">
              {d.waiting ? d.waiting + ' pending deliveries. ' : ''}Use a different profile to join another
              relay. Messages are encrypted for the people in each conversation. The relay sees routing,
              timing and size.
            </p>
            <p className="hint">
              Keep passwords, access links, bank details and private records out of conversations. Arrange
              access separately through your password manager.
            </p>
          </div>
        </Disclosure>
        <div className="actions">
          {!d.standalone && (
            <RunButton className="link left" run={practice}>
              <FlaskConical />
              {d.demo ? 'Exit practice' : 'Try practice'}
            </RunButton>
          )}
          <button className="primary">Save changes</button>
        </div>
      </Form>
    </Sheet>
  );
}
export function Dialogs({ dialog: q }: { dialog: Dialog }) {
  const { modal, connection } = useApp();
  switch (q.kind) {
    case 'compose':
      return <Compose {...q} />;
    case 'grant':
      return <GrantSheet {...q} />;
    case 'invite':
      return <Invite {...q} />;
    case 'people':
      return <Directory />;
    case 'full':
      return <FullAccess q={q} />;
    case 'friend':
      return <Friend id={q.key} />;
    case 'project':
      return <Project name={q.name} />;
    case 'projects':
      return <Projects />;
    case 'activity':
      return <Activity />;
    case 'settings':
      return <Settings />;
    case 'connection':
      return (
        <Sheet title={connection.label}>
          <Connection />
        </Sheet>
      );
    case 'confirm':
      return (
        <Sheet title={q.title} subtitle={q.body}>
          <Form
            onSubmit={async () => {
              await q.run();
              modal();
            }}
          >
            <div className="actions">
              <button className="quiet" type="button" onClick={() => modal()}>
                Cancel
              </button>
              <button className="primary danger">{q.label}</button>
            </div>
          </Form>
        </Sheet>
      );
  }
}
