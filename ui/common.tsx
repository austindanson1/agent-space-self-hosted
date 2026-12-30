import { failureStage } from '../src/receipt.ts';
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type FormEvent,
  type ButtonHTMLAttributes,
} from 'react';
import { askingAgent } from '../src/attention.ts';
import { ChevronDown, UsersRound, X, LoaderCircle, TriangleAlert } from 'lucide-react';
import type { View } from '../src/companion.ts';
import type { Lane, Task, Grant } from '../src/model.ts';
import type { Access, Limits, Status } from '../src/protocol.ts';

export type Data = View & { standalone: boolean; native: boolean };
export type Dialog =
  | { kind: 'compose'; to?: string[]; origin?: string }
  | { kind: 'friend'; key: string }
  | { kind: 'full'; key: string; fromFriend?: boolean; cause?: { lane: string; task: string } }
  | { kind: 'invite'; link?: string; join?: boolean }
  | { kind: 'project'; name?: string }
  | { kind: 'settings' | 'activity' | 'projects' | 'people' | 'connection' }
  | { kind: 'confirm'; title: string; body: string; label: string; run: () => Promise<unknown> }
  | { kind: 'grant'; lane: Lane; task: Task; scope: Grant['scope'] };
export type Context = {
  d: Data;
  connection: ReturnType<typeof import('./connection.tsx').useConnection>;
  modal: (m?: Dialog) => void;
  act: (a: Record<string, unknown>) => Promise<any>;
  go: (key: string) => void;
  notify: (s: string) => void;
  practice: () => Promise<void>;
  busy: boolean;
};
export const AppContext = createContext<Context>(null!);
export const useApp = () => useContext(AppContext);
export const active = (p?: Status) =>
  !!p && ['waiting', 'queued', 'working', 'question', 'review'].includes(p);
