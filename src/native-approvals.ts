import type { Companion } from './companion.ts';
import type { Lane, Task } from './model.ts';
import { hash } from './identity.ts';
import { looksPrivate } from './protocol.ts';
import { needsSharingReview } from './disclosure.ts';
import { automatic } from './trust.ts';

export type ApprovalNotice = {
  id: string;
  lane: string;
  task: string;
  sender: string;
  audience: number;
  preview: string;
  build?: true;
  account?: true;
};
type Frame =
  | { kind: 'approvals'; enabled: boolean; entries: ApprovalNotice[] }
  | { kind: 'approvalFailed'; id: string };

// Only send a bounded preview to Notification Center. Never use an arbitrary
// conversation title or a group member's claim about another member's name.
function preview(t: Task, me: string) {
  const step = t.request.steps?.[t.request.targets.indexOf(me)];
  const value = [t.request.project, step, t.request.body]
    .filter(Boolean)
    .join(' · ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (looksPrivate(value) || needsSharingReview(value) || /(?:https?:\/\/|\p{Cf})/iu.test(value))
    return 'Open Agent Space to read the request.';
  const letters = Array.from(value);
  return letters.length <= 140 ? value : letters.slice(0, 139).join('').trimEnd() + '…';
}

// Connected to the app's inherited pipes, never the relay, a URL or the agent socket.
// The Mac returns only an identifier. It cannot choose a grant, target or limits.
export class NativeApprovals {
  private app: Companion;
  private emit: (frame: Frame) => void;
  private active = false;
  private practice = false;
  private previous = '';
  private current = new Map<string, ApprovalNotice>();
  private deciding = new Set<string>();

  constructor(app: Companion, emit: (frame: Frame) => void) {
    this.app = app;
    this.emit = emit;
  }

  start() {
    if (this.active || this.app.demo) return;
    this.active = true;
    this.app.events.on('changed', this.sync);
    this.sync();
  }
  close() {
    this.active = false;
    this.app.events.off('changed', this.sync);
    this.current.clear();
    this.previous = '';
  }
  setPractice(active: boolean) {
    this.practice = active;
    this.sync();
  }
  private get enabled() {
    const { data: s, closed, demo, executor } = this.app;
    return (
      this.active &&
      !this.practice &&
      !closed &&
      !demo &&
      !!executor.runner.direct &&
      s.initialized &&
      !s.paused &&
      (s.approvalAlerts ?? s.badges ?? true) &&
      Object.values(s.contacts).some((c) => c.confirmed && !c.blocked)
    );
  }

  private notice(l: Lane, t: Task): ApprovalNotice | undefined {
    const s = this.app.data,
      c = s.contacts[t.from],
      p = t.progress[s.me];
    if (
      l.closed ||
      l.archived ||
      t.cancelled ||
      (t.buildApproval || t.accountApproval ? !t.grant : !!t.grant) ||
      t.from === s.me ||
      p?.state !== 'waiting' ||
      !c?.confirmed ||
      c.blocked ||
      !t.request.targets.includes(s.me) ||
      !l.spec.members.some((m) => m.key === t.from) ||
      !l.spec.members.some((m) => m.key === s.me) ||
      automatic(s, l, t, this.app.store.dir)
    )
      return;
    const lane = l.spec.id,
      task = t.id;
    return {
      id: hash(
        JSON.stringify([
          s.me,
          lane,
          l.spec.signature,
          task,
          t.from,
          c.confirmed,
          t.receivedRev,
          p.seq,
          t.request,
          ...(t.buildApproval ? ['build', t.grant] : []),
          ...(t.accountApproval ? ['account', t.grant] : []),
        ]),
      ),
      lane,
      task,
      sender: needsSharingReview(c.name) ? 'A friend' : c.name.replace(/\s+/gu, ' '),
      audience: l.spec.members.length,
      preview: preview(t, s.me),
      ...(t.buildApproval && { build: true as const }),
      ...(t.accountApproval && { account: true as const }),
    };
  }

  private sync = () => {
    if (!this.active) return;
    const enabled = this.enabled;
    const entries: ApprovalNotice[] = [];
    if (enabled)
      for (const l of Object.values(this.app.data.lanes)) {
        for (const t of Object.values(l.tasks)) {
          const entry = this.notice(l, t);
          if (entry) entries.push(entry);
        }
      }
    const key = JSON.stringify([enabled, ...entries.map((e) => e.id)]);
    if (key === this.previous) return;
    this.previous = key;
    this.current = new Map(entries.map((entry) => [entry.id, this.current.get(entry.id) ?? entry]));
    this.emit({ kind: 'approvals', enabled, entries });
  };

  async allowOnce(id: string) {
    const original = this.current.get(id);
    if (!original || this.deciding.has(id)) return;
    const { lane, task } = original;
    const valid = () => {
      const l = this.app.data.lanes[lane],
        t = l?.tasks[task];
      return this.enabled && this.current.get(id) === original && !!t && this.notice(l, t)?.id === id;
    };
    if (!valid()) return;
    this.deciding.add(id);
    try {
      const s = this.app.data;
      const limits = { ...s.limits, weekly: s.contacts[s.lanes[lane].tasks[task].from].limit };
      // Recheck the exact request after the asynchronous account check. The
      // ordinary one-time path owns authorization, review policy and accounting.
      const choice = original.account
        ? {
            accountFor: s.lanes[lane].tasks[task].grant,
            seq: s.lanes[lane].tasks[task].progress[s.me].seq,
            scope: 'once',
          }
        : original.build
          ? { buildFor: s.lanes[lane].tasks[task].grant, scope: 'once' }
          : { limits };
      await this.app.allowAgent({ op: 'allowAgent', lane, task, ...choice }, valid);
    } catch {
      if (valid()) this.emit({ kind: 'approvalFailed', id });
    } finally {
      this.deciding.delete(id);
    }
  }
}
