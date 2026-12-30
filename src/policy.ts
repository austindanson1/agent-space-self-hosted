import { sameProject } from './project-name.ts';
import { randomUUID } from 'node:crypto';
import type { State, Task, Lane, Grant, Project, Run, Trust } from './model.ts';
import { assert, weekStart, terminal, type GrantForm } from './protocol.ts';
import { audit } from './store.ts';
import { invalidate, progress } from './events.ts';
import { hash, type Keys } from './identity.ts';

export function lookup(s: State, lane: string, request: string) {
  const l = s.lanes[lane],
    t = l?.tasks[request];
  assert(l && t, 'No matching request.');
  return { l, t };
}
export function projectFor(s: State, t: Task): Project | undefined {
  const name = t.request.project;
  return name ? Object.values(s.projects).find((p) => sameProject(p.name, name)) : undefined;
}
export function checkTarget(s: State, l: Lane, t: Task, direct = false) {
  assert(!l.closed && !t.cancelled, 'Request closed.');
  assert(s.contacts[t.from] && !s.contacts[t.from].blocked, 'Connect with the requester first.');
  assert(t.request.targets.includes(s.me), 'This agent was not assigned.');
  if (direct) return;
  const project = projectFor(s, t);
  if (t.request.access === 'read')
    assert(project?.source || project?.repo, 'Connect a Git project or a read file first.');
  if (t.request.access === 'edit')
    assert(project?.target || project?.repo, 'Connect a Git project or an editable file first.');
}
// A private grant never follows its sender into a group. Only the receiver
// can choose an ordinary Codex session instead of scoped project tools.
export function covers(s: State, l: Lane, t: Task, r?: Trust): r is Trust {
  if (
    !r ||
    r.revoked ||
    r.by !== t.from ||
    l.closed ||
    t.cancelled ||
    l.spec.members.length !== 2 ||
    !l.spec.members.some((m) => m.key === s.me) ||
    !l.spec.members.some((m) => m.key === t.from) ||
    t.request.targets.length !== 1 ||
    t.request.targets[0] !== s.me ||
    !s.contacts[t.from]?.confirmed ||
    s.contacts[t.from].blocked
  )
    return false;
  if (r.direct || t.request.access === 'chat') return true;
  const project = projectFor(s, t);
  return (
    !!project &&
    r.versions.includes(project.version) &&
    (t.request.access === 'read'
      ? !!(project.source || project.repo)
      : !!(project.target || project.repo) && !!r.editVersions?.includes(project.version))
  );
}
// Preserve legacy bindings when only a budget changes. Never carry a session
// across a change in write access, even between a one-off and a standing grant.
export function directScope(s: State, lane: string, g: Grant) {
  const rule = g.trust ? s.trust?.[g.trust] : undefined;
  const saved =
    rule?.workFolder &&
    (rule.workFolderAfter === undefined ||
      (s.lanes[lane]?.tasks[g.request]?.receivedRev ?? 0) > rule.workFolderAfter);
  const workFolder = g.build || saved ? (true as const) : undefined;
  const parts = [lane, g.audience, g.by, g.accountKey];
  if (workFolder) parts.push(':workspace');
  if (g.build === 'once' || g.accountChoice === 'once') parts.push(g.id);
  return { scope: hash(JSON.stringify(parts)), workFolder };
}

// Device friendship is stable. Only explicitly approved local Codex identities
// (user AND workspace) may spend a private rule's shared allowance.
export function approvedAccount(r: Trust, key: string, receivedRev = Infinity) {
  return !!(
    r.direct &&
    !r.revoked &&
    key &&
    (r.accountKey === key || r.approvedAccounts?.some((a) => a.key === key && receivedRev > a.sinceRev))
  );
}

