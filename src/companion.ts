import { boundaryNotice, restrictedAction } from './delegation.ts';
import { macTemplate } from './mac-template.ts';
import { canUseIPhone } from './iphone.ts';
import { canUseTerminal } from './terminal.ts';
import { sameProject } from './project-name.ts';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Store, audit } from './store.ts';
import { Connection } from './transport.ts';
import { BuildChecks } from './build-check.ts';
import { Executor } from './executor.ts';
import {
  WEEK,
  promptLifetime,
  grantForm,
  limits,
  person,
  projectName,
  id,
  request,
  text,
  PK,
  assert,
  publicText,
  terminal,
  validateRelay,
  weekStart,
  type LaneEvent,
  type Person,
  type Packet,
} from './protocol.ts';
import { hash, unseal, pairingCode, token, parseInvite, inviteURL, newLane } from './identity.ts';
import {
  append,
  broadcast,
  recordAnswerOrigin,
  receive,
  missingParent,
  send,
  progress,
  stopLane,
  blockContact,
  invalidate,
  newConversation,
} from './events.ts';
import {
  active,
  approvedAccount,
  grant,
  lookup,
  nextTurn,
  revoke,
  runCount,
  directScope,
} from './policy.ts';
import { bindFile, checkEditPath } from './files.ts';
import { bindRepo, buildDiff, startBuild } from './repository.ts';
import { autoAssign, enableFull, fullAccess, revokeFull } from './trust.ts';
import type { State, Runner } from './model.ts';
import { routeReply } from './reply-route.ts';

const task = { lane: id, task: id };
const write = z.strictObject({
  op: z.literal('send'),
  submission: z.string().min(8).max(100).optional(),
  lane: id.optional(),
  recipients: z.array(PK).max(7).default([]),
  title: z.string().trim().min(1).max(88).optional(),
  data: z.discriminatedUnion('type', [
    request,
    z.strictObject({ type: z.literal('note'), body: text, agent: z.literal(true).optional() }),
  ]),
});
export const action = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('setup'),
    name: person.shape.name,
    relay: z.string().max(300),
    limits,
    badges: z.boolean().optional(),
    approvalAlerts: z.boolean().optional(),
  }),
  z.strictObject({ op: z.literal('pause'), paused: z.boolean() }),
  z.strictObject({ op: z.literal('invite') }),
  z.strictObject({
    op: z.literal('claim'),
    link: z.string().max(1600),
    lookup: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  }),
  z.strictObject({ op: z.literal('pair'), id: z.string().regex(/^[\w-]{32}$/), accept: z.boolean() }),
  z.strictObject({ op: z.literal('withdraw'), id: z.string().regex(/^[\w-]{32}$/) }),
  z.strictObject({ op: z.literal('friend'), key: PK, limit: z.int().min(1).max(500) }),
  z.strictObject({ op: z.literal('remove'), key: PK }),
  z.strictObject({ op: z.literal('revokeFull'), key: PK, record: id }),
  z.strictObject({
    op: z.literal('project'),
    name: projectName.min(1),
    repo: z.string().max(1024).optional(),
    source: z.string().max(1024).optional(),
    target: z.string().max(1024).optional(),
  }),
  z.strictObject({ op: z.literal('removeProject'), id }),
  z.strictObject({ op: z.literal('checkProject'), id, version: id }),
  z.strictObject({ op: z.literal('buildDiff'), ...task }),
  write,
  write.extend({ op: z.literal('separate') }),
  z.strictObject({
    op: z.literal('mark'),
    lane: id,
    seen: z.object({ updated: z.number(), unread: z.number() }).optional(),
  }),
  z.strictObject({ op: z.literal('archive'), lane: id, value: z.boolean() }),
  z.strictObject({ op: z.literal('close'), lane: id }),
  z.strictObject({ op: z.literal('approve'), ...task, grant: grantForm }),
  z.strictObject({
    op: z.literal('continueLocal'),
    ...task,
    seq: z.int().positive(),
    hint: z.string().trim().max(600).optional(),
  }),
  z.strictObject({ op: z.literal('decline'), ...task }),
  z.strictObject({ op: z.literal('cancel'), ...task }),
  z.strictObject({
    op: z.literal('answer'),
    ...task,
    target: PK,
    seq: z.int().min(1),
    body: text,
    agent: z.literal(true).optional(),
  }),
  z.strictObject({ op: z.literal('reply'), ...task, body: text }),
  z.strictObject({ op: z.literal('release'), ...task, body: text }),
  z.strictObject({ op: z.literal('undo'), change: id }),
  z.strictObject({ op: z.literal('revoke'), grant: id }),
]);
export type Action = z.infer<typeof action>;

