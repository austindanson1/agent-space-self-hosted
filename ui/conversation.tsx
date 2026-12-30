import { sameProject } from '../src/project-name.ts';
import { recovery, requestReceipt } from '../src/receipt.ts';
import { inline, parts, speaker } from './reply-text.ts';
import { withoutStatusFooter } from '../src/reply-route.ts';
import { BranchCard, Commands, ReceivedPatch } from './project.tsx';
import { useDraft, useReply, useHasDraft } from './drafts.ts';
import { ContactCheck } from './privacy.tsx';
import { Orbit } from './orbit.tsx';
import { useState, useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Clock3,
  Ellipsis,
  FileText,
  FilePenLine,
  GitBranch,
  FileSpreadsheet,
  LockKeyhole,
  MessageCircle,
  ShieldCheck,
  Sparkles,
  Undo2,
  UserRoundPlus,
  UsersRound,
  PauseCircle,
  LoaderCircle,
  BookOpen,
  Info,
  Square,
  ShieldOff,
  FolderPlus,
  Reply,
} from 'lucide-react';
import { diffLines } from 'diff';
import type { Lane, Task, Change, Grant } from '../src/model.ts';
import { workspaceRequirement, type Access } from '../src/protocol.ts';
import {
  Avatar,
  IconBtn,
  Form,
  Menu,
  Disclosure,
  RunButton,
  Stack,
  Sheet,
  active,
  people,
  peers,
  person,
  first,
  time,
  shortKey,
  stateText,
  taskNeeds,
  useApp,
  type Data,
} from './common.tsx';