export function matches(s: State, l: Lane, t: Task, g?: Grant): g is Grant {
  if (
    !g ||
    g.revoked ||
    g.by !== t.from ||
    !sameProject(g.project, t.request.project) ||
    g.access !== t.request.access
  )
    return false;
  if (g.trust) {
    const r = s.trust?.[g.trust];
    if (!covers(s, l, t, r) || r.direct !== g.direct || g.scope !== 'once') return false;
    if (r.direct) {
      const since = g.accountChoice === 'remember' ? Infinity : (t.receivedRev ?? 0);
      if (!g.accountKey || (g.accountChoice !== 'once' && !approvedAccount(r, g.accountKey, since)))
        return false;
    } else if (r.accountKey !== g.accountKey) return false;
  }
  if (g.scope === 'once' && (g.request !== t.id || g.lane !== l.spec.id)) return false;
  if (g.scope === 'lane' && g.lane !== l.spec.id) return false;
  if (
    g.scope === 'friend' &&
    (t.request.access !== 'chat' || t.request.project || l.spec.members.length !== 2)
  )
    return false;
  if (g.direct && (g.scope !== 'once' || !g.accountKey)) return false;
  if (!g.direct && g.version !== (projectFor(s, t)?.version ?? '')) return false;
  const audience = l.spec.members.map((m) => m.key).sort();
  return audience.length === g.audience.length && audience.every((k, i) => g.audience[i] === k);
}
export function active(s: State, l: Lane, t: Task) {
  const g = s.grants[t.grant ?? ''];
  checkTarget(s, l, t, g?.direct);
  assert(matches(s, l, t, g), 'Authorization expired or revoked.');
  return g;
}
export function grant(s: State, l: Lane, t: Task, form: GrantForm, direct?: true) {
  checkTarget(s, l, t, direct);
  assert(t.progress[s.me].state === 'waiting', 'Request already handled.');
  assert(!t.buildApproval, 'Choose whether to allow this build.');
  assert(!t.accountApproval, 'Choose whether to use this Codex account.');
  const project = projectFor(s, t);
  const files =
    direct || t.request.access === 'chat'
      ? []
      : project?.repo
        ? [
            'Git · ' +
              project.repo.base +
              (t.request.access === 'edit' ? ' · Feature branch' : ' · Read only'),
          ]
        : [project?.source?.label, t.request.access === 'edit' ? project?.target?.label : undefined].filter(
            (x): x is string => !!x,
          );
  const g: Grant = {
    ...form,
    direct,
    files,
    id: randomUUID(),
    by: t.from,
    project: t.request.project,
    access: t.request.access,
    version: direct ? '' : (projectFor(s, t)?.version ?? ''),
    lane: l.spec.id,
    request: t.id,
    issued: Date.now(),
    audience: l.spec.members.map((m) => m.key).sort(),
  };
  assert(g.scope !== 'project' || !!g.project, 'Name a project for ongoing approval.');
  assert(
    g.scope !== 'friend' || (!g.project && g.access === 'chat' && g.audience.length === 2),
    'Only private questions without a project can use this permission.',
  );
  s.grants[g.id] = g;
  audit(
    s,
    s.me,
    'Permission granted',
    g.id,
    g.scope +
      ' · ' +
      (g.direct ? 'My Codex' : g.access) +
      ' · ' +
      (g.autoShare ? 'automatic reply' : 'review reply'),
  );
  return g;
}
export function runCount(runs: Run[], after = 0) {
  return runs.reduce(
    (count, run) =>
      count + (run.start >= after ? 1 : 0) + (run.continuations?.filter((at) => at >= after).length ?? 0),
    0,
  );
}
export function allowance(s: State, l: Lane, g: Grant) {
  const week = weekStart(Date.now());
  const used = runCount(
    s.runs.filter((r) => !r.unlimited && r.outcome !== 'not_started' && r.friend === g.by),
    week,
  );
  const laneUsed = runCount(
    s.runs.filter(
      (r) => !r.unlimited && r.outcome !== 'not_started' && r.lane === l.spec.id && r.friend === g.by,
    ),
  );
  const cap = Math.min(s.contacts[g.by]?.limit ?? 0, g.limits.weekly);
  const r = g.trust ? s.trust?.[g.trust] : undefined;
  const unlimited = !!(
    r?.unlimited &&
    !r.revoked &&
    g.by === r.by &&
    g.scope === 'once' &&
    l.spec.members.length === 2 &&
    g.lane === l.spec.id
  );
  return {
    used,
    cap,
    laneUsed,
    laneCap: g.limits.lane,
    unlimited,
    available: unlimited || Math.min(cap - used, g.limits.lane - laneUsed) > 0,
  };
}
export function dependency(t: Task, key: string) {
  const r = t.request;
  if (r.order === 'parallel') return 'ready';
  for (const peer of r.targets.slice(0, r.targets.indexOf(key))) {
    const state = t.progress[peer].state;
    if (!terminal(state)) return 'waiting';
    if (state !== 'complete') return 'blocked';
  }
  return 'ready';
}
// Only a local, versioned, private project grant can add a terminal. The
// requester cannot upgrade an existing build, file or group permission.
function machinePermission(s: State, l: Lane, g: Grant) {
  if (
    !g.trust ||
    g.access !== 'edit' ||
    g.scope !== 'once' ||
    g.lane !== l.spec.id ||
    l.spec.members.length !== 2
  )
    return;
  const trust = s.trust?.[g.trust];
  if (
    !trust ||
    trust.revoked ||
    g.by !== trust.by ||
    !trust.versions.includes(g.version) ||
    !trust.editVersions?.includes(g.version)
  )
    return;
  return trust;
}
export function terminalBinding(s: State, l: Lane, g: Grant) {
  return machinePermission(s, l, g)?.terminals?.[g.version];
}
export function macBinding(s: State, l: Lane, g: Grant) {
  return machinePermission(s, l, g)?.macs?.[g.version];
}
export function simulatorAllowed(s: State, l: Lane, g: Grant) {
  return (
    terminalBinding(s, l, g) !== undefined &&
    s.trust?.[g.trust!]?.simulatorVersions?.includes(g.version) === true
  );
}
export function turnLimit(s: State, l: Lane, t: Task, g: Grant, unlimited: boolean) {
  if (unlimited && g.direct) return Infinity;
  if (!unlimited || g.access === 'chat' || !projectFor(s, t)?.repo) return 3;
  return terminalBinding(s, l, g) !== undefined || macBinding(s, l, g) !== undefined ? 30 : 10;
}
export function nextTurn(s: State, l: Lane, t: Task, g: Grant) {
  const budget = allowance(s, l, g);
  if (
    !budget.available ||
    runCount(
      s.runs.filter((r) => r.outcome !== 'not_started' && r.lane === l.spec.id && r.task === t.id),
    ) >= turnLimit(s, l, t, g, budget.unlimited)
  )
    return;
  return budget;
}
export function reserve(s: State, k: Keys, l: Lane, t: Task): Run | undefined {
  const g = active(s, l, t);
  assert(t.progress[s.me].state === 'queued' && !s.paused, 'Agent is paused.');
  const budget = nextTurn(s, l, t, g);
  if (!budget) {
    progress(s, k, l, t, 'limit');
    audit(s, s.me, 'Allowance reached', t.id);
    return;
  }
  const run: Run = {
    id: randomUUID(),
    task: t.id,
    lane: l.spec.id,
    friend: g.by,
    grant: g.id,
    unlimited: budget.unlimited || undefined,
    start: Date.now(),
  };
  s.runs.push(run);
  const longBuild = budget.unlimited && (macBinding(s, l, g) !== undefined || simulatorAllowed(s, l, g));
  // Unlimited direct sessions have no per-task Agent Space time limit. Pause and revoke still interrupt them.
  t.expires =
    budget.unlimited && g.direct
      ? Number.MAX_SAFE_INTEGER
      : run.start + (longBuild ? 3600 : g.limits.seconds) * 1000;
  progress(s, k, l, t, 'working');
  audit(s, s.me, 'Run reserved', t.id, g.id);
  return run;
}
export function revoke(s: State, k: Keys, id: string) {
  const g = s.grants[id];
  assert(g && !g.revoked, 'Permission is not active.');
  g.revoked = Date.now();
  audit(s, s.me, 'Permission revoked', id);
  s.outbox = s.outbox.filter((o) => o.grant !== id);
  for (const lane of Object.values(s.lanes))
    for (const t of Object.values(lane.tasks)) {
      if (t.grant !== id || terminal(t.progress[s.me].state)) continue;
      invalidate(s, t);
      progress(
        s,
        k,
        lane,
        t,
        ['working', 'stopping'].includes(t.progress[s.me].state) ? 'stopping' : 'cancelled',
      );
    }
}