function removeProject(s: State, k: Store['keys'], pid: string) {
  const p = s.projects[pid];
  assert(p, 'No such project.');
  for (const g of Object.values(s.grants)) if (!g.revoked && g.version === p.version) revoke(s, k, g.id);
  for (const r of Object.values(s.trust ?? {}))
    if (!r.revoked && r.versions.includes(p.version)) {
      r.versions = r.versions.filter((v) => v !== p.version);
      r.editVersions = (r.editVersions ?? []).filter((v) => v !== p.version);
      if (r.macs) delete r.macs[p.version];
      if (r.terminals) delete r.terminals[p.version];
      if (r.simulatorVersions) r.simulatorVersions = r.simulatorVersions.filter((v) => v !== p.version);
      if (r.patchVersions) r.patchVersions = r.patchVersions.filter((v) => v !== p.version);
      audit(s, s.me, 'Project removed from full access', r.id, p.name);
    }
  delete s.projects[pid];
  audit(s, s.me, 'Project disconnected', p.id);
}
export function member(s: State, key: string): Person {
  const c = s.contacts[key];
  assert(key === s.me || (c && !c.blocked), 'Choose a confirmed friend.');
  return { key, name: key === s.me ? s.name : c.name };
}
export function titleFor(body: string) {
  const first = body
    .trim()
    .split(/\n|(?<=[?!])\s+/u)[0]
    .replace(/\s+/g, ' ')
    .trim();
  const letters = Array.from(first);
  if (letters.length <= 58 && first.length <= 88) return first || 'New conversation';
  const prefix = letters.slice(0, 55);
  while (prefix.join('').length > 87) prefix.pop();
  const head = prefix.join('');
  const stop = head.lastIndexOf(' ');
  return (stop >= 34 ? head.slice(0, stop) : head).trimEnd() + '…';
}
export function sendMessage(s: State, k: Store['keys'], a: z.infer<typeof write>) {
  const data = a.data;
  publicText(data.body);
  const label = a.submission ? hash(a.submission) : '';
  const fingerprint = hash(JSON.stringify(a));
  if (label && s.submissions?.[label]) {
    const saved = s.submissions[label];
    assert(saved.fingerprint === fingerprint, 'This submission ID was already used for another request.');
    return { lane: saved.lane, message: saved.message };
  }
  const fields = [
    data.body,
    a.title ?? '',
    ...(data.type === 'request' ? [data.project, ...(data.steps ?? [])] : []),
  ];
  assert(!fields.some(restrictedAction), boundaryNotice);
  let lane = a.lane ? s.lanes[a.lane] : undefined;
  if (!lane) {
    assert(!a.lane && a.recipients.length, 'Choose a recipient.');
    const members = [member(s, s.me), ...a.recipients.map((key) => member(s, key))];
    const title = publicText(a.title ?? titleFor(data.body));
    lane = newConversation(s, newLane(k, randomUUID(), title, members));
  }
  if (data.type === 'request') for (const key of data.targets) member(s, key);
  const mid = broadcast(s, k, lane, data);
  append(s, lane, s.me, mid, data);
  lane.unread = 0;
  lane.archived = false;
  if (label) (s.submissions ??= {})[label] = { fingerprint, lane: lane.spec.id, message: mid };
  return { lane: lane.spec.id, message: mid };
}

