import { LoginControl } from './login.tsx';
import { exampleRequest } from './example.ts';
import { replyPreview } from './reply-text.ts';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Archive,
  ShieldCheck,
  ChevronRight,
  PanelRightClose,
  PanelRightOpen,
  Clock3,
  FolderOpen,
  History,
  Inbox,
  LoaderCircle,
  Menu as MenuIcon,
  Pause,
  PenLine,
  Plus,
  Search,
  Send,
  Settings2,
  UserRoundPlus,
  UsersRound,
  X,
  FlaskConical,
  Check,
  ChevronDown,
  Power,
} from 'lucide-react';
import {
  AppContext,
  Avatar,
  Brand,
  ErrorText,
  IconBtn,
  Menu,
  RunButton,
  Stack,
  first,
  needs,
  taskNeeds,
  people,
  stamp,
  active,
  stateText,
  person,
  useApp,
  type Data,
  type Dialog,
} from './common.tsx';
import type { Lane } from '../src/model.ts';
import { Conversation } from './conversation.tsx';
import { Dialogs } from './dialogs.tsx';
import { api, useDevice } from './network.ts';
import { useConnection } from './connection.tsx';
import { attention } from '../src/attention.ts';
import { useHasDraft, discardResolved } from './drafts.ts';
import { Orbit, useRipples } from './orbit.tsx';
import { Home, FirstFriend } from './entry.tsx';
import './app.css';
import './entry.css';
import './trust.css';
import './project.css';