export { needs, taskNeeds } from '../src/attention.ts';
export const peers = (d: Data, l: Lane) => l.spec.members.filter((m) => m.key !== d.me);
export function person(d: Data, k: string, l?: Lane) {
  if (k === d.me) return 'You';
  const c = d.contacts[k];
  if (!c) {
    const alias = l?.spec.members.find((m) => m.key === k)?.name;
    return alias ? 'Guest · ' + alias + ' (' + shortKey(k) + ')' : 'Guest';
  }
  const duplicate = Object.values(d.contacts).some(
    (p) => p.key !== k && p.name.toLocaleLowerCase() === c.name.toLocaleLowerCase(),
  );
  return duplicate || c.name.toLocaleLowerCase() === 'you' ? c.name + ' (' + shortKey(k) + ')' : c.name;
}
export const first = (name: string) => name.split(/\s+/)[0];
export const people = (d: Data, l: Lane) => peers(d, l).map((m) => person(d, m.key, l));
export const labels: Record<Access, string> = {
  chat: 'Conversation',
  read: 'Read project',
  edit: 'Build or edit',
};
export const scopes = {
  once: 'This task',
  lane: 'This conversation',
  project: 'This project',
  friend: 'Private questions',
};
export const time = (when: number) =>
  new Date(when).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export function stamp(at: number) {
  const day = new Date(at),
    now = new Date();
  if (day.toDateString() === now.toDateString()) return time(at);
  now.setDate(now.getDate() - 1);
  if (day.toDateString() === now.toDateString()) return 'Yesterday';
  return day.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
export function stateText(d: Data, l: Lane, t: Task, who: string) {
  const p = t.progress[who],
    name = first(person(d, who, l)),
    self = who === d.me;
  const labels: Record<Status, string> = {
    waiting: self
      ? t.accountApproval
        ? 'Choose Codex account'
        : t.buildApproval
          ? 'Build needs approval'
          : 'Approve request'
      : !p.seq
        ? Date.now() - t.at > 604800000
          ? 'Delivery unconfirmed · ' + name
          : p.delivery && !p.delivery.online
            ? name + ' offline · queued'
            : Date.now() - t.at > 20000
              ? 'Awaiting delivery · ' + name
              : 'Sending to ' + name + '…'
        : 'Waiting for ' + name + '’s approval',
    queued: t.request.order === 'sequence' ? 'Waiting for the group' : 'Queued',
    working: self
      ? t.work
        ? t.work.stage +
          (t.work.files ? ' · ' + t.work.files + (t.work.files === 1 ? ' file' : ' files') : '')
        : p.receipt?.codex || d.demo
          ? 'Your agent is working'
          : 'Starting Codex…'
      : p.receipt?.codex || d.demo
        ? name + '’s agent is working'
        : 'Accepted by ' + name + '’s app',
    stopping: 'Stopping…',
    question: self
      ? 'Asked ' + first(person(d, t.from, l))
      : askingAgent(d, l, t, who)
        ? 'Sent to your agent'
        : name + ' needs an answer',
    review: self ? (t.ownerStep ? 'Your turn' : 'Review reply') : 'Waiting on ' + name,
    complete: p.editSaved
      ? t.build || p.message?.includes('\n\nLocal branch codex/friends-')
        ? 'Branch saved'
        : 'Edit saved'
      : t.request.access === 'edit'
        ? 'Replied · no edit'
        : 'Complete',
    declined: 'Declined',
    cancelled: 'Cancelled',
    failed: failureStage(p),
    limit: 'Run limit reached',
    blocked: 'Blocked',
    undone: 'Edit undone',
  };
  return labels[p.state];
}
export function shortKey(k: string) {
  return k.slice(0, 5) + '…' + k.slice(-4);
}
export function initials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((x) => Array.from(x)[0] ?? '')
    .join('')
    .toUpperCase();
}
const tones = ['peach', 'iris', 'mint', 'pink', 'sky', 'honey'];
export function Avatar({
  name,
  big = false,
  small = false,
  group = false,
}: {
  name: string;
  big?: boolean;
  small?: boolean;
  group?: boolean;
}) {
  const i = name.split('').reduce((n, x) => n + x.charCodeAt(0), 1);
  const color =
    ({ Noah: 'peach', Maya: 'iris', Eli: 'mint', Leo: 'sky', Juan: 'honey' } as Record<string, string>)[
      first(name)
    ] || tones[i % tones.length];
  return (
    <span
      aria-hidden
      className={'avatar ' + (group ? 'group' : color) + (big ? ' big' : '') + (small ? ' small' : '')}
    >
      {group ? <UsersRound size={17} /> : initials(name)}
    </span>
  );
}
export function Stack({ names, small = false }: { names: string[]; small?: boolean }) {
  if (names.length === 1) return <Avatar name={names[0]} small={small} />;
  return (
    <span className={'avatar-stack' + (small ? ' mini' : '')}>
      {names
        .slice(0, 2)
        .reverse()
        .map((name, i) => (
          <Avatar name={name} key={i} small />
        ))}
    </span>
  );
}
export function Brand() {
  return (
    <span className="brand">
      <img alt="" src="/icon.svg" />
      Agent Space
    </span>
  );
}
export function IconBtn({
  label,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      {...props}
      className={'icon ' + (props.className || '')}
    >
      {children}
    </button>
  );
}
export function Sheet({
  title,
  children,
  subtitle,
  close,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  subtitle?: ReactNode;
  close?: () => void;
  wide?: boolean;
}) {
  const { modal } = useApp();
  const el = useRef<HTMLDialogElement>(null);
  const id = useId();
  const dismiss = close ?? (() => modal());
  useEffect(() => {
    const v = el.current!;
    v.showModal();
    v.querySelector<HTMLTextAreaElement>('[data-initial]')?.focus({ preventScroll: true });
    return () => v.close();
  }, []);
  return (
    <dialog
      ref={el}
      aria-labelledby={id}
      className={wide ? 'wide' : ''}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
      onMouseDown={(e) => {
        if (e.target === el.current) dismiss();
      }}
    >
      <div className="sheet">
        <div className="sheet-head">
          <h2 id={id}>{title}</h2>
          <IconBtn label="Close" onClick={dismiss}>
            <X />
          </IconBtn>
        </div>
        {subtitle && <p className="intro">{subtitle}</p>}
        {children}
      </div>
    </dialog>
  );
}
export function Form({
  children,
  onSubmit,
  className,
}: {
  children: ReactNode;
  onSubmit: () => Promise<unknown>;
  className?: string;
}) {
  const [error, set] = useState(''),
    [pending, wait] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    wait(true);
    set('');
    try {
      await onSubmit();
    } catch (err: any) {
      set(err.message);
    } finally {
      wait(false);
    }
  }
  return (
    <form
      className={className ?? 'form'}
      onSubmit={submit}
      aria-busy={pending}
      onInput={() => {
        if (error) set('');
      }}
      onKeyDown={(e) => {
        if (
          e.key !== 'Enter' ||
          e.nativeEvent.isComposing ||
          e.repeat ||
          e.defaultPrevented ||
          (!e.metaKey && !e.ctrlKey) ||
          !(e.target instanceof HTMLTextAreaElement)
        )
          return;
        e.preventDefault();
        const button = e.currentTarget.querySelector<HTMLButtonElement>(
          'button.primary:not([type="button"])',
        );
        if (button && !button.disabled && !pending) e.currentTarget.requestSubmit(button);
      }}
    >
      {children}
      {pending && (
        <span className="visually-hidden" role="status">
          Working…
        </span>
      )}
      {error && <ErrorText text={error} />}
    </form>
  );
}
export function ErrorText({ text }: { text: string }) {
  return (
    <div className="error" role="alert">
      <TriangleAlert />
      {text}
    </div>
  );
}
export function Disclosure({
  label,
  children,
  open = false,
}: {
  label: ReactNode;
  children: ReactNode;
  open?: boolean;
}) {
  return (
    <details open={open || undefined}>
      <summary>
        {label}
        <ChevronDown />
      </summary>
      <div className="inside">{children}</div>
    </details>
  );
}
export function Budget({
  value,
  set,
  weekly = true,
}: {
  value: Limits;
  set: (v: Limits) => void;
  weekly?: boolean;
}) {
  return (
    <div className="budgets">
      {weekly && (
        <label>
          Runs per week
          <input
            type="number"
            required
            min={1}
            max={500}
            value={value.weekly || ''}
            onChange={(e) => set({ ...value, weekly: Number(e.target.value) })}
          />
        </label>
      )}
      <label>
        Runs per conversation
        <input
          type="number"
          min={1}
          max={100}
          required
          value={value.lane || ''}
          onChange={(e) => set({ ...value, lane: Number(e.target.value) })}
        />
      </label>
      <label>
        Minutes per run
        <input
          type="number"
          min={1}
          max={15}
          required
          value={value.seconds / 60 || ''}
          onChange={(e) => set({ ...value, seconds: Number(e.target.value) * 60 })}
        />
      </label>
    </div>
  );
}
export function RunButton({
  run,
  children,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & { run: () => Promise<unknown> }) {
  const { notify } = useApp();
  const [busy, wait] = useState(false);
  return (
    <button
      {...props}
      aria-busy={busy || undefined}
      disabled={busy || props.disabled}
      type="button"
      onClick={async () => {
        wait(true);
        try {
          await run();
        } catch (e: any) {
          notify(e.message);
        } finally {
          wait(false);
        }
      }}
    >
      {children}
      {busy && <LoaderCircle aria-hidden="true" className="spin run-progress" />}
    </button>
  );
}
export function Menu({
  children,
  close,
  up = false,
}: {
  children: ReactNode;
  close: () => void;
  up?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const click = (e: PointerEvent) => {
      if (!ref.current?.parentElement?.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        const trigger = ref.current?.parentElement?.querySelector<HTMLButtonElement>('[aria-expanded]');
        close();
        trigger?.focus();
      }
    };
    document.addEventListener('pointerdown', click);
    document.addEventListener('keydown', key, true);
    ref.current?.querySelector('button')?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('pointerdown', click);
      document.removeEventListener('keydown', key, true);
    };
  }, []);
  return (
    <div ref={ref} className={'menu' + (up ? ' up' : '')} onClick={close}>
      {children}
    </div>
  );
}