// An older client could send a question intended for the owner to the coworker.
// Permit an explicit local correction only for the last bound, unanswered turn.
// The shared message stays in history. Nothing runs as a result of upgrading.
function localStep(s: State, id: string) {
  const lane = s.lanes[id],
    binding = s.localThreads?.[id];
  if (!lane || !binding || lane.closed) return;
  const taskId = binding.awaiting ?? s.runs.findLast((r) => r.lane === id && r.started)?.task;
  const task = taskId && lane.tasks[taskId];
  if (!task || task.cancelled) return;
  const p = task.progress[s.me];
  if (binding.awaiting) {
    if (task.ownerStep !== 'owner_action' || p?.state !== 'review') return;
  } else {
    if (p?.state !== 'question' || !p.message || lane.spec.members.length !== 2) return;
    const sender = s.contacts[task.from]?.name;
    if (
      !sender ||
      routeReply({ message: p.message, next: 'requester' }, { ownerName: s.name, sender }).next !==
        'owner_action'
    )
      return;
  }
  const grant = s.grants[task.grant ?? ''];
  if (!grant?.direct || grant.revoked || binding.scope !== directScope(s, id, grant).scope) return;
  return { lane, task, grant };
}

export class Companion {
  store: Store;
  link: Connection;
  executor: Executor;
  readonly buildChecks = new BuildChecks(this);
  events = new EventEmitter();
  closed = false;
  scheduled = false;
  demo = false;
  get data() {
    return this.store.data;
  }
  constructor(dir: string, relay: string, name: string, runner: Runner) {
    this.store = new Store(dir, relay ? validateRelay(relay) : '', name);
    this.executor = new Executor(this.store, runner);
    this.link = new Connection(this.store, (from, mid, box) => this.incoming(from, mid, box));
    this.link.notify = () => {
      this.events.emit('changed');
    };
    this.events.setMaxListeners(128);
    this.executor.recover();
    this.store.changed = () => this.schedule();
  }
  start() {
    this.drainDeferred();
    if (this.data.initialized) this.link.start();
    this.schedule();
  }
  schedule() {
    if (this.scheduled || this.closed) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (this.closed) return;
      this.events.emit('changed');
      this.link.flush();
      this.executor.pump();
    });
  }
  incoming(from: string, mid: string, box: string, retry = false) {
    let p: Packet;
    if (this.data.received[from + ':' + mid]) return true;
    try {
      p = unseal(this.store.keys, from, mid, box);
      if (p.data.kind === 'buildCheck' || p.data.kind === 'buildResult') {
        this.buildChecks.receive(from, mid, p.at, p.data);
        return true;
      }
      // A claim and its cancellation can arrive out of order. Wait for the
      // claim so a different device with a forwarded link cannot cancel it.
      let lane: string | undefined;
      if (p.data.kind === 'event' && missingParent(this.data, p)) lane = p.data.lane.id;
      if (p.data.kind === 'deny' && this.data.invitations[p.data.nonce]?.expires > Date.now())
        lane = 'pair:' + p.data.nonce;
      if (lane) {
        if (retry) return false;
        this.store.write((s) => {
          const items = (s.deferred ?? []).filter((d) => d.at >= Date.now() - WEEK);
          if (items.length < 64 && !items.some((d) => d.from === from && d.id === mid))
            items.push({ from, id: mid, box, lane, at: p.at });
          s.deferred = items;
        });
        return false;
      }
    } catch {
      return true;
    }
    try {
      this.store.write((s) =>
        receive(s, this.store.keys, p, (state, keys, lane, task) =>
          autoAssign(state, keys, lane, task, this.store.dir),
        ),
      );
    } catch (e: any) {
      if (
        e?.code?.includes('SQLITE') ||
        e?.message?.startsWith('Another companion') ||
        e?.message?.includes('backlog')
      )
        throw e;
      // Malformed or unauthorised envelopes are discarded before a model ever sees them.
      return true;
    }
    if (!retry && p.data.kind === 'event') this.drainDeferred(p.data.lane.id);
    if (!retry && p.data.kind === 'hello') this.drainDeferred('pair:' + p.data.nonce);
    return true;
  }
  drainDeferred(lane?: string) {
    for (;;) {
      const ready = this.data.deferred?.find(
        (x) =>
          x.at < Date.now() - WEEK ||
          ((!lane || x.lane === lane) && this.incoming(x.from, x.id, x.box, true)),
      );
      if (!ready) return;
      this.store.write((s) => {
        s.deferred = s.deferred!.filter((x) => x.from !== ready.from || x.id !== ready.id);
      });
    }
  }
  async allowAgent(raw: unknown, stillCurrent: (identity: string) => boolean = () => true) {
    const base = { op: z.literal('allowAgent'), ...task };
    const a = z
      .union([
        z.strictObject({ ...base, limits }),
        z.strictObject({ ...base, buildFor: id, scope: z.enum(['once', 'remember']) }),
        z.strictObject({
          ...base,
          accountFor: id,
          seq: z.int().positive(),
          scope: z.enum(['once', 'remember']),
        }),
      ])
      .parse(raw);
    const direct = this.executor.runner.direct;
    const choice = 'buildFor' in a ? await direct?.inspect?.() : undefined;
    assert(
      !('buildFor' in a) || choice?.workspaceAvailable,
      'Workspace writes aren’t available with these Codex settings.',
    );
    const identity = choice?.identity ?? (await direct?.account());
    assert(identity && !this.closed && stillCurrent(identity), 'Check your Codex sign-in and try again.');
    return this.store.write((s) => {
      assert(!s.paused && s.initialized, 'Resume your agent first.');
      const { l, t } = lookup(s, a.lane, a.task);
      if ('accountFor' in a) {
        const p = t.progress[s.me];
        assert(
          t.accountApproval && p?.state === 'waiting' && p.seq === a.seq && t.grant === a.accountFor,
          'This account request has changed.',
        );
        const g = active(s, l, t);
        const rule = g.trust ? s.trust?.[g.trust] : undefined;
        const key = hash(s.me + ':' + identity);
        assert(
          rule?.direct &&
            g.direct &&
            g.pendingAccountKey &&
            !g.build &&
            !t.ownerStep &&
            !s.runs.some((r) => r.task === t.id && r.lane === a.lane && r.started),
          'Check this friend’s access.',
        );
        // A stale sheet or notification must never enroll a third sign-in.
        // Switching back to an already approved account is always an option.
        const known = approvedAccount(rule, key);
        assert(
          known || key === g.pendingAccountKey,
          'Codex switched again. Return to the previous or an approved account.',
        );
        if (!known && a.scope === 'remember') {
          (rule.approvedAccounts ??= []).push({ key, sinceRev: s.rev + 1 });
          audit(
            s,
            s.me,
            'Codex account added for future private requests',
            rule.id,
            s.contacts[t.from].name,
          );
        }
        g.accountKey = key;
        g.accountChoice = a.scope;
        delete g.pendingAccountKey;
        progress(s, this.store.keys, l, t, 'queued');
        audit(s, s.me, 'Codex account approved for this request', t.id, g.id);
        l.unread = 0;
        return { id: g.id };
      }
      if ('buildFor' in a) {
        assert(
          t.buildApproval && t.progress[s.me]?.state === 'waiting' && t.grant === a.buildFor,
          'This build request has changed.',
        );
        const g = active(s, l, t);
        const rule = g.trust ? s.trust?.[g.trust] : undefined;
        assert(
          rule?.direct &&
            g.direct &&
            !g.build &&
            !directScope(s, a.lane, g).workFolder &&
            g.accountKey === hash(s.me + ':' + identity),
          'Check your Codex account and this friend’s access.',
        );
        if (a.scope === 'remember') {
          assert(
            g.accountChoice !== 'once' && g.accountKey && approvedAccount(rule, g.accountKey),
            'Builds on a one-time account can only run once.',
          );
          assert(!rule.workFolder, 'Build access already changed.');
          // Extend only future private requests. Changing the general Full
          // access settings would cancel unrelated work and unsent replies.
          rule.workFolder = true;
          rule.workFolderAfter = s.rev + 1;
          audit(s, s.me, 'Builds enabled for future private requests', rule.id, s.contacts[t.from].name);
        }
        g.build = a.scope;
        progress(s, this.store.keys, l, t, 'queued');
        audit(s, s.me, 'Build allowed', t.id, g.id);
        l.unread = 0;
        return { id: g.id };
      }
      const g = grant(
        s,
        l,
        t,
        { scope: 'once', autoShare: l.spec.members.length === 2, limits: a.limits },
        true,
      );
      g.accountKey = hash(s.me + ':' + identity);
      t.grant = g.id;
      progress(s, this.store.keys, l, t, 'queued');
      l.unread = 0;
      return { id: g.id };
    });
  }
  async allowFull(raw: unknown, stillCurrent: (identity?: string) => boolean = () => true) {
    const a = fullAccess.parse(raw);
    const runner = this.executor.runner;
    // Only this local owner operation can select the built-in workspace
    // profile. Recheck eligibility at approval and again on actual dispatch.
    const choice = a.direct && a.workFolder ? await runner.direct?.inspect?.() : undefined;
    assert(
      !a.workFolder || (a.direct && choice?.workspaceAvailable),
      'Workspace writes aren’t available with these Codex settings.',
    );
    const identity = a.direct
      ? (choice?.identity ?? (await runner.direct?.account()))
      : runner.checksAccount
        ? await runner.account?.()
        : undefined;
    assert((!a.direct && !runner.checksAccount) || identity, 'Check your Codex sign-in first.');
    assert(!this.closed && stillCurrent(identity), 'This device changed. Review full access again.');
    return this.store.write((s) => enableFull(s, this.store.keys, a, identity, this.store.dir));
  }
  act(raw: unknown): any {
    const a = action.parse(raw),
      k = this.store.keys;
    if (a.op === 'setup') {
      const addr = validateRelay(a.relay);
      publicText(a.name);
      assert(!this.demo || addr === this.data.relay, 'Practice profiles use only their private relay.');
      const reconnect = !this.data.initialized || this.data.relay !== addr;
      this.store.write((s) => {
        if (addr !== s.relay) {
          assert(
            !Object.values(s.contacts).some((c) => !c.blocked) &&
              !s.outbox.length &&
              !Object.keys(s.pending).length,
            'Remove active connections before changing relay.',
          );
          s.invitations = {};
        }
        s.name = a.name;
        s.relay = addr;
        s.limits = a.limits;
        if (a.badges !== undefined) s.badges = a.badges;
        if (a.approvalAlerts !== undefined) s.approvalAlerts = a.approvalAlerts;
        s.initialized = true;
        audit(s, s.me, 'Profile updated', s.me);
      });
      if (reconnect) this.link.switch();
      return {};
    }
    assert(this.data.initialized, 'Set up this device first.');
    if (a.op === 'checkProject') {
      const project = this.data.projects[a.id];
      assert(project?.version === a.version && project.repo, 'Open the current Git project.');
      try {
        startBuild(project.repo);
      } catch {
        throw Error(
          'Check the Git folder and branch. Reconnect using the folder picker if access has changed.',
        );
      }
      return { base: project.repo.base };
    }
    if (a.op === 'buildDiff') {
      const { t } = lookup(this.data, a.lane, a.task);
      const b = t.build;
      const repo = b && this.data.projects[b.project]?.repo;
      assert(
        b && repo && ['saved', 'proposed'].includes(b.phase),
        'Open the project locally to inspect it.',
      );
      return { diff: buildDiff(repo, b) };
    }
    if (a.op === 'release') {
      this.executor.release(a.lane, a.task, a.body);
      return {};
    }
    if (a.op === 'undo') {
      this.executor.undo(a.change);
      return {};
    }
    return this.store.write((s) => {
      const now = Date.now();
      for (const [n, i] of Object.entries(s.invitations)) if (i.expires < now) delete s.invitations[n];
      for (const [n, i] of Object.entries(s.pending)) if (i.invite.expires < now) delete s.pending[n];
      switch (a.op) {
        case 'pause': {
          s.paused = a.paused;
          if (a.paused)
            for (const l of Object.values(s.lanes))
              for (const t of Object.values(l.tasks)) {
                if (['queued', 'working'].includes(t.progress[s.me]?.state)) {
                  invalidate(s, t);
                  progress(s, k, l, t, t.progress[s.me].state === 'working' ? 'stopping' : 'cancelled');
                }
              }
          audit(s, s.me, a.paused ? 'Agent paused' : 'Agent resumed', s.me);
          break;
        }
        case 'invite': {
          assert(Object.keys(s.invitations).length < 16, 'Revoke an unused invitation first.');
          const nonce = token(24);
          const i = (s.invitations[nonce] = {
            v: 1,
            from: member(s, s.me),
            nonce,
            expires: now + 15 * 60000,
            relay: s.relay,
          });
          audit(s, s.me, 'Invitation created', s.me);
          return { link: inviteURL(i), expires: i.expires, id: nonce };
        }
        case 'withdraw': {
          assert(s.invitations[a.id] || s.pending[a.id], 'Invitation expired.');
          const pair = s.pending[a.id];
          if (pair) send(s, k, pair.other.key, { kind: 'deny', nonce: a.id });
          delete s.invitations[a.id];
          delete s.pending[a.id];
          audit(s, s.me, 'Invitation withdrawn', s.me);
          break;
        }
        case 'claim': {
          const invite = parseInvite(a.link);
          const { from, nonce } = invite;
          publicText(from.name);
          assert(
            from.key !== s.me && invite.expires > now && invite.expires <= now + promptLifetime + 5 * 60000,
            'Invitation expired or belongs to this device.',
          );
          assert(
            invite.relay === s.relay,
            'This invitation uses another relay. Verify it with the sender before setting up a separate profile.',
          );
          assert(!s.contacts[from.key] && !s.pending[nonce], 'This connection is already known.');
          const code = pairingCode(s.me, from.key, nonce);
          s.pending[nonce] = { id: nonce, invite, side: 'outgoing', other: from, code };
          if (a.lookup) {
            const joined = (s.joinedPrompts ??= {});
            for (const [key, item] of Object.entries(joined)) if (item.expires <= now) delete joined[key];
            joined[a.lookup] = { nonce, key: from.key, expires: invite.expires };
          }
          send(s, k, from.key, { kind: 'hello', nonce, name: s.name });
          audit(s, s.me, 'Pairing requested', from.key);
          return { code, id: nonce };
        }
        case 'pair': {
          const pair = s.pending[a.id];
          assert(pair?.side === 'incoming' && pair.invite.expires > now, 'Invitation unavailable.');
          const other = pair.other;
          delete s.pending[a.id];
          if (a.accept) {
            assert(!s.contacts[other.key], 'This connection is already known.');
            s.contacts[other.key] = { ...other, confirmed: now, blocked: false, limit: s.limits.weekly };
          }
          send(s, k, other.key, { kind: a.accept ? 'accept' : 'deny', nonce: a.id });
          audit(s, s.me, a.accept ? 'Friend confirmed' : 'Connection declined', other.key);
          break;
        }
        case 'friend': {
          const c = s.contacts[a.key];
          assert(c && !c.blocked, 'No such friend.');
          c.limit = a.limit;
          for (const rule of Object.values(s.trust ?? {}))
            if (!rule.revoked && rule.by === a.key && !rule.unlimited) rule.limits.weekly = a.limit;
          audit(s, s.me, 'Weekly limit updated', a.key, String(a.limit));
          break;
        }
        case 'revokeFull':
          revokeFull(s, k, a.key, a.record);
          break;
        case 'remove':
          blockContact(s, a.key, k);
          send(s, k, a.key, { kind: 'disconnect' });
          break;
        case 'project': {
          publicText(a.name);
          assert(
            a.repo ? !a.source && !a.target : a.source || a.target,
            'Choose a Git project or individual files.',
          );
          assert(
            !Object.values(s.projects).some((p) => sameProject(p.name, a.name)),
            'This project is already connected.',
          );
          const project = {
            id: randomUUID(),
            version: randomUUID(),
            name: a.name,
            repo: a.repo ? bindRepo(a.repo) : undefined,
            source: a.source ? bindFile(a.source) : undefined,
            target: a.target ? bindFile(a.target) : undefined,
          };
          if (project.target) checkEditPath(project.target.path);
          s.projects[project.id] = project;
          audit(s, s.me, 'Project connected', project.id, a.name);
          return { id: project.id, version: project.version };
        }
        case 'removeProject':
          removeProject(s, k, a.id);
          break;
        case 'send':
          return sendMessage(s, k, a);
        case 'separate': {
          assert(
            !a.lane &&
              a.data.type === 'request' &&
              a.recipients.length &&
              new Set(a.recipients).size === a.recipients.length,
            'Choose each recipient once.',
          );
          const task = a.data;
          const key = hash('private-batch:' + a.submission);
          const fingerprint = hash(JSON.stringify(a));
          if (a.submission && s.submissions?.[key])
            assert(
              s.submissions[key].fingerprint === fingerprint,
              'This submission ID belongs to another request.',
            );
          const result = a.recipients.map((recipient, i) =>
            sendMessage(s, k, {
              op: 'send',
              recipients: [recipient],
              submission: a.submission ? 'private-' + hash(a.submission) + '-' + i : undefined,
              title: a.title,
              data: { ...task, targets: [recipient], order: 'parallel' },
            }),
          );
          if (a.submission) (s.submissions ??= {})[key] = { ...result[0], fingerprint };
          return result;
        }
        case 'mark':
        case 'archive':
        case 'close': {
          const l = s.lanes[a.lane];
          assert(l, 'Unknown conversation.');
          if (a.op === 'mark') {
            if (!a.seen || (l.updated === a.seen.updated && l.unread === a.seen.unread)) l.unread = 0;
          } else if (a.op === 'archive') l.archived = a.value;
          else {
            assert(!l.closed, 'Already closed.');
            stopLane(s, l, s.me);
            broadcast(s, k, l, { type: 'close' });
          }
          break;
        }
        case 'approve': {
          assert(!s.paused, 'Resume your agent first.');
          const { l, t } = lookup(s, a.lane, a.task);
          const auth = grant(s, l, t, a.grant);
          t.grant = auth.id;
          progress(s, k, l, t, 'queued');
          l.unread = 0;
          return { id: auth.id };
        }
        case 'continueLocal': {
          if (a.hint) assert(!restrictedAction(a.hint), boundaryNotice);
          const { l, t } = lookup(s, a.lane, a.task);
          const p = t.progress[s.me];
          assert(!s.paused, 'Resume your agent first.');
          assert(
            p?.seq === a.seq && localStep(s, a.lane)?.task.id === t.id,
            'This step has already changed.',
          );
          const g = active(s, l, t);
          assert(g.direct && nextTurn(s, l, t, g), 'No runs left. You can still reply yourself.');
          if (p.state === 'question') {
            assert(a.hint, 'Give your agent the missing context.');
            t.ownerStep = 'owner_action';
            s.localThreads![a.lane].awaiting = t.id;
          }
          // The local session binding never travels in a lane event or in MCP results.
          if (a.hint) s.localThreads![a.lane].ownerHint = publicText(a.hint);
          progress(s, k, l, t, 'queued');
          l.unread = 0;
          audit(s, s.me, 'Owner continued the request', t.id);
          break;
        }
        case 'revoke':
          revoke(s, k, a.grant);
          break;
        case 'decline':
        case 'reply': {
          const { l, t } = lookup(s, a.lane, a.task),
            p = t.progress[s.me];
          assert(
            p && p.state !== 'stopping' && !terminal(p.state) && !l.closed && !t.cancelled,
            'Already resolved.',
          );
          if (a.op === 'reply')
            assert(p.state === 'waiting' || p.state === 'review', 'Can only reply while waiting.');
          invalidate(s, t);
          progress(
            s,
            k,
            l,
            t,
            a.op === 'reply' ? 'complete' : p.state === 'working' ? 'stopping' : 'declined',
            a.op === 'reply' ? publicText(a.body) : undefined,
          );
          audit(s, s.me, a.op === 'reply' ? 'Replied personally' : 'Request declined', t.id);
          l.unread = 0;
          break;
        }
        case 'answer': {
          assert(!restrictedAction(a.body), boundaryNotice);
          const { l, t } = lookup(s, a.lane, a.task);
          const d: LaneEvent = {
            type: 'answer',
            request: t.id,
            target: a.target,
            seq: a.seq,
            body: publicText(a.body),
          };
          const mid = broadcast(s, k, l, d);
          append(s, l, s.me, mid, d);
          recordAnswerOrigin(s, k, l, t.id, mid, a.agent === true);
          return { lane: a.lane, message: mid };
        }
        case 'cancel': {
          const { l, t } = lookup(s, a.lane, a.task);
          assert(
            t.from === s.me && !t.cancelled && Object.values(t.progress).some((p) => !terminal(p.state)),
            'No active request.',
          );
          const d: LaneEvent = { type: 'cancel', request: t.id };
          const mid = broadcast(s, k, l, d);
          append(s, l, s.me, mid, d);
          break;
        }
      }
      return {};
    });
  }
  // Brief, local only. Don't wake a human for a question already returned
  // to an actively waiting requester. The question itself stays visible.
  replying = new Map<string, ReturnType<typeof setTimeout>>();
  giveAgentTime(lane: string, task: string) {
    const t = this.data.lanes[lane]?.tasks[task];
    if (!t || t.from !== this.data.me || !t.request.agent || t.cancelled || this.closed) return;
    for (const [key, p] of Object.entries(t.progress)) {
      if (p.state !== 'question') continue;
      const tag = [lane, task, key, p.seq].join(':');
      const remaining = (p.received ?? 0) + 45000 - Date.now();
      if (remaining <= 0 || this.replying.has(tag)) continue;
      this.replying.set(
        tag,
        setTimeout(() => {
          this.replying.delete(tag);
          this.schedule();
        }, remaining).unref(),
      );
      this.schedule();
    }
  }
  view() {
    const {
      outbox,
      received,
      submissions,
      invitePrompts,
      joinedPrompts,
      localThreads,
      deferred,
      invitations,
      pending,
      changes,
      grants,
      trust,
      ...safe
    } = this.data;
    const now = Date.now();
    const invitationTypes = new Map(
      Object.entries(invitePrompts ?? {}).map(([key, row]) => [row.nonce, key]),
    );
    const available = new Map<string, string>();
    for (const p of Object.values(safe.projects)) {
      const config = !this.demo && p.repo && macTemplate(this.store.dir, p.repo);
      if (config) available.set(p.version, config.stamp);
    }
    return {
      ...safe,
      continuable: Object.keys(localThreads ?? {}).flatMap((id) => {
        const step = localStep(this.data, id);
        return step && nextTurn(this.data, step.lane, step.task, step.grant)
          ? [id + ':' + step.task.id]
          : [];
      }),
      replying: [...this.replying.keys()],
      canUseCodex: !!this.executor.runner.direct,
      canUseTerminal: canUseTerminal(),
      linkedMacs: [...available.keys()],
      canUseIPhone: canUseTerminal() && canUseIPhone(),
      grants: Object.fromEntries(
        Object.entries(grants).map(
          ([id, { accountKey: _, pendingAccountKey: _pending, ...g }]) => [id, g] as const,
        ),
      ),
      trust: Object.fromEntries(
        Object.entries(trust ?? {})
          .filter(([, r]) => !r.revoked)
          .map(
            ([id, { accountKey: _, approvedAccounts, terminals, macs, ...r }]) =>
              [
                id,
                {
                  ...r,
                  ...(r.direct && { accountCount: 1 + (approvedAccounts?.length ?? 0) }),
                  macVersions: Object.keys(macs ?? {}),
                  staleMacs: Object.keys(macs ?? {}).filter((v) => available.get(v) !== macs![v]),
                  terminalVersions: Object.keys(terminals ?? {}),
                },
              ] as const,
          ),
      ),
      online: this.link.state,
      waiting: outbox.length,
      runner: this.executor.runner.label,
      demo: this.demo,
      changes: Object.fromEntries(
        Object.values(changes)
          .filter((c) => c.phase !== 'proposed' || this.data.lanes[c.lane]?.tasks[c.task]?.draft)
          .map((c) => [c.id, c]),
      ),
      pending: Object.values(pending)
        .filter((p) => p.invite.expires > now)
        .map(({ id, side, other, code, invite }) => ({ id, side, other, code, expires: invite.expires })),
      invitations: Object.values(invitations)
        .filter((i) => i.expires > now)
        .map((i) => ({
          id: i.nonce,
          expires: i.expires,
          prompt: invitationTypes.has(i.nonce),
          link: invitationTypes.has(i.nonce) ? undefined : inviteURL(i),
        })),
      capped: Object.fromEntries(
        Object.keys(safe.contacts).map((key) => [
          key,
          runCount(
            safe.runs.filter((r) => !r.unlimited && r.outcome !== 'not_started' && r.friend === key),
            weekStart(now),
          ),
        ]),
      ),
      usage: Object.fromEntries(
        Object.keys(safe.contacts).map((key) => [
          key,
          runCount(
            safe.runs.filter((r) => r.outcome !== 'not_started' && r.friend === key),
            weekStart(now),
          ),
        ]),
      ),
    };
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    for (const t of this.replying.values()) clearTimeout(t);
    this.replying.clear();
    this.events.emit('changed');
    await Promise.all([this.link.stop(), this.executor.close()]);
    this.events.removeAllListeners();
    this.store.close();
  }
}
export type View = ReturnType<Companion['view']>;