const spaces = { Inbox, Waiting: Clock3, Sent: Send, Archive };
type Space = keyof typeof spaces;
function waitingOn(d: Data, l: Lane) {
  return (
    !l.closed &&
    Object.values(l.tasks).some(
      (t) =>
        t.from === d.me && Object.values(t.progress).some((p) => active(p.state) && p.state !== 'question'),
    )
  );
}
function Navigation({ page, change, shut }: { page: Space; change: (p: Space) => void; shut: () => void }) {
  const { d, modal, practice, connection } = useApp();
  const friends = Object.values(d.contacts)
    .filter((c) => !c.blocked)
    .sort((a, b) => a.name.localeCompare(b.name));
  const pending = d.pending.filter((p) => p.side === 'incoming').length;
  const { count } = attention(d);
  return (
    <aside>
      <div className="logo-bar">
        <Brand />
        {d.native && (
          <IconBtn
            className="shrink"
            label="Compact window"
            onClick={() => (window as any).webkit.messageHandlers.friends.postMessage({ op: 'compact' })}
          >
            <PanelRightClose />
          </IconBtn>
        )}
        <IconBtn className="nav-close" label="Hide navigation" onClick={shut}>
          <X />
        </IconBtn>
      </div>
      <button className="new-action" onClick={() => modal({ kind: 'compose' })}>
        <PenLine />
        New message<kbd>⌘ K</kbd>
      </button>
      <nav aria-label="Conversations">
        {(Object.entries(spaces) as [Space, typeof Inbox][]).map(([name, Icon]) => (
          <button
            key={name}
            className={name === page ? 'current' : ''}
            aria-current={name === page ? 'page' : undefined}
            onClick={() => change(name)}
          >
            <Icon />
            {name}
            {name === 'Inbox' && count > 0 && <span className="count">{count}</span>}
          </button>
        ))}
      </nav>
      <div className="friends-title">
        <button onClick={() => modal({ kind: 'people' })}>Friends</button>
        <IconBtn label="Add friend" onClick={() => modal({ kind: 'invite' })}>
          <Plus />
        </IconBtn>
      </div>
      <div className="friend-nav">
        {pending > 0 && (
          <button className="pairing" onClick={() => modal({ kind: 'invite' })}>
            <UserRoundPlus />
            {pending} to confirm
          </button>
        )}
        {friends.slice(0, 8).map((c) => (
          <button key={c.key} onClick={() => modal({ kind: 'friend', key: c.key })}>
            <Avatar name={c.name} small />
            <span>{person(d, c.key)}</span>
          </button>
        ))}
        {!friends.length && (
          <button onClick={() => modal({ kind: 'invite' })}>
            <UserRoundPlus />
            Add a friend
          </button>
        )}
        {friends.length > 8 && (
          <button onClick={() => modal({ kind: 'people' })}>
            <UsersRound />
            All friends
          </button>
        )}
      </div>
      <div className="sidebar-sky">
        <Orbit kind="rail" />
      </div>
      <div className="sidebar-bottom">
        <nav>
          <button onClick={() => modal({ kind: 'projects' })}>
            <FolderOpen />
            Projects
          </button>
          <button onClick={() => modal({ kind: 'activity' })}>
            <History />
            Activity
          </button>
          {d.demo && !d.standalone && (
            <RunButton className="leave-practice" run={practice}>
              <FlaskConical />
              Exit practice
            </RunButton>
          )}
        </nav>
        <button
          className="owner"
          onClick={() => modal({ kind: 'settings' })}
          aria-label="Profile and settings"
        >
          <span className="profile-avatar">
            <Avatar name={d.name} />
            <i
              className={
                d.paused || (d.online === 'live' && connection.receiverIssue) ? 'paused' : d.online
              }
            />
          </span>
          <span>
            <strong>{d.name}</strong>
            <small>
              {d.paused
                ? 'Agent paused'
                : d.demo
                  ? 'Practice mode'
                  : d.online === 'live'
                    ? (connection.receiverIssue ?? 'Connected')
                    : d.online === 'connecting'
                      ? 'Connecting…'
                      : 'Offline'}
            </small>
          </span>
          <Settings2 />
        </button>
      </div>
    </aside>
  );
}
function Summary({ lane: l, selected, open }: { lane: Lane; selected: boolean; open: () => void }) {
  const { d } = useApp();
  const draft = useHasDraft(d, l.spec.id);
  const names = people(d, l);
  const last = l.messages.at(-1);
  const localFailure =
    last?.status === 'failed' && last.from === d.me && last.statusFor
      ? l.tasks[last.statusFor]?.progress[d.me]
      : undefined;
  const task =
    Object.values(l.tasks).find((t) => taskNeeds(d, t, l)) ??
    Object.values(l.tasks)
      .reverse()
      .find((t) => Object.values(t.progress).some((p) => active(p.state)));
  const who =
    task &&
    (task.progress[d.me] && active(task.progress[d.me].state)
      ? d.me
      : Object.keys(task.progress).find((k) => active(task.progress[k].state)));
  // A refused request can finish without a message. Show the outcome beside
  // the request so the sender doesn't have to open every unread thread.
  const recent = last?.request && last.from === d.me ? l.tasks[last.request] : undefined;
  const stopped = recent?.request.targets.find((key) =>
    ['limit', 'blocked', 'failed', 'cancelled', 'declined'].includes(recent.progress[key]?.state),
  );
  const label =
    task && who
      ? stateText(d, l, task, who)
      : l.closed
        ? 'Closed'
        : recent && stopped
          ? stateText(d, l, recent, stopped)
          : null;
  return (
    <button
      className={'summary' + (selected ? ' picked' : '') + (l.unread ? ' unread' : '')}
      onClick={open}
      aria-current={selected ? 'true' : undefined}
    >
      <Stack names={names} />
      <span className="summary-content">
        <span className="row-name">
          <strong>{names.length > 1 ? names.map(first).join(', ') : names[0]}</strong>
          {l.unread > 0 && !needs(d, l) && <i className="dot" aria-label="Unread" />}
          <time>{stamp(l.updated)}</time>
        </span>
        <span className="row-subject">
          {draft && !selected && <b className="draft-label">Draft </b>}
          {l.spec.title}
        </span>
        {last && !(l.messages.length === 1 && last.request) && (
          <span className="snippet">
            {last.status === 'failed' || last.status === 'cancelled'
              ? ''
              : last.from === d.me
                ? last.agent
                  ? 'Your agent · '
                  : 'You · '
                : ''}
            {localFailure?.state === 'failed' && localFailure.message === last.body
              ? stateText(d, l, l.tasks[last.statusFor!], d.me) + ' · Open for details'
              : last.agent && !last.request
                ? replyPreview(last.body)
                : last.body}
          </span>
        )}
        {label && (
          <span className={'state-line' + (needs(d, l) ? ' attention' : '')}>
            <span className="indicator" />
            {label}
          </span>
        )}
      </span>
    </button>
  );
}
function EmptyPanel({ newUser = false, filtered = false }: { newUser?: boolean; filtered?: boolean }) {
  const { d, modal, connection } = useApp();
  const friends = Object.values(d.contacts).filter((c) => !c.blocked);
  const only = friends.length === 1 ? friends[0] : undefined;
  return (
    <div className="placeholder">
      <div className="empty-orbit">
        <Orbit kind="hero" />
      </div>
      <h2>
        {filtered
          ? 'All clear'
          : newUser
            ? 'Add a friend'
            : only
              ? 'Connected with ' + person(d, only.key)
              : 'Start a conversation'}
      </h2>
      {!filtered && !newUser && (
        <p>
          {only
            ? 'Ask a question or hand off a task.'
            : 'Ask a friend privately or bring a group together.'}
        </p>
      )}
      {!filtered && (
        <button
          className="primary"
          onClick={() =>
            modal(newUser ? { kind: 'invite' } : { kind: 'compose', to: only ? [only.key] : undefined })
          }
        >
          {newUser ? <UserRoundPlus /> : <PenLine />}
          {newUser ? 'Create invite' : only ? 'Ask ' + first(only.name) + '’s agent' : 'New message'}
        </button>
      )}
      {only && !filtered && (
        <button className="link empty-access" onClick={() => modal({ kind: 'friend', key: only.key })}>
          <ShieldCheck />{' '}
          {Object.values(d.trust).some((r) => r.by === only.key)
            ? 'Manage full access'
            : 'Set ' + first(only.name) + '’s access'}
          <ChevronRight />
        </button>
      )}
      {!d.demo && !connection.ready && !connection.busy && (
        <button className="link" onClick={() => modal({ kind: 'connection' })}>
          {connection.label}
          <ChevronRight />
        </button>
      )}
    </div>
  );
}
function InboxScreen({
  approval,
  selected,
  setSelected,
  pane,
  setPane,
  page,
  change,
  menu,
  setMenu,
  filter,
  setFilter,
}: {
  approval?: { lane: string; task: string };
  selected: string;
  setSelected: (k: string) => void;
  pane: boolean;
  setPane: (b: boolean) => void;
  page: Space;
  change: (p: Space) => void;
  menu: boolean;
  setMenu: (b: boolean) => void;
  filter: string;
  setFilter: (s: string) => void;
}) {
  const { d, go, modal, act } = useApp();
  const [search, setSearch] = useState(false),
    [q, setQ] = useState(''),
    [opts, setOpts] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 20000);
    return () => clearInterval(timer);
  }, []);
  const items = Object.values(d.lanes)
    .filter((l) => {
      if (page === 'Archive') return l.archived;
      if (l.archived) return false;
      if (page === 'Waiting') return waitingOn(d, l);
      if (page === 'Sent') return Object.values(l.tasks).some((t) => t.from === d.me);
      return true;
    })
    .sort((a, b) => b.updated - a.updated);
  const shown = items.filter((l) => {
    if (filter === 'Needs you' && !needs(d, l)) return false;
    if (filter === 'Unread' && !l.unread) return false;
    if (!q.trim()) return true;
    const content = [
      l.spec.title,
      ...people(d, l),
      ...Object.values(l.tasks).map((t) => t.request.project),
      ...l.messages.map((m) => m.body),
    ]
      .join('\n')
      .normalize('NFKC')
      .toLowerCase();
    return q
      .normalize('NFKC')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .every((word) => content.includes(word));
  });
  // A stream refresh can overtake the response to Send. Never open another
  // audience while the newly created conversation is still arriving.
  const opening = !!selected && !d.lanes[selected];
  const item = opening ? undefined : (items.find((l) => l.spec.id === selected) ?? shown[0]);
  // A new arrival may reorder the inbox. Keep the current editor and draft anchored.
  useEffect(() => {
    if (item && selected !== item.spec.id) setSelected(item.spec.id);
  }, [item?.spec.id, selected]);
  const empty = !Object.values(d.contacts).some((c) => !c.blocked);
  function space(p: Space) {
    change(p);
    setMenu(false);
    setPane(false);
    setSelected('');
    setQ('');
    setSearch(false);
    setFilter('All');
  }
  function next() {
    const idx = shown.findIndex((l) => l === item);
    setSelected(shown[idx + 1]?.spec.id ?? shown[idx - 1]?.spec.id ?? '');
    setPane(false);
  }
  const pair = d.pending.find((p) => p.side === 'incoming');
  return (
    <div className={'layout' + (pane && item ? ' lane-open' : '') + (menu ? ' nav-open' : '')}>
      {menu && <button className="scrim" aria-label="Close navigation" onClick={() => setMenu(false)} />}
      <Navigation page={page} change={space} shut={() => setMenu(false)} />
      <section className="queue" aria-label="Conversation list">
        <header className="list-title">
          <IconBtn label="Show navigation" className="nav-open-btn" onClick={() => setMenu(true)}>
            <MenuIcon />
          </IconBtn>
          <h1>{page}</h1>
          {d.native && (
            <IconBtn
              className="expand"
              label="Expand window"
              onClick={() => (window as any).webkit.messageHandlers.friends.postMessage({ op: 'compact' })}
            >
              <PanelRightOpen />
            </IconBtn>
          )}
          <IconBtn
            label={search ? 'Close search' : 'Search conversations'}
            onClick={() => {
              setQ('');
              setSearch(!search);
            }}
          >
            {search ? <X /> : <Search />}
          </IconBtn>
          <IconBtn className="mobile-new" label="New message" onClick={() => modal({ kind: 'compose' })}>
            <PenLine />
          </IconBtn>
        </header>
        {search && (
          <div className="searchbox">
            <Search />
            <input
              type="search"
              autoFocus
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setSelected('');
              }}
              placeholder="Search conversations"
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setQ('');
                  setSearch(false);
                }
              }}
            />
          </div>
        )}
        <div className="filters">
          {['All', 'Needs you', 'Unread'].map((f) => (
            <button
              key={f}
              aria-pressed={f === filter}
              onClick={() => {
                setFilter(f);
                setSelected('');
              }}
            >
              {f}
            </button>
          ))}
          <div className="menu-wrap">
            <IconBtn label="Inbox options" aria-expanded={opts} onClick={() => setOpts(!opts)}>
              <ChevronDown />
            </IconBtn>
            {opts && (
              <Menu close={() => setOpts(false)}>
                <RunButton
                  run={async () => {
                    for (const l of items) if (l.unread) await act({ op: 'mark', lane: l.spec.id });
                  }}
                >
                  <Check />
                  Mark all as read
                </RunButton>
                <button onClick={() => modal({ kind: 'people' })}>
                  <UsersRound />
                  All friends
                </button>
              </Menu>
            )}
          </div>
        </div>
        {(d.paused || d.online !== 'live') && (
          <button className="banner" onClick={() => modal({ kind: 'settings' })}>
            {d.paused ? <Pause /> : <Power />}
            {d.paused
              ? 'Agent paused'
              : d.online === 'busy'
                ? 'Relay busy · retrying'
                : d.online === 'connecting'
                  ? 'Connecting…'
                  : 'Offline · messages queued'}
            <ChevronRight />
          </button>
        )}
        {pair && (
          <button className="banner" onClick={() => modal({ kind: 'invite' })}>
            <UserRoundPlus />
            Confirm {pair.other.name}
            <ChevronRight />
          </button>
        )}
        <div className="rows">
          {shown.map((l) => (
            <Summary key={l.spec.id} lane={l} selected={l === item} open={() => go(l.spec.id)} />
          ))}
          {!shown.length && (
            <div className="rows-empty">
              <Inbox />
              <strong>
                {q
                  ? 'No matches'
                  : filter !== 'All'
                    ? 'All caught up'
                    : empty
                      ? 'Your inbox is ready'
                      : 'Nothing here yet'}
              </strong>
              {q || filter !== 'All' ? (
                <button className="link" onClick={() => space(page)}>
                  Clear filters
                </button>
              ) : (
                <button
                  className="link mobile-start"
                  onClick={() => modal({ kind: empty ? 'invite' : 'compose' })}
                >
                  {empty ? 'Add your first friend' : 'Start a request'}
                </button>
              )}
            </div>
          )}
        </div>
        {page === 'Inbox' &&
          filter === 'All' &&
          !empty &&
          !search &&
          !pair &&
          !d.paused &&
          d.online === 'live' &&
          !attention(d).count && <LoginControl offer />}
      </section>
      <section className="detail" aria-label="Selected conversation">
        {opening ? (
          <div className="placeholder" role="status">
            <LoaderCircle className="spin" />
            Opening conversation…
          </div>
        ) : item ? (
          <Conversation
            key={item.spec.id}
            approval={approval?.lane === item.spec.id ? approval : undefined}
            lane={item}
            back={() => setPane(false)}
            next={next}
            readEnabled={!menu && (pane || filter !== 'Unread')}
          />
        ) : (
          <EmptyPanel newUser={empty} filtered={!!q.trim() || filter !== 'All' || page !== 'Inbox'} />
        )}
      </section>
    </div>
  );
}
function App() {
  const { data: d, problem, act: submit, refresh, waiting, retry } = useDevice();
  useRipples();
  useEffect(() => {
    if (d) discardResolved(d);
  }, [d]);
  const connection = useConnection(d);
  const act = async (action: Record<string, unknown>) => {
    if (!action.accountFor && !(action.op === 'full' && action.direct)) return submit(action);
    try {
      return await submit({ ...action, review: connection.status?.review });
    } catch (error) {
      // Display the updated sign-in, but never replay an approval.
      void connection.check();
      throw error;
    }
  };
  const [newLink, receiveLink] = useState(() => sessionStorage.getItem('pendingInvite'));
  const newRequest = () => {
    if (!d?.initialized || dialog) return;
    modal(
      !d.demo && !Object.values(d.contacts).some((c) => !c.blocked)
        ? { kind: 'invite' }
        : { kind: 'compose' },
    );
  };
  const [selected, setSelected] = useState(''),
    [approval, setApproval] = useState<{ lane: string; task: string }>(),
    [pane, setPane] = useState(false),
    [menu, setMenu] = useState(false),
    [filter, setFilter] = useState('All');
  const [page, change] = useState<Space>('Inbox'),
    [dialog, modal] = useState<Dialog>();
  const [message, say] = useState(''),
    [busy, wait] = useState(false);
  const toast = useRef<number | undefined>(undefined);
  const notify = (s: string) => {
    say(s);
    clearTimeout(toast.current);
    toast.current = window.setTimeout(() => say(''), 4000);
  };
  const go = (lane: string) => {
    setSelected(lane);
    setPane(true);
    setMenu(false);
    modal(undefined);
    if (d?.lanes[lane]?.archived) change('Archive');
    else if (
      !d?.lanes[lane] ||
      page === 'Archive' ||
      (page === 'Waiting' && !waitingOn(d, d.lanes[lane])) ||
      (page === 'Sent' && !Object.values(d.lanes[lane].tasks).some((t) => t.from === d.me))
    ) {
      change('Inbox');
      setFilter('All');
    }
  };
  useEffect(() => {
    if (!d) return;
    const count = attention(d).badge;
    function update() {
      document.title = (count ? '(' + count + ') ' : '') + 'Agent Space';
      (window as any).webkit?.messageHandlers?.friends?.postMessage({ op: 'badge', count, demo: d!.demo });
    }
    // Short-lived waiting states during dispatch of pre-approved work stay silent.
    if (!count) {
      update();
      return;
    }
    const job = setTimeout(update, 850);
    return () => clearTimeout(job);
  }, [d && attention(d).badge, d?.demo, d?.me]);
  useEffect(() => {
    if (!d) return;
    const times = [...d.pending, ...d.invitations].map((p) => p.expires);
    if (!times.length) return;
    const job = setTimeout(
      () => void refresh().catch(() => {}),
      Math.max(1, Math.min(...times) - Date.now() + 50),
    );
    return () => clearTimeout(job);
  }, [d, refresh]);
  useEffect(() => {
    function shortcuts(e: KeyboardEvent) {
      if (dialog || !d?.initialized) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        newRequest();
      }
      if (e.key === 'Escape') {
        if (menu) setMenu(false);
        else if (!(e.target instanceof HTMLTextAreaElement)) setPane(false);
      }
    }
    function native(e: Event) {
      const { op, link, id } = (e as CustomEvent).detail;
      if (op === 'invite' && link) {
        sessionStorage.setItem('pendingInvite', link);
        receiveLink(link);
        if (d?.initialized && !d.demo) modal({ kind: 'invite', link });
        else if (d?.demo) notify('Leave practice to open your invitation.');
      }
      if (op === 'compose') newRequest();
      if (op === 'showPracticeGroup' && d?.standalone && d.demo && d.native) {
        const team = Object.values(d.lanes).find((l) => l.spec.members.length === 3);
        if (team) {
          document.documentElement.dataset.capture = 'group';
          go(team.spec.id);
        }
      }
      if (op === 'showPracticeHandoff' && d?.standalone && d.demo && d.native) {
        const example = exampleRequest(d);
        if (example) {
          document.documentElement.dataset.capture = 'handoff';
          void act({ ...example, data: { ...example.data, agent: true }, submission: crypto.randomUUID() })
            .then((r) => go(r.lane))
            .catch(() => notify('Unable to show the example.'));
        }
      }
      if (op === 'showPracticeAccess' && d?.standalone && d.demo && d.native) {
        const sample = Object.values(d.contacts).find((c) => c.name === 'Noah Brooks');
        if (sample) {
          // An offscreen WKWebView does not advance compositor animations.
          document.documentElement.dataset.capture = 'practice';
          const demoLane = Object.values(d.lanes).find((l) => l.spec.title === 'Weekday support');
          if (demoLane) go(demoLane.spec.id);
          const demoTask = demoLane && Object.values(demoLane.tasks)[0];
          modal({
            kind: 'full',
            key: sample.key,
            cause: demoLane && demoTask ? { lane: demoLane.spec.id, task: demoTask.id } : undefined,
          });
        }
      }
      if (op === 'lane' && d?.lanes[id]) go(id);
      if (op === 'approval' && d?.native && !d.demo) {
        // A banner only navigates. The Allow once action never travels through JS.
        const { task, error } = (e as CustomEvent).detail;
        setApproval({ lane: id, task });
        change('Inbox');
        setFilter('All');
        go(id);
        void refresh().catch(() => {});
        if (error === 'true') notify('Couldn’t start Codex. Check your connection and try again.');
      }
    }
    window.addEventListener('keydown', shortcuts);
    window.addEventListener('friends', native);
    return () => {
      window.removeEventListener('keydown', shortcuts);
      window.removeEventListener('friends', native);
    };
  });
  // Let the Mac keep a selected Git folder across launches. Only the native
  // folder picker can supply the corresponding local bookmark.
  const folders =
    d?.native && d.initialized && !d.demo
      ? JSON.stringify(
          Object.fromEntries(
            Object.values(d.projects).flatMap((p) => (p.repo ? [[p.version, p.repo.root]] : [])),
          ),
        )
      : undefined;
  useEffect(() => {
    if (folders)
      (window as any).webkit.messageHandlers.friends.postMessage({
        op: 'projectFolders',
        roots: JSON.parse(folders),
      });
  }, [folders]);
  // Send the native ready signal only after the event listener is installed.
  // Restoring a deep link must not depend on the badge debounce.
  useEffect(() => {
    if (d?.native)
      (window as any).webkit.messageHandlers.friends.postMessage({ op: 'ready', demo: d.demo });
  }, [d?.me, d?.native, d?.demo]);
  useEffect(() => {
    if (d?.native && d.standalone && d.demo && dialog?.kind === 'full')
      (window as any).webkit.messageHandlers.friends.postMessage({ op: 'accessVisible' });
  }, [d?.me, d?.native, d?.demo, d?.standalone, dialog?.kind]);
  useEffect(() => {
    if (
      d?.native &&
      d.standalone &&
      d.demo &&
      document.documentElement.dataset.capture === 'group' &&
      d.lanes[selected]?.spec.members.length === 3
    )
      (window as any).webkit.messageHandlers.friends.postMessage({ op: 'groupVisible' });
    if (
      d?.native &&
      d.standalone &&
      d.demo &&
      document.documentElement.dataset.capture === 'handoff' &&
      d.lanes[selected] &&
      Object.values(d.lanes[selected].tasks).some((t) => t.patch)
    ) {
      // Show the request, result and start of the diff together for this offscreen practice preview.
      document.querySelector('.thread-body')?.scrollTo({ top: 0 });
      (window as any).webkit.messageHandlers.friends.postMessage({ op: 'handoffVisible' });
    }
  }, [d, selected]);
  async function practice() {
    if (busy) return;
    wait(true);
    try {
      await api('practice');
      await refresh();
      change('Inbox');
      setSelected('');
      setFilter('All');
      setMenu(false);
      setPane(false);
      const link = sessionStorage.getItem('pendingInvite');
      modal(d?.demo && d.initialized && link ? { kind: 'invite', link } : undefined);
    } finally {
      wait(false);
    }
  }
  if (!d)
    return (
      <main className="welcome">
        <div className="welcome-card center">
          <Brand />
          {problem ? (
            <>
              <ErrorText text={problem} />
              <button className="primary" onClick={retry}>
                Reconnect
              </button>
            </>
          ) : (
            <>
              <LoaderCircle className="spin" />
              <p>
                {waiting
                  ? 'Confirm access in the terminal that started Agent Space.'
                  : 'Opening your inbox…'}
              </p>
            </>
          )}
        </div>
      </main>
    );
  return (
    <AppContext.Provider value={{ d, modal, go, act, notify, practice, busy, connection }}>
      {!d.initialized ? (
        <Home link={newLink} />
      ) : !d.demo && !Object.values(d.contacts).some((c) => !c.blocked) && !Object.keys(d.lanes).length ? (
        <FirstFriend />
      ) : (
        <InboxScreen
          {...{
            page,
            change,
            menu,
            setMenu,
            filter,
            setFilter,
            selected,
            setSelected,
            pane,
            setPane,
            approval,
          }}
        />
      )}
      {dialog && (
        <Dialogs dialog={dialog} key={dialog.kind === 'invite' ? dialog.link || 'invite' : dialog.kind} />
      )}
      {(message || problem) && (
        <div className="toast" role="status">
          {problem || message}
        </div>
      )}
    </AppContext.Provider>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