export function projectFor(d: Data, t: Task) {
  return Object.values(d.projects).find((p) => sameProject(p.name, t.request.project));
}
export function initialShare(d: Data, t: Task, l: Lane) {
  if (peers(d, l).some((m) => !d.contacts[m.key] || d.contacts[m.key].blocked)) return false;
  const p = projectFor(d, t);
  return (
    t.request.access === 'chat' ||
    (t.request.access === 'edit' && !p?.source && /\.(md|txt)$/i.test(p?.target?.label || ''))
  );
}
function who(d: Data, l: Lane) {
  return l.spec.members.length > 2 ? 'the group' : first(people(d, l)[0]);
}
export function Resources({ t }: { t: Task }) {
  const { d } = useApp();
  const p = projectFor(d, t);
  if (!p || t.request.access === 'chat') return null;
  if (p.repo)
    return (
      <div className="resources">
        <div>
          <span className="edit-icon">
            <GitBranch />
          </span>
          <span className="resource-label">{t.request.access === 'read' ? 'Read' : 'Build'}</span>
          <span title={p.repo.root}>
            {p.repo.base}
            {t.request.access === 'edit' ? ' → local branch' : ''}
          </span>
        </div>
      </div>
    );
  const items = [
    p.source && {
      label: 'Read',
      icon: /\.(csv|tsv)$/i.test(p.source.label) ? FileSpreadsheet : BookOpen,
      file: p.source,
    },
    t.request.access === 'edit' && p.target && { label: 'Edit', icon: FilePenLine, file: p.target },
  ].filter((x) => !!x);
  return (
    <div className="resources">
      {items.map(
        (x) =>
          x && (
            <div key={x.label}>
              <span className={x.label === 'Read' ? 'read-icon' : 'edit-icon'}>
                <x.icon />
              </span>
              <span className="resource-label">{x.label}</span>
              <span title={x.file.path}>{x.file.label}</span>
            </div>
          ),
      )}
    </div>
  );
}
export function Diff({ change: c }: { change: Change }) {
  const [full, show] = useState(false);
  const parts = diffLines(c.before, c.after, { maxEditLength: 1200 }) ?? [
    { removed: true, added: false, value: c.before },
    { added: true, removed: false, value: c.after },
  ];
  return (
    <div className="diff">
      <div className="diff-label">
        <FileText />
        {c.resource.label}
        <button type="button" className="link" onClick={() => show(!full)}>
          {full ? 'Changes only' : 'See context'}
        </button>
      </div>
      <div className="code">
        {parts.map((p, i) => {
          if (!p.added && !p.removed && !full) return null;
          const lines = p.value.replace(/\n$/, '').split('\n');
          const display = lines;
          return display.map((line, j) => (
            <div className={p.added ? 'add' : p.removed ? 'del' : 'context'} key={i + '-' + j}>
              <span aria-hidden>{p.added ? '+' : p.removed ? '−' : ' '}</span>
              <span>{line || ' '}</span>
            </div>
          ));
        })}
      </div>
    </div>
  );
}
function PersonalReply({ lane: l, t, close }: { lane: Lane; t: Task; close: () => void }) {
  const { act, d } = useApp();
  const { body, set, clear } = useReply(d, l.spec.id, t.id, 'manual');
  return (
    <Form
      onSubmit={async () => {
        await act({ op: 'reply', task: t.id, lane: l.spec.id, body });
        clear();
      }}
    >
      <label>
        To {people(d, l).join(', ')}
        <textarea
          autoFocus
          required
          value={body}
          onChange={(e) => set(e.target.value)}
          maxLength={8000}
          placeholder="Your answer"
        />
      </label>
      <ContactCheck text={body} />
      <div className="actions">
        <button
          type="button"
          className="quiet"
          onClick={() => {
            clear();
            close();
          }}
        >
          Cancel
        </button>
        <button className="primary" disabled={!body.trim()}>
          Send reply
        </button>
      </div>
    </Form>
  );
}
function Roles({ l, t }: { l: Lane; t: Task }) {
  const { d } = useApp();
  if (!t.request.steps) return null;
  return (
    <ol className={'role-lines ' + t.request.order}>
      {t.request.steps.map((focus, i) => {
        const key = t.request.targets[i];
        return (
          <li key={key} className={key === d.me ? 'mine' : ''}>
            <strong>{person(d, key, l)}</strong>
            <span>{focus}</span>
          </li>
        );
      })}
    </ol>
  );
}
function Decision({ l, t }: { l: Lane; t: Task }) {
  const { d, act, modal, connection: c } = useApp();
  const manualDraft = useReply(d, l.spec.id, t.id, 'manual');
  const [scoped, setScoped] = useState(false);
  const [remembered, setRemembered] = useState<string>();
  const [more, expand] = useState(false),
    [manual, write] = useState(manualDraft.dirty);
  const project = projectFor(d, t);
  const { project: name, access } = t.request;
  const missing =
    !project?.repo && ((access === 'read' && !project?.source) || (access === 'edit' && !project?.target));
  const whoCan = people(d, l).join(', ');
  const task = { task: t.id, lane: l.spec.id };
  function detail(scope: Grant['scope']) {
    modal({ kind: 'grant', lane: l, task: t, scope });
  }
  const auto = initialShare(d, t, l);
  const limits = { ...d.limits, weekly: d.contacts[t.from]?.limit ?? d.limits.weekly };
  const privateChat = l.spec.members.length === 2;
  const build = t.buildApproval;
  const account = t.accountApproval;
  const pending = build || account;
  const sampleEdit = d.demo && !pending && access === 'edit' && !missing;
  const trust = t.grant && d.grants[t.grant]?.trust;
  const review = account ? c.status?.review : t.grant;
  const remember = !!review && remembered === review;
  const canSave =
    pending &&
    trust &&
    d.trust[trust]?.direct &&
    (account || (!d.trust[trust].workFolder && d.grants[t.grant!]?.accountChoice !== 'once'));
  const save = canSave && remember;
  const body =
    pending && t.request.body.endsWith(workspaceRequirement)
      ? t.request.body.slice(0, -workspaceRequirement.length).trim() || t.request.body
      : t.request.body;
  if ((d.canUseCodex && !scoped) || pending)
    return (
      <div
        className="request-card"
        data-account-review={account || undefined}
        tabIndex={account ? -1 : undefined}
      >
        <div className="request-sky">
          <Orbit kind="request" />
        </div>
        <div className="kicker">
          <span>
            <Sparkles />
            {account ? 'Use this Codex account?' : build ? 'Allow a build?' : 'For your agent'}
          </span>
          {name && (
            <span className="project-name">
              <span className="project-mark" />
              {name}
            </span>
          )}
        </div>
        <RequestText body={body} />
        <Roles l={l} t={t} />
        {manual ? (
          <PersonalReply lane={l} t={t} close={() => write(false)} />
        ) : (
          <>
            <div className="consequence">
              <ShieldCheck />
              {d.demo
                ? sampleEdit
                  ? 'Sample files only. Review the changes before sharing.'
                  : 'Practice only. No Codex usage.'
                : account
                  ? c.busy
                    ? 'Checking your sign-in. '
                    : !review
                      ? 'Check your Codex sign-in. '
                      : 'Use ' +
                        (c.status?.hint ?? 'the current sign-in') +
                        ' and its tools, or switch back. '
                  : build
                    ? 'Codex opened read-only. Allow writes and tests in a work folder. '
                    : 'Uses your Codex, including its files and tools. '}
              {!d.demo && (privateChat ? 'Replies to ' + whoCan + '.' : 'You review the group reply.')}
            </div>
            {canSave && !d.paused && (
              <label className="check remember-build">
                <input
                  type="checkbox"
                  checked={remember}
                  disabled={!review || !!(account && c.busy)}
                  onChange={(e) => setRemembered(e.target.checked ? review : undefined)}
                />
                <span>
                  {account
                    ? 'Remember this account for ' + whoCan + '. Same limits.'
                    : 'Remember for ' + whoCan + '’s private requests'}
                </span>
              </label>
            )}
            <div className="decision-row">
              {d.paused ? (
                <button className="primary" onClick={() => modal({ kind: 'settings' })}>
                  <PauseCircle />
                  Agent paused
                </button>
              ) : account && !review && !c.busy ? (
                <button className="primary" onClick={() => void c.check()}>
                  Check sign-in
                </button>
              ) : (
                <RunButton
                  className="primary"
                  disabled={!d.canUseCodex || !!(account && (c.busy || !review))}
                  run={() =>
                    sampleEdit
                      ? act({ op: 'approve', ...task, grant: { scope: 'once', autoShare: false, limits } })
                      : act({
                          op: 'allowAgent',
                          ...task,
                          ...(account
                            ? {
                                accountFor: t.grant,
                                seq: t.progress[d.me].seq,
                                scope: save ? 'remember' : 'once',
                              }
                            : build
                              ? { buildFor: t.grant, scope: save ? 'remember' : 'once' }
                              : { limits }),
                        })
                  }
                >
                  {save ? (account ? 'Allow this account' : 'Always allow builds') : 'Allow once'}
                </RunButton>
              )}
              {pending && (
                <button className="soft" onClick={() => write(true)}>
                  Reply yourself
                </button>
              )}
              {privateChat && !d.paused && !pending && (
                <button className="soft" onClick={() => modal({ kind: 'full', key: t.from, cause: task })}>
                  <ShieldCheck />
                  Full access
                </button>
              )}
              <RunButton className="quiet decline" run={() => act({ op: 'decline', ...task })}>
                Decline
              </RunButton>
              {!pending && (
                <div className="menu-wrap">
                  <IconBtn label="More approval options" aria-expanded={more} onClick={() => expand(!more)}>
                    <Ellipsis />
                  </IconBtn>
                  {more && (
                    <Menu close={() => expand(false)} up>
                      <button
                        onClick={() => {
                          expand(false);
                          write(true);
                        }}
                      >
                        <Reply />
                        Reply yourself
                      </button>
                      <button
                        onClick={() => {
                          expand(false);
                          setScoped(true);
                        }}
                      >
                        <LockKeyhole />
                        Custom access
                      </button>
                    </Menu>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    );
  return (
    <div className="request-card">
      <div className="request-sky">
        <Orbit kind="request" />
      </div>
      <div className="kicker">
        <span>
          <Sparkles />
          {access === 'edit'
            ? project?.repo
              ? 'Build request'
              : 'Edit request'
            : access === 'read'
              ? 'Project question'
              : 'Question for your agent'}
        </span>
        {name && (
          <span className="project-name">
            <span className="project-mark" />
            {name}
          </span>
        )}
      </div>
      <RequestText body={t.request.body} />
      <Roles l={l} t={t} />
      {d.canUseCodex && (
        <button className="link" onClick={() => setScoped(false)}>
          Use my Codex
        </button>
      )}
      {missing ? (
        <p className="hint">
          {project
            ? 'This project is missing the required file. Review it in Projects.'
            : 'Connect a Git project or individual files for ' + name + '.'}
        </p>
      ) : (
        <Resources t={t} />
      )}
      {manual ? (
        <PersonalReply lane={l} t={t} close={() => write(false)} />
      ) : (
        <>
          {!missing && (
            <div className="consequence">
              {auto ? <ArrowUp /> : <ShieldCheck />}
              {auto
                ? access === 'edit'
                  ? 'Saves and replies to ' + whoCan + '.'
                  : 'Can reply directly to ' + whoCan + '.'
                : 'You review the ' +
                  (access === 'edit' ? 'edit and reply' : 'reply') +
                  (l.spec.members.length > 2 ? ' before sharing with ' + whoCan : ' first') +
                  '.'}
            </div>
          )}
          <div className="decision-row">
            <div className="split">
              {d.paused ? (
                <button className="primary" onClick={() => modal({ kind: 'settings' })}>
                  <PauseCircle />
                  Agent paused
                </button>
              ) : missing ? (
                <button
                  className="primary"
                  onClick={() => modal(project ? { kind: 'projects' } : { kind: 'project', name })}
                >
                  <FolderPlus />
                  {project ? 'Review project' : 'Connect project'}
                </button>
              ) : (
                <>
                  <RunButton
                    className="primary"
                    run={() =>
                      act({ op: 'approve', ...task, grant: { scope: 'once', autoShare: auto, limits } })
                    }
                  >
                    Allow once
                  </RunButton>
                  <IconBtn
                    className="primary split-more"
                    aria-expanded={more}
                    label="More approval options"
                    onClick={() => expand(!more)}
                  >
                    <ChevronDown />
                  </IconBtn>
                  {more && (
                    <Menu close={() => expand(false)} up>
                      {l.spec.members.length === 2 && (
                        <button
                          onClick={() => {
                            expand(false);
                            modal({ kind: 'full', key: t.from, cause: task });
                          }}
                        >
                          <Sparkles /> Full access for {first(person(d, t.from, l))}…
                        </button>
                      )}
                      <button onClick={() => detail('lane')}>
                        <MessageCircle />
                        Allow in this conversation
                      </button>
                      {!name && access === 'chat' && l.spec.members.length === 2 && (
                        <button onClick={() => detail('friend')}>
                          <ShieldCheck />
                          Always allow private questions
                        </button>
                      )}
                      {name && (
                        <button onClick={() => detail('project')}>
                          <ShieldCheck />
                          Always allow for {name}
                        </button>
                      )}
                      <button onClick={() => write(true)}>
                        <Reply />
                        Reply yourself
                      </button>
                    </Menu>
                  )}
                </>
              )}
            </div>
            <RunButton className="quiet decline" run={() => act({ op: 'decline', ...task })}>
              Decline
            </RunButton>
            {missing ? (
              <button type="button" className="link detail-link" onClick={() => write(true)}>
                Reply yourself
              </button>
            ) : (
              <button className="link detail-link" onClick={() => detail('once')}>
                Details
                <ChevronRight />
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
function Review({ l, t, c }: { l: Lane; t: Task; c?: Change }) {
  const { act, d, modal } = useApp();
  const { body, set, clear } = useReply(d, l.spec.id, t.id, 'review', t.draft ?? '');
  const edit = c?.phase === 'proposed' || t.build?.phase === 'proposed';
  const context = useReply(d, l.spec.id, t.id, 'private');
  const manualDraft = useReply(d, l.spec.id, t.id, 'manual');
  const [manual, write] = useState(manualDraft.dirty);
  if (manual)
    return (
      <div className="request-card">
        <PersonalReply lane={l} t={t} close={() => write(false)} />
      </div>
    );
  if (t.ownerStep) {
    const step = { lane: l.spec.id, task: t.id, seq: t.progress[d.me].seq };
    const canContinue = d.continuable.includes(step.lane + ':' + step.task);
    return (
      <div className="request-card review">
        <div className="kicker">
          <span>
            <LockKeyhole /> Private step
          </span>
        </div>
        <h2>{t.ownerStep === 'owner_reply' ? 'Your take' : 'Your agent needs you'}</h2>
        <p className="owner-step">{t.reason}</p>
        {canContinue && (
          <input
            className="private-context"
            aria-label="Private context for your agent"
            placeholder="Tell your agent what it needs (optional)"
            maxLength={600}
            value={context.body}
            onChange={(e) => context.set(e.target.value)}
          />
        )}
        {t.ownerStep === 'owner_action' && !canContinue && (
          <p className="hint">This run can’t resume. You can still reply.</p>
        )}
        <div className="actions start">
          {canContinue && (
            <RunButton
              className="primary"
              disabled={d.paused}
              run={async () => {
                await act({ op: 'continueLocal', ...step, hint: context.body.trim() || undefined });
                context.clear();
              }}
            >
              {context.body.trim() ? 'Answer privately' : 'Continue'}
            </RunButton>
          )}
          <button className={canContinue ? 'quiet' : 'primary'} onClick={() => write(true)}>
            Reply to {who(d, l)}
          </button>
          <RunButton
            className="quiet red"
            run={() => act({ op: 'decline', lane: step.lane, task: step.task })}
          >
            Decline
          </RunButton>
        </div>
      </div>
    );
  }
  return (
    <div className="request-card review">
      <div className="kicker">
        <span>
          <ShieldCheck />
          Private draft
        </span>
      </div>
      <h2>
        {t.build?.phase === 'proposed'
          ? 'Review branch'
          : edit
            ? 'Review edit'
            : t.question
              ? 'Review question'
              : 'Review reply'}
      </h2>
      {t.build && <BranchCard t={t} lane={l.spec.id} />}
      {c && <Diff change={c} />}
      {t.reason && <p className="hint">{t.reason}</p>}
      <Form
        onSubmit={async () => {
          await act({ op: 'release', lane: l.spec.id, task: t.id, body });
          clear();
        }}
      >
        <label>
          To {people(d, l).join(', ')}
          <textarea
            value={body}
            rows={Math.max(3, Math.min(7, Math.ceil(body.length / 55)))}
            onChange={(e) => set(e.target.value)}
            maxLength={8000}
            required
          />
        </label>
        <ContactCheck text={body} />
        <div className="actions start">
          <button className="primary" disabled={d.paused || !body.trim()}>
            {edit ? 'Save & send' : t.question ? 'Ask & wait' : 'Send reply'}
            <ArrowRight />
          </button>
          {(edit || t.question) && (
            <button type="button" className="quiet" onClick={() => write(true)}>
              {edit ? 'Reply without edit' : 'Reply yourself'}
            </button>
          )}
          <button
            type="button"
            className="quiet red"
            onClick={() =>
              modal({
                kind: 'confirm',
                title: 'Discard this draft?',
                body: 'The requester will see that you declined. No draft will be sent.',
                label: 'Discard',
                run: () => act({ op: 'decline', lane: l.spec.id, task: t.id }),
              })
            }
          >
            Discard
          </button>
        </div>
      </Form>
    </div>
  );
}
function ClarifyLocally({ l, t }: { l: Lane; t: Task }) {
  const { act, d } = useApp();
  const { body, set, clear } = useReply(d, l.spec.id, t.id, 'private');
  const seq = t.progress[d.me].seq;
  return (
    <Form
      onSubmit={async () => {
        await act({ op: 'continueLocal', lane: l.spec.id, task: t.id, seq, hint: body.trim() });
        clear();
      }}
    >
      <div className="local-answer">
        <label>
          <span>
            <LockKeyhole size={13} /> Private answer to your agent
          </span>
          <input
            required
            maxLength={600}
            placeholder="Give your agent the missing detail…"
            value={body}
            onChange={(event) => set(event.target.value)}
          />
        </label>
        <button className="primary" disabled={d.paused || !body.trim()}>
          Resume
        </button>
      </div>
    </Form>
  );
}
function Answer({ l, t, k }: { l: Lane; t: Task; k: string }) {
  const { act, d } = useApp();
  const { body, set, clear } = useReply(d, l.spec.id, t.id, 'answer', '', k);
  const p = t.progress[k];
  return (
    <Form
      onSubmit={async () => {
        await act({ op: 'answer', lane: l.spec.id, task: t.id, target: k, seq: p.seq, body });
        clear();
      }}
    >
      <label>
        Answer {first(person(d, k, l))}
        <textarea
          required
          maxLength={8000}
          value={body}
          placeholder="Clarify this request…"
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <ContactCheck text={body} />
      <div className="actions">
        <button className="primary">
          Send & resume
          <ArrowRight />
        </button>
      </div>
    </Form>
  );
}
function RequestText({ body }: { body: string }) {
  const longer = body.length > 180 || body.split('\n').length > 3;
  return <h2 className={longer ? 'long-request' : undefined}>{body}</h2>;
}

function elapsed(ms: number) {
  if (ms < 1000) return '<1s';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return seconds + 's';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + 'm ' + (seconds % 60) + 's';
  return Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm';
}

function RequestDetails({ l, t }: { l: Lane; t: Task }) {
  const { d } = useApp();
  const [open, setOpen] = useState(false);
  const id = 'details-' + t.id;
  return (
    <>
      <button
        type="button"
        className="trace-toggle"
        aria-label="Request details"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        Details <ChevronDown />
      </button>
      <div className="request-trace" id={id} hidden={!open}>
        {open &&
          t.request.targets.map((k) => {
            const p = t.progress[k];
            const r = requestReceipt(t.at, p);
            const problem = recovery(p);
            const runtime =
              k === d.me
                ? d.runs.findLast((run) => run.task === t.id && run.lane === l.spec.id)?.runtime
                : undefined;
            const steps: [string, number | undefined][] = [
              ['Reached relay', r.relayMs],
              ['Reached device', r.deviceMs],
              ['Approval requested', r.approvalRequestedMs],
              ['Queued', r.queuedMs],
              ['Preparing', r.preparingMs],
              ['Codex started', r.codexStartedMs],
            ];
            const label = stateText(d, l, t, k);
            if (!['waiting', 'queued', 'working', 'stopping'].includes(p.state))
              steps.push([label, r.lastStatusMs]);
            return (
              <div key={k} data-state={p.state}>
                <div className="trace-head">
                  <span>{person(d, k, l)}</span>
                  <span>Elapsed</span>
                </div>
                <ol>
                  {steps.map(
                    ([name, ms]) =>
                      ms !== undefined && (
                        <li key={name}>
                          <span>{name}</span>
                          <span>{elapsed(ms)}</span>
                        </li>
                      ),
                  )}
                </ol>
                {(!p.seq || (p.state === 'waiting' && !p.receipt) || p.state === 'stopping') && (
                  <small>{label}</small>
                )}
                {runtime && (
                  <small>
                    {
                      {
                        readOnly: 'Read only',
                        workspaceWrite: 'Workspace edits',
                        dangerFullAccess: 'Full access',
                        other: 'Local policy',
                      }[runtime.sandbox]
                    }{' '}
                    ·{' '}
                    {
                      {
                        linked: 'Linked project',
                        trusted: 'Project suggested',
                        none: 'No project hint',
                      }[runtime.project]
                    }
                  </small>
                )}
                {problem && k !== d.me && <small>{problem.next}</small>}
                {!problem &&
                  r.codexStartedMs === undefined &&
                  ['working', 'cancelled'].includes(p.state) && <small>Codex start unconfirmed</small>}
              </div>
            );
          })}
      </div>
    </>
  );
}

function Progress({ l, t }: { l: Lane; t: Task }) {
  const { d, act, modal } = useApp();
  const own = t.progress[d.me]?.state;
  const change = t.change ? d.changes[t.change] : undefined;
  const g = t.grant ? d.grants[t.grant] : undefined;
  const reviewWorkspace =
    own &&
    g?.direct &&
    g.trust &&
    d.trust[g.trust] &&
    (recovery(t.progress[d.me])?.issue === 'workspace_access' ||
      (own === 'blocked' &&
        d.runs.findLast((r) => r.task === t.id && r.lane === l.spec.id)?.runtime?.sandbox === 'readOnly'));
  const request = { task: t.id, lane: l.spec.id };
  const canStop = active(own) && own !== 'review';
  const ongoing = Object.entries(t.progress).some(([, p]) => active(p.state));
  const current = t.from === d.me && ongoing;
  const undo = change?.phase === 'applied';
  const visible = Object.entries(t.progress).filter(([k, p]) => {
    if (t.request.targets.length > 1) return true;
    if (
      k === d.me &&
      (own === 'review' || t.build?.phase === 'saved' || (change && (undo || change.phase === 'undone')))
    )
      return false;
    return !(p.state === 'complete' && p.message && t.request.access !== 'edit');
  });
  return (
    <>
      {visible.length > 0 && (
        <div className="progress-line">
          {visible.map(([k, p]) => (
            <span key={k} className={p.state === 'complete' ? 'done' : ''}>
              {p.state === 'working' ? (
                <LoaderCircle className="spin" />
              ) : p.state === 'complete' ? (
                <CircleCheck />
              ) : active(p.state) ? (
                <Clock3 />
              ) : (
                <Info />
              )}
              {t.request.targets.length > 1 &&
              people(d, l).length > 1 &&
              (!active(p.state) || p.state === 'queued')
                ? first(person(d, k, l)) + ' · '
                : ''}
              {stateText(d, l, t, k)}
            </span>
          ))}
          {(current || canStop) && (
            <RunButton className="link" run={() => act({ op: current ? 'cancel' : 'decline', ...request })}>
              <Square />
              {current ? 'Cancel request' : 'Stop'}
            </RunButton>
          )}
        </div>
      )}
      {own && !t.build && <Commands t={t} />}
      {t.from === d.me && visible.some(([, p]) => p.state === 'failed' && !p.message) && (
        <p className="hint">No error details arrived. Check for existing work before retrying.</p>
      )}
      {t.reason && own !== 'review' && own !== 'complete' && <p className="hint">{t.reason}</p>}
      {reviewWorkspace && (
        <button className="link" type="button" onClick={() => modal({ kind: 'full', key: t.from })}>
          Review workspace access <ChevronRight />
        </button>
      )}
      {own === 'review' && <Review key={t.progress[d.me].seq} l={l} t={t} c={change} />}
      {t.build?.phase === 'conflict' && <BranchCard t={t} lane={l.spec.id} />}
      {change && own !== 'review' && (
        <div className="saved">
          <Disclosure
            label={
              <>
                {undo ? <Check /> : <FileText />}
                {undo ? 'Saved' : change.phase === 'undone' ? 'Reverted' : 'Check file'} ·{' '}
                {change.resource.label}
              </>
            }
          >
            <Diff change={change} />
          </Disclosure>
          {undo && (
            <RunButton className="link" run={() => act({ op: 'undo', change: change.id })}>
              <Undo2 />
              Undo edit
            </RunButton>
          )}
        </div>
      )}
      {g && !g.revoked && g.scope !== 'once' && ongoing && (
        <button className="manage-link" onClick={() => modal({ kind: 'friend', key: t.from })}>
          <ShieldCheck />
          {g.scope === 'lane'
            ? 'Allowed here'
            : g.scope === 'friend'
              ? 'Private questions allowed'
              : 'Allowed for ' + g.project}
          <ChevronRight />
        </button>
      )}
    </>
  );
}
function Heading({
  l,
  back,
  next,
  showAccount,
}: {
  l: Lane;
  back: () => void;
  next: () => void;
  showAccount: () => void;
}) {
  const { d, modal, act, notify, connection: c } = useApp();
  const [more, set] = useState(false),
    [info, about] = useState(false);
  const names = people(d, l);
  const id = l.spec.id;
  const peer = peers(d, l)[0];
  const full = names.length === 1 && Object.values(d.trust).find((r) => r.by === peer.key);
  const needsBuild = Object.values(l.tasks).some(
    (t) => t.buildApproval && t.progress[d.me]?.state === 'waiting',
  );
  const needsAccount = Object.values(l.tasks).some(
    (t) => t.accountApproval && t.progress[d.me]?.state === 'waiting',
  );
  async function archive() {
    await act({ op: 'archive', lane: id, value: !l.archived });
    next();
    notify(l.archived ? 'Restored to inbox' : 'Conversation archived');
  }
  return (
    <header className="thread-head">
      <IconBtn label="Back to inbox" className="back" onClick={back}>
        <ArrowLeft />
      </IconBtn>
      <button className="about-lane" onClick={() => about(true)}>
        <Stack names={names} />
        <span>
          <strong>{l.spec.title}</strong>
          <small>
            {names.length === 1 ? <LockKeyhole /> : <UsersRound />}
            {names.length === 1 ? 'Private · ' : 'Group · '}
            {names.join(', ')}
          </small>
        </span>
      </button>
      {names.length === 1 && !l.closed && d.contacts[peer.key] && !d.contacts[peer.key].blocked && (
        <button
          type="button"
          className={'full-chip' + (full ? '' : ' idle')}
          title={needsAccount ? 'Check the current Codex sign-in' : 'Your permissions for ' + names[0]}
          aria-label={(needsAccount ? 'Check account for ' : 'Manage access for ') + names[0]}
          onClick={() => {
            if (needsAccount) {
              showAccount();
              if (!c.busy) void c.check();
              return;
            }
            modal(full ? { kind: 'friend', key: peer.key } : { kind: 'full', key: peer.key });
          }}
        >
          <ShieldCheck />
          <span>
            {needsAccount
              ? 'Check account'
              : needsBuild
                ? 'Build access'
                : full
                  ? full.direct
                    ? 'Full access'
                    : 'Custom access'
                  : 'Access'}
          </span>
        </button>
      )}
      <RunButton
        title={l.archived ? 'Unarchive' : 'Archive'}
        className="icon"
        aria-label={l.archived ? 'Unarchive conversation' : 'Archive conversation'}
        run={archive}
      >
        {l.archived ? <ArchiveRestore /> : <Archive />}
      </RunButton>
      <div className="menu-wrap">
        <IconBtn label="Conversation options" aria-expanded={more} onClick={() => set(!more)}>
          <Ellipsis />
        </IconBtn>
        {more && (
          <Menu close={() => set(false)}>
            {names.length === 1 && d.contacts[peer.key] && !d.contacts[peer.key].blocked && (
              <button onClick={() => modal({ kind: 'friend', key: peer.key })}>
                <ShieldCheck />
                {first(names[0])}’s access
              </button>
            )}
            <button onClick={() => about(true)}>
              <UsersRound />
              Who can see this
            </button>
            <button
              onClick={() =>
                modal({
                  kind: 'compose',
                  to: peers(d, l)
                    .map((m) => m.key)
                    .filter((k) => !!d.contacts[k] && !d.contacts[k].blocked),
                  origin: l.spec.title,
                })
              }
            >
              <UserRoundPlus />
              Start a separate group
            </button>
            {!l.closed && (
              <button
                className="red"
                onClick={() =>
                  modal({
                    kind: 'confirm',
                    title: 'Close for everyone?',
                    body: 'Stop all unfinished tasks and close this conversation. Earlier messages and saved edits remain.',
                    label: 'Close conversation',
                    run: () => act({ op: 'close', lane: id }),
                  })
                }
              >
                <ShieldOff />
                Close conversation
              </button>
            )}
          </Menu>
        )}
      </div>
      {info && (
        <Sheet
          title="Who can see this"
          close={() => about(false)}
          subtitle="Everyone listed receives messages and approved replies. Only assigned agents can use a run."
        >
          <div className="items">
            {l.spec.members.map((m) => (
              <div className="item" key={m.key}>
                <Avatar name={person(d, m.key, l)} />
                <span className="grow">
                  <strong>{person(d, m.key, l)}</strong>
                  <small>{shortKey(m.key)}</small>
                </span>
                {d.contacts[m.key] && !d.contacts[m.key].blocked ? (
                  <button
                    className="link"
                    onClick={() => {
                      about(false);
                      modal({ kind: 'friend', key: m.key });
                    }}
                  >
                    Access
                    <ChevronRight />
                  </button>
                ) : (
                  m.key !== d.me && <span className="tiny">Guest</span>
                )}
              </div>
            ))}
          </div>
          <p className="hint">
            Guests are known to the person who created the group. Confirm their device before sharing
            sensitive work.
          </p>
        </Sheet>
      )}
    </header>
  );
}
function Composer({ l }: { l: Lane }) {
  const { d, act } = useApp();
  const friends = peers(d, l).filter((p) => d.contacts[p.key] && !d.contacts[p.key].blocked);
  const last = Object.values(l.tasks)
    .reverse()
    .find((t) => t.from === d.me);
  const previous = last?.request;
  const follow =
    previous?.targets.length === 1 &&
    friends.some((m) => m.key === previous.targets[0]) &&
    l.spec.members.length === 2
      ? previous
      : undefined;
  const { value, setter, clear } = useDraft(d, l.spec.id, () => ({
    body: '',
    agent: friends.length === 1 && l.spec.members.length === 2,
    target: friends[0]?.key ?? '',
    access: (follow?.access ?? 'chat') as Access,
    project: follow?.project ?? '',
    submission: crypto.randomUUID(),
  }));
  const { body, agent, target, access, project, submission } = value;
  const [details, showDetails] = useState(false);
  const [choosing, setChoosing] = useState(false);
  function selectAgent(key?: string) {
    if (key) assign(key);
    ask(!!key);
    setChoosing(false);
    input.current?.focus();
  }
  const set = setter('body'),
    ask = setter('agent'),
    assign = setter('target'),
    mode = setter('access'),
    name = setter('project');
  const input = useRef<HTMLTextAreaElement>(null);
  async function send() {
    if (!body.trim()) return;
    await act({
      op: 'send',
      submission,
      lane: l.spec.id,
      data: agent
        ? { type: 'request', body, targets: [target], access, project, order: 'parallel' }
        : { type: 'note', body },
    });
    clear();
    input.current?.focus();
  }
  if (l.closed)
    return (
      <div className="closed">
        <LockKeyhole />
        This conversation is closed.
      </div>
    );
  return (
    <footer className="composer-wrap">
      <Form className="composer" onSubmit={send}>
        {agent && (details || access !== 'chat' || project) && (
          <div className="assign-row">
            <select
              aria-label="Request access"
              value={access}
              onChange={(e) => mode(e.target.value as Access)}
            >
              <option value="chat">Ask agent</option>
              <option value="read">Read project</option>
              <option value="edit">Build or edit</option>
            </select>
            <input
              aria-label="Project"
              placeholder={access === 'chat' ? 'Project (optional)' : 'Project name'}
              required={access !== 'chat'}
              maxLength={48}
              value={project}
              onChange={(e) => name(e.target.value)}
            />
          </div>
        )}
        <textarea
          ref={input}
          rows={1}
          aria-label="Message"
          maxLength={8000}
          value={body}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder={
            agent ? 'Ask ' + first(person(d, target, l)) + '’s agent…' : 'Message ' + who(d, l) + '…'
          }
        />
        <ContactCheck text={body} />
        <div className="composer-tools">
          {friends.length > 0 && (
            <div className="menu-wrap">
              <button
                className="agent-toggle"
                type="button"
                data-agent={agent}
                aria-expanded={choosing}
                onClick={() => setChoosing(!choosing)}
              >
                {agent ? <Sparkles /> : <MessageCircle />}
                {agent ? first(person(d, target, l)) + '’s agent' : 'Note only'}
                <ChevronDown />
              </button>
              {choosing && (
                <Menu up close={() => setChoosing(false)}>
                  {friends.map((friend) => (
                    <button key={friend.key} type="button" onClick={() => selectAgent(friend.key)}>
                      <Sparkles />
                      {person(d, friend.key, l)}’s agent
                      {agent && target === friend.key && <Check className="chosen" />}
                    </button>
                  ))}
                  <button type="button" onClick={() => selectAgent()}>
                    <MessageCircle />
                    Note only{!agent && <Check className="chosen" />}
                  </button>
                </Menu>
              )}
            </div>
          )}
          {agent && access === 'chat' && !project && (
            <IconBtn label="Project options" aria-expanded={details} onClick={() => showDetails(!details)}>
              <FolderPlus />
            </IconBtn>
          )}
          <button
            className="send"
            aria-label={agent ? 'Send request' : 'Send message'}
            disabled={!body.trim()}
          >
            <ArrowUp />
          </button>
        </div>
      </Form>
    </footer>
  );
}
function ReplyText({ text }: { text: string }) {
  return (
    <div className="reply-text">
      {parts(text).map((block, i) => {
        if (!block.code)
          return (
            <p key={i}>
              {inline(block.text).map(({ kind, text }, j) =>
                kind === 'code' ? (
                  <code key={j}>{text}</code>
                ) : kind === 'bold' ? (
                  <strong key={j}>{text}</strong>
                ) : (
                  text
                ),
              )}
            </p>
          );
        const code = (
          <pre key={i} tabIndex={0}>
            {block.text}
          </pre>
        );
        return block.fold ? (
          <Disclosure key={i} label={block.fold}>
            {code}
          </Disclosure>
        ) : (
          code
        );
      })}
    </div>
  );
}
function divider(when: number) {
  const date = new Date(when);
  return date.toDateString() === new Date().toDateString()
    ? 'Today'
    : date.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
}
export function Conversation({
  lane: l,
  approval,
  back,
  next,
  readEnabled,
}: {
  lane: Lane;
  approval?: { lane: string; task: string };
  back: () => void;
  next: () => void;
  readEnabled: boolean;
}) {
  const { d, act } = useApp();
  const ref = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [away, setAway] = useState(false);
  const drafting = useHasDraft(d, l.spec.id);
  const requested = approval && l.tasks[approval.task];
  const needs =
    requested && taskNeeds(d, requested, l)
      ? requested
      : Object.values(l.tasks).find((t) => taskNeeds(d, t, l));
  const own = needs?.progress[d.me]?.state;
  const latest = l.messages.at(-1);
  const priorMessage = useRef(latest?.id);
  const priorUnread = useRef(l.unread);
  const positioned = useRef<HTMLElement | null>(null);
  const [arrived, setArrived] = useState<'New messages' | 'New update'>();
  function jump() {
    const node = ref.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
    follow.current = true;
    setArrived(undefined);
    setAway(false);
  }
  // Capture the reader's position before the next message changes scrollHeight.
  // Keyboard focus in the composer does not mean the user scrolled away.
  useLayoutEffect(() => {
    if (approval) follow.current = true;
    positioned.current = null;
  }, [approval]);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (!follow.current) {
      if (latest?.id !== priorMessage.current) setArrived('New messages');
      else if (l.unread > priorUnread.current) setArrived((v) => v ?? 'New update');
    }
    priorMessage.current = latest?.id;
    priorUnread.current = l.unread;
  }, [latest?.id, l.unread]);
  // Marking a message read must never pull an approval out from under the cursor.
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const position = () => {
      if (!node.clientHeight || !follow.current) return;
      const focus =
        node.querySelector<HTMLElement>('[data-approval="true"]') ??
        node.querySelector<HTMLElement>('[data-focus="true"] .review') ??
        node.querySelector<HTMLElement>('[data-focus="true"]');
      if (!focus) {
        positioned.current = null;
        node.scrollTop = node.scrollHeight;
        return;
      }
      const box = focus.getBoundingClientRect();
      const viewport = node.getBoundingClientRect();
      const same = positioned.current === focus;
      positioned.current = focus;
      if (
        same &&
        box.height > viewport.height - 32 &&
        box.top < viewport.bottom &&
        box.bottom > viewport.top
      )
        return;
      if (box.top < viewport.top + 12 || box.height > viewport.height - 32)
        node.scrollTop += box.top - viewport.top - 16;
      else if (box.bottom > viewport.bottom - 16) node.scrollTop += box.bottom - viewport.bottom + 16;
    };
    // A hidden WKWebView may throttle animation frames. Position synchronously
    // and measure again when a compact thread becomes visible.
    position();
    const resize = new ResizeObserver(position);
    resize.observe(node);
    document.fonts.addEventListener('loadingdone', position);
    return () => {
      resize.disconnect();
      document.fonts.removeEventListener('loadingdone', position);
    };
  }, [latest?.id, l.updated, own, needs?.id, approval]);
  const mark = useEffectEvent(() => {
    void act({ op: 'mark', lane: l.spec.id, seen: { updated: l.updated, unread: l.unread } }).catch(
      () => {},
    );
  });
  useEffect(() => {
    const node = ref.current;
    if (!node || !readEnabled || !l.unread) return;
    let timer: number | undefined;
    const visible = () =>
      document.hasFocus() &&
      document.visibilityState === 'visible' &&
      !document.querySelector('dialog[open]') &&
      node.clientHeight > 0 &&
      node.scrollHeight - node.clientHeight - node.scrollTop < 12;
    function check() {
      clearTimeout(timer);
      if (visible())
        timer = window.setTimeout(() => {
          if (visible()) mark();
        }, 800);
    }
    const resize = new ResizeObserver(check);
    resize.observe(node);
    node.addEventListener('scroll', check);
    window.addEventListener('focus', check);
    window.addEventListener('blur', check);
    document.addEventListener('visibilitychange', check);
    document.addEventListener('close', check, true);
    document.addEventListener('focusin', check);
    check();
    return () => {
      clearTimeout(timer);
      resize.disconnect();
      node.removeEventListener('scroll', check);
      window.removeEventListener('focus', check);
      window.removeEventListener('blur', check);
      document.removeEventListener('visibilitychange', check);
      document.removeEventListener('close', check, true);
      document.removeEventListener('focusin', check);
    };
  }, [l.unread, l.updated, readEnabled]);
  return (
    <>
      <Heading
        l={l}
        back={back}
        next={next}
        showAccount={() => {
          const card = ref.current?.querySelector<HTMLElement>('[data-account-review]');
          card?.focus({ preventScroll: true });
          card?.scrollIntoView({ block: 'nearest' });
        }}
      />
      <div
        className="thread-body"
        ref={ref}
        onScroll={(e) => {
          const n = e.currentTarget;
          if (!n.clientHeight) return;
          const gap = n.scrollHeight - n.clientHeight - n.scrollTop;
          follow.current = gap < 40;
          if (follow.current) setArrived(undefined);
          setAway(gap > n.clientHeight);
        }}
      >
        <div className="stream">
          {l.messages.map((m, i) => {
            const name = person(d, m.from, l);
            const label = speaker(name, m.from === d.me, m);
            const t = m.request ? l.tasks[m.request] : undefined;
            const asking = t?.progress[d.me]?.state === 'waiting' && !t.cancelled;
            const status = m.statusFor ? l.tasks[m.statusFor] : undefined;
            // The owner already sees the precise local reason on the request.
            // Keep the shared notice in history for the other participants.
            if (
              m.from === d.me &&
              m.status === 'failed' &&
              status?.reason &&
              status.progress[d.me]?.state === 'failed' &&
              status.progress[d.me]?.message === m.body
            )
              return null;
            const saved =
              status?.build?.phase === 'saved' && m.agent && m.from === d.me && m.status === 'complete';
            const received =
              status?.from === d.me &&
              m.status === 'complete' &&
              m.from !== d.me &&
              status.progress[m.from]?.editSaved &&
              m.agent &&
              m.body.match(
                /\n\nLocal branch (codex\/friends-[0-9a-f]{8}) · (\d{1,2} files?) · ([^\n·]{1,80})(?: · (Patch attached|Patch kept local))?$/,
              );
            const receipt = saved
              ? m.body.lastIndexOf('\n\nLocal branch ' + status.build!.branch + ' · ')
              : -1;
            const answer =
              status?.from === d.me &&
              status.progress[m.from]?.state === 'question' &&
              status.progress[m.from]?.message === m.body;
            const correctLocally =
              status &&
              m.status === 'question' &&
              m.from === d.me &&
              status.progress[d.me]?.state === 'question' &&
              status.progress[d.me]?.message === m.body &&
              d.continuable.includes(l.spec.id + ':' + status.id) &&
              l.messages.findLast(
                (x) => x.from === d.me && x.statusFor === status.id && x.status === 'question',
              )?.id === m.id;
            const date = divider(m.at);
            const text =
              receipt >= 0 ? m.body.slice(0, receipt) : received ? m.body.slice(0, received.index) : m.body;
            return (
              <div
                key={m.id}
                data-approval={asking && t === requested ? true : undefined}
                data-focus={(t === needs && !!needs && own !== undefined) || !!answer}
              >
                {(i === 0 || date !== divider(l.messages[i - 1].at)) && (
                  <div className="date">
                    <span>{date}</span>
                  </div>
                )}
                <article className="post">
                  {m.agent || m.status === 'failed' || m.status === 'cancelled' ? (
                    <span aria-hidden="true" className={'agent-mark' + (m.from === d.me ? ' mine' : '')}>
                      <Sparkles />
                    </span>
                  ) : (
                    <Avatar name={m.from === d.me ? d.name : name} />
                  )}
                  <div className="message">
                    <div className="byline">
                      <strong>{label}</strong>
                      <time title={new Date(m.at).toLocaleString()}>{time(m.at)}</time>
                      {t && (t.from === d.me || (t.progress[d.me] && !asking)) && (
                        <RequestDetails l={l} t={t} />
                      )}
                    </div>
                    {asking && t ? (
                      <Decision key={t.progress[d.me]?.seq} t={t} l={l} />
                    ) : (
                      <>
                        {m.agent && !m.request ? (
                          <ReplyText text={withoutStatusFooter(text)} />
                        ) : (
                          <p>{text}</p>
                        )}
                        {received && (
                          <div className="return-summary">
                            <span>
                              <GitBranch /> {first(name)}’s branch
                            </span>
                            <code>{received[1]}</code>
                            <small>
                              {received[2]} · {received[3]}
                              {received[4] === 'Patch kept local' ? ' · Diff kept local' : ''}
                            </small>
                          </div>
                        )}
                        {status?.patch && m.status === 'complete' && m.from !== d.me && (
                          <ReceivedPatch patch={status.patch} />
                        )}
                        {saved && <BranchCard t={status} lane={l.spec.id} />}
                        {t && (
                          <>
                            <Roles l={l} t={t} />
                            <Progress l={l} t={t} />
                          </>
                        )}
                      </>
                    )}
                    {correctLocally && status && <ClarifyLocally l={l} t={status} />}
                    {answer && status && <Answer l={l} t={status} k={m.from} />}
                  </div>
                </article>
              </div>
            );
          })}
        </div>
      </div>
      {(away || arrived) && (
        <div className="jump-wrap">
          <button onClick={jump}>
            <ArrowDown /> {arrived ?? 'Latest'}
          </button>
        </div>
      )}
      <div hidden={own === 'review' && !drafting}>
        <Composer key={l.spec.id} l={l} />
      </div>
    </>
  );
}
