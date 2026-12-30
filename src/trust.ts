import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PK, id, assert, limits, terminal } from './protocol.ts';
import { hash, type Keys } from './identity.ts';
import { audit } from './store.ts';
import { checkTarget, covers, grant, lookup, matches, projectFor, revoke } from './policy.ts';
import { progress } from './events.ts';
import { macTemplate } from './mac-template.ts';
import { canUseIPhone } from './iphone.ts';
import { canUseTerminal, dependencies } from './terminal.ts';
import { verifyRepo } from './repository.ts';
import { checkEditPath } from './files.ts';
import type { Lane, State, Task, Trust } from './model.ts';

export const fullAccess = z.strictObject({
  op: z.literal('full'),
  key: PK,
  direct: z.literal(true).optional(),
  workFolder: z.literal(true).optional(),
  keepAccounts: z.boolean().optional(),
  expectedAccountCount: z.int().positive().optional(),
  versions: z.array(id).max(100),
  editVersions: z.array(id).max(100).default([]),
  terminalVersions: z.array(id).max(100).default([]),
  macVersions: z.array(id).max(100).default([]),
  simulatorVersions: z.array(id).max(100).default([]),
  patchVersions: z.array(id).max(100).default([]),
  unlimited: z.boolean(),
  limits,
  expected: id.optional(),
  cause: z.strictObject({ lane: id, task: id }).optional(),
});
export type FullAccess = z.infer<typeof fullAccess>;

export function revokeFull(s: State, k: Keys, key: string, record: string) {
  const r = s.trust?.[record];
  assert(r && r.by === key && !r.revoked, 'Full access changed. Check the current permission.');
  r.revoked = Date.now();
  for (const [lane, binding] of Object.entries(s.localThreads ?? {}))
    if (binding.trust === record) delete s.localThreads![lane];
  // A completed run may have an unsent answer in the outbox. Remove it too.
  const active = Object.values(s.grants).filter((g) => g.trust === record && !g.revoked);
  const pending = new Set(active.map((g) => g.id));
  s.outbox = s.outbox.filter((o) => !o.grant || !pending.has(o.grant));
  const live = new Set(
    Object.values(s.lanes)
      .flatMap((l) => Object.values(l.tasks))
      .filter((t) => t.grant && !terminal(t.progress[s.me]?.state))
      .map((t) => t.grant),
  );
  for (const g of active) {
    if (live.has(g.id)) revoke(s, k, g.id);
    else g.revoked = r.revoked;
  }
  audit(s, s.me, 'Full access turned off', record, s.contacts[key].name);
}

function useFull(s: State, k: Keys, l: Lane, t: Task, r: Trust) {
  assert(covers(s, l, t, r), 'This request needs a separate approval.');
  const g = grant(s, l, t, { scope: 'once', autoShare: true, limits: r.limits }, r.direct);
  g.trust = r.id;
  g.accountKey = r.accountKey;
  t.grant = g.id;
  progress(s, k, l, t, 'queued');
  audit(s, s.me, 'Full access used', t.id, r.id);
}

// Run during delivery so an already authorized request never flashes a
// waiting-for-approval badge, even if a long turn is in progress.
export function automatic(s: State, l: Lane, t: Task, dir?: string) {
  if (
    s.paused ||
    t.progress[s.me]?.state !== 'waiting' ||
    t.buildApproval ||
    t.accountApproval ||
    !s.contacts[t.from]?.confirmed ||
    s.contacts[t.from].blocked
  )
    return undefined;
  const r = Object.values(s.trust ?? {}).find((x) => x.by === t.from && !x.revoked);
  if (covers(s, l, t, r) && (t.receivedRev ?? 0) > r.sinceRev) {
    // Changing or unlinking a guest must never silently switch a teammate
    // to a different machine, a less capable mode, or a failed, charged run.
    const project = t.request.access === 'edit' && projectFor(s, t);
    if (
      project &&
      r.macs?.[project.version] &&
      (!project.repo || !dir || macTemplate(dir, project.repo)?.stamp !== r.macs[project.version])
    )
      return;
    return r;
  }
  return Object.values(s.grants)
    .reverse()
    .find((g) => g.scope !== 'once' && matches(s, l, t, g) && g.issued <= t.at);
}
export function autoAssign(s: State, k: Keys, l: Lane, t: Task, dir?: string) {
  const g = automatic(s, l, t, dir);
  if (!g) return false;
  if ('versions' in g) {
    useFull(s, k, l, t, g);
    return true;
  }
  checkTarget(s, l, t);
  t.grant = g.id;
  progress(s, k, l, t, 'queued');
  audit(s, s.me, 'Standing permission used', t.id, g.id);
  return true;
}

export function enableFull(s: State, k: Keys, a: FullAccess, identity?: string, dir?: string) {
  assert(!a.workFolder || a.direct, 'Workspace writes require a private Codex grant.');
  if (a.direct)
    assert(
      identity &&
        ![
          a.versions,
          a.editVersions,
          a.terminalVersions,
          a.macVersions,
          a.simulatorVersions,
          a.patchVersions,
        ].some((v) => v.length),
      'Choose your usual Codex or custom permissions.',
    );
  const friend = s.contacts[a.key];
  assert(
    !s.paused && s.initialized && friend?.confirmed && !friend.blocked,
    'Check the friend and resume your agent first.',
  );
  const prior = Object.values(s.trust ?? {}).find((r) => r.by === a.key && !r.revoked);
  assert(prior?.id === a.expected, 'Full access changed. Review the current permission.');
  if (a.expectedAccountCount !== undefined)
    assert(
      prior?.direct && a.expectedAccountCount === 1 + (prior.approvedAccounts?.length ?? 0),
      'Approved accounts changed. Reopen this friend.',
    );
  assert(a.versions.length === new Set(a.versions).size, 'Choose each project once.');
  const edits = new Set(a.editVersions);
  assert(
    edits.size === a.editVersions.length && [...edits].every((v) => a.versions.includes(v)),
    'Choose a project before allowing edits.',
  );
  const selected = a.versions.map((v) => {
    const project = Object.values(s.projects).find((p) => p.version === v);
    assert(project, 'A selected project changed. Review the files again.');
    if (project.repo) return project;
    if (edits.has(v)) {
      assert(project.target, 'This project has no editable file.');
      checkEditPath(project.target.path);
    } else assert(project.source, 'Choose a read source or explicitly allow edits.');
    return project;
  });
  assert(
    new Set(a.patchVersions).size === a.patchVersions.length &&
      a.patchVersions.every((v) => edits.has(v) && selected.some((p) => p.version === v && p.repo)),
    'Choose a Git project with edit permission to share patches.',
  );
  const terminals: Record<string, string> = {};
  for (const version of a.terminalVersions) {
    const project = selected.find((p) => p.version === version);
    assert(
      canUseTerminal() && project?.repo && edits.has(version) && !(version in terminals),
      'Choose a Mac Git project with edit permission for each terminal.',
    );
    verifyRepo(project.repo);
    terminals[version] = dependencies(project.repo);
  }
  assert(
    new Set(a.simulatorVersions).size === a.simulatorVersions.length &&
      a.simulatorVersions.every((v) => Object.hasOwn(terminals, v) && canUseIPhone()),
    'Choose a Mac project with terminal access and Xcode to test on iPhone.',
  );
  const macs: Record<string, string> = {};
  for (const version of a.macVersions) {
    const repo = selected.find((p) => p.version === version)?.repo;
    const config = dir && repo && macTemplate(dir, repo);
    assert(
      config && edits.has(version) && !(version in macs) && !(version in terminals),
      'Link a clean Mac to each selected Git project first.',
    );
    verifyRepo(repo!);
    macs[version] = config.stamp;
  }
  // Updating just the budget should not break an ongoing conversation. Explicit
  // revocation or a different identity still drops every associated binding.
  const preserving =
    prior?.direct &&
    a.direct &&
    prior.workFolder === a.workFolder &&
    identity &&
    prior.accountKey === hash(s.me + ':' + identity)
      ? Object.entries(s.localThreads ?? {}).filter(([, v]) => v.trust === prior.id && !v.awaiting)
      : [];
  const accountKey = identity ? hash(s.me + ':' + identity) : undefined;
  // Only an explicit owner save can retain other sign-ins. A new friendship,
  // Custom access or a revoked rule cannot inherit a previous allowlist.
  const others = new Set<string>();
  if (a.keepAccounts) {
    assert(
      a.direct && prior?.direct && prior.accountKey && accountKey,
      'Review this friend’s Codex access again.',
    );
    others.add(prior.accountKey);
    for (const item of prior.approvedAccounts ?? []) others.add(item.key);
    others.delete(accountKey);
  }
  if (prior) revokeFull(s, k, a.key, prior.id);
  // Private standing grants must never spring back to life after Turn off.
  // A group's audience is distinct, as is any individual one-time decision.
  for (const g of Object.values(s.grants))
    if (g.by === a.key && !g.revoked && g.scope !== 'once' && g.audience.length === 2) revoke(s, k, g.id);
  const r: Trust = {
    id: randomUUID(),
    by: a.key,
    direct: a.direct,
    workFolder: a.workFolder,
    issued: Date.now(),
    sinceRev: s.rev + 1,
    versions: a.versions,
    editVersions: a.editVersions,
    terminals,
    simulatorVersions: a.simulatorVersions,
    macs,
    patchVersions: a.patchVersions,
    unlimited: a.unlimited,
    limits: a.limits,
    accountKey,
    ...(others.size
      ? { approvedAccounts: Array.from(others, (key) => ({ key, sinceRev: s.rev + 1 })) }
      : {}),
  };
  (s.trust ??= {})[r.id] = r;
  for (const [lane, link] of preserving) s.localThreads![lane] = { ...link, trust: r.id };
  audit(
    s,
    s.me,
    'Full access enabled',
    r.id,
    [
      friend.name,
      ...(a.direct ? ['My Codex'] : []),
      ...(others.size ? [others.size + 1 + ' approved accounts'] : []),
      ...(a.workFolder ? ['Workspace writes'] : []),
      a.unlimited
        ? 'Unlimited runs'
        : Math.min(a.limits.weekly, friend.limit) + ' per week · ' + a.limits.lane + ' per conversation',
      ...selected.map(
        (p) =>
          p.name +
          (p.version in macs
            ? ' (Project Mac)'
            : a.simulatorVersions.includes(p.version)
              ? ' (edit, terminal and iPhone WebKit)'
              : p.version in terminals
                ? ' (edit and terminal)'
                : edits.has(p.version)
                  ? ' (edit)'
                  : ' (read)') +
          (a.patchVersions.includes(p.version) ? ' · share patches' : ''),
      ),
    ].join(' · '),
  );
  if (a.cause) {
    const { l, t } = lookup(s, a.cause.lane, a.cause.task);
    useFull(s, k, l, t, r);
    l.unread = 0;
  }
  return { id: r.id };
}
