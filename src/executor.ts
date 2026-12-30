import { boundaryNotice, restrictedAction, restrictedTask } from './delegation.ts';
import { linkedCheckout } from './project-hints.ts';
import { BuildApprovalRequired, RunFailure } from './run-failure.ts';
import type { DirectReply, LocalRuntime } from './direct.ts';
import { macTemplate } from './mac-template.ts';
import { TerminalError, commandCheck } from './terminal.ts';
import { needsSharingReview, quotesPrivateAnswer } from './disclosure.ts';
import { ProjectWorkspace, ProjectLimitError, type WorkStage } from './workspace.ts';
import { buildDiff, publishBuild, verifyPublished, type Build } from './repository.ts';
import { randomUUID } from 'node:crypto';
import type { State, Lane, Task, Runner, Run, ModelInput } from './model.ts';
import { Store, audit } from './store.ts';
import {
  active,
  approvedAccount,
  allowance,
  runCount,
  dependency,
  lookup,
  matches,
  projectFor,
  reserve,
  terminalBinding,
  directScope,
  simulatorAllowed,
  macBinding,
  turnLimit,
} from './policy.ts';
import { autoAssign, automatic, revokeFull } from './trust.ts';
import { progress, invalidate, broadcast, confirmTurn } from './events.ts';
import { shareablePaths } from './patch.ts';
import { assert, publicText, terminal, patchLabel } from './protocol.ts';
import { applyFile, readFile, revise, checkEditPath } from './files.ts';
import { hash, type Keys } from './identity.ts';

function input(s: State, l: Lane, t: Task, direct = false): ModelInput {
  const project = direct ? undefined : projectFor(s, t);
  const messages = l.messages.filter((m) => {
    if (m.id === t.id || restrictedAction(m.body)) return false;
    const related = m.request ?? (!m.status ? m.statusFor : undefined);
    if (!direct || !related || related === t.id) return true;
    // Exclude other pending or failed requests and their clarifications.
    const state = l.tasks[related]?.progress[s.me]?.state;
    return !state || state === 'complete' || state === 'question';
  });
  // Only the requester can answer, and group answers target a particular
  // assignment. Older private conversations didn't need to store the target.
  const answer = direct
    ? messages.findLast(
        (m) =>
          m.from === t.from &&
          m.statusFor === t.id &&
          !m.status &&
          (m.id === t.localAnswerId || (!t.localAnswerId && l.spec.members.length === 2)),
      )
    : undefined;
  const recent =
    direct && messages.length > 14 ? [messages[0], ...messages.slice(-13)] : messages.slice(-14);
  // Keep the opening message, the answer and the most recent twelve in order.
  if (answer && !recent.includes(answer)) recent[1] = answer;
  const history = recent.map((m) => ({
    by: m.from === s.me ? 'You' : (s.contacts[m.from]?.name ?? 'Unverified guest ' + m.from.slice(0, 6)),
    message: m === answer ? m.body : m.body.slice(0, 2048),
    ...(m === answer ? { answersRequest: true as const } : {}),
  }));
  const { body: task, access, project: name } = t.request;
  const data: ModelInput = { task, history, project: name, access };
  if (l.spec.members.length > 2) {
    const names = new Map(l.spec.members.map(({ key, name }) => [key, name]));
    const { targets, steps, order } = t.request;
    const position = targets.indexOf(s.me);
    data.group = {
      requester: names.get(t.from)!,
      audience: [...names.values()],
      position: position + 1,
      order,
      assignments: targets.map((key, i) => ({
        name: names.get(key)!,
        focus: steps?.[i],
        priorReply:
          order === 'sequence' && i < position && t.progress[key].state === 'complete'
            ? restrictedAction(t.progress[key].message ?? '')
              ? undefined
              : t.progress[key].message
            : undefined,
      })),
    };
  }
  if (access !== 'chat' && project?.source) data.source = readFile(project.source);
  if (access === 'edit' && project?.target) data.target = readFile(project.target);
  return data;
}
// Older clients retained a rejected thread after a pre-dispatch failure. Only
// a new, independently authorized request may leave that session behind. A
// message from a peer cannot establish this condition or trigger a retry.
function previousResumeFailed(s: State, l: Lane, current: Run) {
  const prior = s.runs.findLast((r) => r.lane === current.lane && r.id !== current.id);
  if (
    !prior ||
    prior.task === current.task ||
    prior.friend !== current.friend ||
    prior.started ||
    !prior.end ||
    prior.outcome !== 'not_started'
  )
    return false;
  const grant = s.grants[prior.grant];
  if (!grant?.direct || grant.accountKey !== s.grants[current.grant].accountKey) return false;
  const task = l.tasks[prior.task];
  if (task?.progress[s.me]?.state !== 'failed') return false;
  const failure = new RunFailure('resume');
  return task.reason === failure.message && task.progress[s.me].message === failure.notice(false);
}

function checkSource(s: State, t: Task) {
  if (!t.sourceRevision) return;
  const file = projectFor(s, t)?.source;
  assert(
    file && hash(readFile(file)) === t.sourceRevision,
    'The source changed. Check the current data and reply yourself.',
  );
}
function prepare(s: State, l: Lane, t: Task) {
  const g = active(s, l, t);
  const change = t.change ? s.changes[t.change] : undefined;
  if (change) {
    assert(change.phase === 'proposed', 'Change no longer available.');
    assert(change.grant === g.id && change.project === projectFor(s, t)?.id, 'Project has changed.');
    change.phase = 'prepared';
  }
}
function branchReply(body: string, build?: Build) {
  if (!build) return publicText(body);
  const summary =
    'Local branch ' +
    build.branch +
    ' · ' +
    build.paths.length +
    (build.paths.length === 1 ? ' file' : ' files') +
    ' · ' +
    build.checks.label;
  return publicText(body.slice(0, 7800).trim() + '\n\n' + summary);
}
function complete(s: State, k: Keys, l: Lane, t: Task, body: string) {
  const safe = publicText(body);
  const binding = s.localThreads?.[l.spec.id];
  if (binding?.awaiting === t.id) {
    if (safe === t.draft) delete binding.awaiting;
    else delete s.localThreads![l.spec.id];
  }
  progress(s, k, l, t, t.blockedReply ? 'blocked' : t.question ? 'question' : 'complete', safe, true);
  delete t.blockedReply;
  l.unread = 0;
  t.draft = undefined;
  t.reason = undefined;
  t.question = false;
  audit(s, s.me, 'Reply released', t.id, t.grant ?? 'Manual reply');
}

export class Executor {
  store: Store;
  runner: Runner;
  running?: { controller: AbortController; run: Run; promise: Promise<void> };
  stopped = false;
  // A downloaded update can only restart an idle app. Hold the executor
  // across the last pipe reply and termination so a new request stays queued.
  private updateHold?: ReturnType<typeof setTimeout>;
  prepareUpdate() {
    const s = this.store.data;
    if (
      this.stopped ||
      this.running ||
      s.outbox.length ||
      s.runs.some((r) => !r.end) ||
      Object.values(s.lanes).some((l) =>
        Object.values(l.tasks).some((t) =>
          ['working', 'queued', 'stopping'].includes(t.progress[s.me]?.state),
        ),
      )
    )
      return false;
    clearTimeout(this.updateHold);
    this.updateHold = setTimeout(() => {
      this.updateHold = undefined;
      if (!this.stopped) this.pump();
    }, 15000);
    this.updateHold.unref();
    return true;
  }
  constructor(store: Store, runner: Runner) {
    this.store = store;
    this.runner = runner;
  }
  recover() {
    const { data, keys } = this.store;
    if (
      !data.runs.some((r) => !r.end) &&
      !Object.values(data.lanes).some((l) =>
        Object.values(l.tasks).some((t) => t.build?.phase === 'prepared'),
      ) &&
      !Object.values(data.changes).some((c) => ['prepared', 'undoing'].includes(c.phase))
    )
      return;
    this.store.write((s) => {
      for (const r of s.runs)
        if (!r.end) {
          r.end = Date.now();
          r.outcome = 'interrupted';
        }
      for (const c of Object.values(s.changes)) {
        if (c.phase !== 'prepared' && c.phase !== 'undoing') continue;
        const { l, t } = lookup(s, c.lane, c.task);
        let disk: string | undefined;
        try {
          disk = readFile(c.resource);
        } catch {}
        const undo = c.phase === 'undoing';
        if (disk === c.after) c.phase = 'applied';
        else if (disk === c.before) c.phase = undo ? 'undone' : 'proposed';
        else c.phase = 'conflict';
        audit(s, s.me, 'Interrupted change checked', c.id, c.phase);
        if (undo && c.phase === 'undone' && !l.closed) progress(s, keys, l, t, 'undone');
        else if (!undo && !l.closed && !terminal(t.progress[s.me].state)) {
          if (c.phase === 'applied') {
            t.change = c.id;
            t.draft = 'The approved edit was saved.';
          }
          t.reason =
            c.phase === 'conflict'
              ? 'The file has another version. Check it before replying.'
              : 'Recovered after an interruption. Check the result before sharing.';
          progress(s, keys, l, t, 'review');
        }
      }
      for (const l of Object.values(s.lanes))
        for (const t of Object.values(l.tasks)) {
          const b = t.build;
          if (b?.phase === 'prepared') {
            const repo = s.projects[b.project]?.repo;
            let saved = false;
            try {
              saved = !!repo && verifyPublished(repo, b);
            } catch {}
            b.phase = saved ? 'saved' : 'conflict';
            audit(s, s.me, 'Interrupted branch checked', t.id, b.phase);
            if (!l.closed && !terminal(t.progress[s.me].state)) {
              t.reason = saved
                ? 'Saved on a local branch. Review the reply after the interruption.'
                : 'Branch status unknown. Check Git before continuing.';
              progress(
                s,
                keys,
                l,
                t,
                saved ? 'review' : 'failed',
                saved
                  ? undefined
                  : 'The receiving app restarted before confirming a saved branch. Check with the owner before retrying.',
              );
            }
          }
          if (t.progress[s.me]?.state === 'stopping') progress(s, keys, l, t, 'cancelled');
          if (t.progress[s.me]?.state === 'working') {
            t.reason = 'Run interrupted. Check the project before sending a new request.';
            progress(
              s,
              keys,
              l,
              t,
              'failed',
              'The receiving app restarted during this request. Check the result with the owner before retrying.',
            );
          }
        }
    });
  }
  pump() {
    if (this.stopped || this.updateHold) return;
    const s = this.store.data;
    const r = this.running?.run;
    if (r) {
      const t = s.lanes[r.lane]?.tasks[r.task];
      if (!t || t.progress[s.me].state !== 'working' || s.grants[r.grant]?.revoked || s.paused)
        this.running!.controller.abort();
      return;
    }
    if (s.paused) return;
    for (const l of Object.values(s.lanes)) {
      if (l.closed) continue;
      for (const t of Object.values(l.tasks)) {
        const st = t.progress[s.me]?.state;
        // Recheck on receipt of a clarification and after an upgrade. A standing
        // grant never overrides this check. No run is reserved or charged.
        if ((st === 'waiting' || st === 'queued') && restrictedTask(l, t)) {
          this.store.write((ns) => {
            const { l: lane, t: task } = lookup(ns, l.spec.id, t.id);
            progress(ns, this.store.keys, lane, task, 'blocked', boundaryNotice);
          });
          return;
        }
        if (st === 'waiting' && automatic(s, l, t, this.store.dir)) {
          this.store.write((ns) => {
            const { l: lane, t: task } = lookup(ns, l.spec.id, t.id);
            autoAssign(ns, this.store.keys, lane, task, this.store.dir);
          });
          return;
        }
        if (st !== 'queued') continue;
        const dep = dependency(t, s.me);
        if (dep === 'waiting') continue;
        const run = this.store.write((ns) => {
          const { l: lane, t: task } = lookup(ns, l.spec.id, t.id);
          if (dep === 'blocked' || !matches(ns, lane, task, ns.grants[t.grant ?? ''])) {
            progress(ns, this.store.keys, lane, task, 'blocked');
            return;
          }
          return reserve(ns, this.store.keys, lane, task);
        });
        if (run) {
          const controller = new AbortController();
          const promise = Promise.resolve()
            .then(() => this.execute(run, controller))
            .finally(() => {
              this.running = undefined;
              queueMicrotask(() => this.pump());
            });
          this.running = { run, controller, promise };
        }
        return;
      }
    }
  }
  async execute(run: Run, controller: AbortController) {
    const { store } = this;
    const { keys } = store;
    const { l, t } = lookup(store.data, run.lane, run.task);
    const timer =
      t.expires === Number.MAX_SAFE_INTEGER
        ? undefined
        : setTimeout(() => controller.abort(), Math.max(1, t.expires! - Date.now()));
    let changedAccount = false;
    let pendingAccountKey: string | undefined;
    let code = 'Agent unavailable. Check your local Codex connection.';
    try {
      let g = active(store.data, l, t);
      assert(!controller.signal.aborted, 'Cancelled.');
      code = 'Check the approved project files. A file is missing, sensitive or no longer matches.';
      const data = input(store.data, l, t, g.direct);
      const project = projectFor(store.data, t);
      const stage = (stage: WorkStage, files: number) => {
        controller.signal.throwIfAborted();
        const s = store.data,
          { l, t } = lookup(s, run.lane, run.task);
        const permission = active(s, l, t);
        if (
          macBinding(s, l, permission) ||
          stage === 'Working on Project Mac' ||
          stage === 'Starting Project Mac'
        ) {
          const stamp = macBinding(s, l, permission);
          assert(
            stamp && project?.repo && macTemplate(store.dir, project.repo)?.stamp === stamp,
            'Project Mac changed.',
          );
        }
        if (stage === 'Testing on iPhone')
          assert(simulatorAllowed(s, l, permission), 'Simulator access changed.');
        assert(
          !s.paused && t.progress[s.me].state === 'working' && Date.now() < t.expires!,
          'Grant expired.',
        );
        if (t.work?.stage !== stage || t.work.files !== files)
          store.write((ns) => {
            lookup(ns, run.lane, run.task).t.work = { stage, files };
          });
      };
      let workspace: ProjectWorkspace | undefined;
      if (!g.direct && project?.repo && g.access !== 'chat') {
        code =
          'Check the connected Git project and branch. If you changed the previous branch, start a new conversation.';
        const prior = Object.values(l.tasks)
          .filter(
            (prev) =>
              prev.from === t.from && prev.build?.project === project.id && prev.build.phase === 'saved',
          )
          .sort((a, b) => b.build!.at - a.build!.at)[0]?.build;
        workspace = new ProjectWorkspace(
          project.repo,
          project.id,
          g.access === 'edit',
          prior,
          controller.signal,
          stage,
        );
        const binding = terminalBinding(store.data, l, g);
        const mac = macBinding(store.data, l, g);
        if (binding !== undefined || mac) {
          const record = (job: import('./terminal.ts').CommandReceipt) => {
            controller.signal.throwIfAborted();
            store.write((s) => {
              const { l, t } = lookup(s, run.lane, run.task);
              const current = active(s, l, t);
              assert(
                t.progress[s.me].state === 'working' &&
                  !s.paused &&
                  Date.now() < t.expires! &&
                  (mac
                    ? !!job.mac && macBinding(s, l, current) === mac
                    : terminalBinding(s, l, current) === binding &&
                      (!job.screen || simulatorAllowed(s, l, current))),
                'Terminal authorization changed.',
              );
              (t.commands ??= []).push(job);
              audit(
                s,
                s.me,
                job.mac === 'screen'
                  ? 'Guest simulator screen requested'
                  : job.mac
                    ? 'Project Mac command finished'
                    : job.screen
                      ? 'iPhone test finished'
                      : 'Project command finished',
                t.id,
                job.reason ?? 'Exit ' + (job.exit ?? 'unknown') + ' · ' + job.duration + ' ms',
              );
            });
          };
          if (mac) {
            const config = macTemplate(store.dir, project.repo);
            if (!config || config.stamp !== mac)
              throw new TerminalError('Project Mac changed. Review this friend’s access.');
            workspace.enableMac(config, record);
          } else {
            workspace.enableTerminal(binding!, record);
            if (simulatorAllowed(store.data, l, g)) workspace.enableSimulator();
          }
        }
        workspace.more = (identity, tokens) => {
          controller.signal.throwIfAborted();
          return store.write((s) => {
            const { l, t } = lookup(s, run.lane, run.task);
            const current = active(s, l, t);
            assert(
              !s.paused &&
                t.progress[s.me].state === 'working' &&
                Date.now() < t.expires! &&
                current.accountKey === hash(s.me + ':' + identity),
              'Permission changed.',
            );
            const usage = s.runs.find((r) => r.id === run.id)!;
            assert(usage.started && !usage.end, 'No active run.');
            if (tokens != null && Number.isSafeInteger(tokens) && tokens >= 0) usage.tokens = tokens;
            const budget = allowance(s, l, current);
            const count = runCount(
              s.runs.filter((r) => r.task === t.id && r.lane === l.spec.id && r.outcome !== 'not_started'),
            );
            if (!budget.available || count >= turnLimit(s, l, t, current, budget.unlimited)) return false;
            (usage.continuations ??= []).push(Date.now());
            audit(s, s.me, 'Project run continued', t.id, current.id);
            return true;
          });
        };
      }
      code = 'The agent could not complete this request. Check the connection in Settings.';
      const authorize = (identity?: string, runtime?: LocalRuntime) => {
        controller.signal.throwIfAborted();
        if (workspace?.mac) stage('Starting Project Mac', workspace.delta.size);
        code =
          'This permission belongs to a different Codex account. Check your sign-in before authorizing another request.';
        store.write((s) => {
          const { l, t } = lookup(s, run.lane, run.task);
          const current = active(s, l, t);
          assert(
            !s.paused && t.progress[s.me].state === 'working' && Date.now() < t.expires!,
            'Authorization expired.',
          );
          if (identity) {
            const binding = hash(s.me + ':' + identity);
            changedAccount = !!current.accountKey && current.accountKey !== binding;
            assert(
              current.accountKey ? current.accountKey === binding : current.request === t.id,
              'Check the signed-in account.',
            );
            current.accountKey = binding;
          } else assert(!current.direct && !this.runner.checksAccount, 'Missing account binding.');
          const usage = s.runs.find((r) => r.id === run.id)!;
          assert(!usage.started, 'Run already started.');
          usage.started = true;
          if (current.direct && runtime) usage.runtime = runtime;
          // Ordinary follow-ups can only resume released turns. The owner alone can
          // continue a local step on the exact paused assignment.
          delete t.ownerStep;
          if (current.direct && s.localThreads) delete s.localThreads[l.spec.id];
          audit(s, s.me, 'Run started', run.task, current.id);
        });
        code = 'The agent could not complete this request. Check the connection in Settings.';
      };
      let reported = false;
      const onTurnStarted = () => {
        if (reported || controller.signal.aborted || this.running?.run.id !== run.id) return;
        reported = true;
        // Diagnostics must never interrupt dispatched work or start a retry.
        try {
          store.write((s) => {
            const { l, t } = lookup(s, run.lane, run.task);
            const usage = s.runs.find((r) => r.id === run.id);
            if (
              usage?.started &&
              !usage.end &&
              t.grant === run.grant &&
              !s.paused &&
              s.grants[run.grant] &&
              !s.grants[run.grant].revoked &&
              Date.now() < t.expires!
            )
              confirmTurn(s, keys, l, t);
          });
        } catch {
          // A missing receipt leaves start unconfirmed. Never infer a failure.
        }
      };
      if (!this.runner.checksAccount && !g.direct) authorize();
      let result: import('./model.ts').Proposal;
      let session: DirectReply | undefined;
      let ownerHint: string | undefined;
      let scope = '';
      let previous: string | undefined;
      let workId: string | undefined;
      if (g.direct) {
        assert(this.runner.direct && g.accountKey, 'Check your Codex sign-in.');
        // Pick the correct session scope BEFORE reading a previous thread or
        // owner hint. Only an untouched private assignment may select another
        // explicitly approved identity. Recheck on the actual Codex connection.
        const rule = g.trust ? store.data.trust?.[g.trust] : undefined;
        if (
          rule?.direct &&
          rule.approvedAccounts?.length &&
          !g.accountChoice &&
          !g.build &&
          !t.ownerStep &&
          !store.data.runs.some((r) => r.lane === run.lane && r.task === t.id && r.started)
        ) {
          const identity = await this.runner.direct.account();
          controller.signal.throwIfAborted();
          assert(identity, 'Check your Codex sign-in.');
          const key = hash(store.data.me + ':' + identity);
          if (g.accountKey !== key && approvedAccount(rule, key, t.receivedRev ?? 0)) {
            g = store.write((s) => {
              const { l, t } = lookup(s, run.lane, run.task);
              const current = active(s, l, t);
              const trust = current.trust && s.trust?.[current.trust];
              assert(
                current.id === run.grant &&
                  trust &&
                  t.progress[s.me].state === 'working' &&
                  !s.paused &&
                  approvedAccount(trust, key, t.receivedRev ?? 0),
                'Check this friend’s access.',
              );
              current.accountKey = key;
              return current;
            });
          }
        }
        const existing = store.data.localThreads?.[l.spec.id];
        const binding = directScope(store.data, l.spec.id, g);
        scope = binding.scope;
        const ownerFollowup = t.ownerStep === 'owner_action' ? true : undefined;
        if (ownerFollowup) {
          assert(
            existing?.scope === scope && existing.awaiting === t.id,
            'The paused session has changed.',
          );
          previous = existing.thread;
          ownerHint = existing.ownerHint;
        } else previous = existing?.scope === scope && !existing.awaiting ? existing.thread : undefined;
        workId = (previous && existing?.workId) || randomUUID();
        session = await this.runner.direct.run(
          {
            ...data,
            lane: l.spec.id,
            title: l.spec.title,
            sender: store.data.contacts[t.from].name,
            ownerName: store.data.name,
            ownerHint,
            ownerFollowup,
            previous,
            replacePrevious: !!previous && !ownerFollowup && previousResumeFailed(store.data, l, run),
            workId,
            workFolder: binding.workFolder,
            localRepo: linkedCheckout(Object.values(store.data.projects), {
              project: data.project,
              task: data.task,
              clarification: data.history.find((m) => m.answersRequest)?.message,
            }),
          },
          controller.signal,
          authorize,
          (identity) => {
            const binding = hash(store.data.me + ':' + identity);
            changedAccount = !identity || g.accountKey !== binding;
            if (changedAccount) {
              code = 'Your Codex account changed. Check the original sign-in.';
              if (identity && !g.build) pendingAccountKey = binding;
            }
            assert(!changedAccount, code);
          },
          onTurnStarted,
        );
        assert(
          !session.message.toLowerCase().includes(session.thread.toLowerCase()),
          'Keep private Codex session identifiers local.',
        );
        result = {
          message: session.message,
          needsInput: session.needsInput,
          tokens: session.tokens,
          edit: null,
        };
      } else {
        let finished = false;
        try {
          result = await this.runner.run(data, controller.signal, authorize, workspace, onTurnStarted);
          finished = !result.needsInput;
        } finally {
          await workspace?.closeMac(finished);
        }
      }
      assert(
        store.data.runs.find((r) => r.id === run.id)?.started,
        'The runtime did not confirm a model turn.',
      );
      code = 'No safe result was available. Inspect the request and current file before trying again.';
      assert(!workspace || !result.edit, 'Unexpected single-file change.');
      if (workspace) {
        stage('Reading project', workspace.delta.size);
        publicText(result.message);
        code = 'Unable to prepare the feature branch. Check the connected project and start a new request.';
      }
      const build = workspace && !result.needsInput ? await workspace.finish() : undefined;
      let apply = false;
      store.write((s) => {
        const { l, t } = lookup(s, run.lane, run.task);
        const usage = s.runs.find((r) => r.id === run.id)!;
        if (Number.isSafeInteger(result.tokens) && result.tokens! >= 0) usage.tokens = result.tokens;
        assert(
          !controller.signal.aborted &&
            Date.now() < t.expires! &&
            t.progress[s.me].state === 'working' &&
            !s.paused,
          'Cancelled.',
        );
        active(s, l, t);
        t.sourceRevision = data.source === undefined ? undefined : hash(data.source);
        code =
          'The source changed while the agent was working. Check the current data before trying again.';
        checkSource(s, t);
        code = 'No safe result was available. Inspect the request and current file before trying again.';
        const safe = publicText(
          workspace && g.access === 'edit' && !build && !result.needsInput
            ? workspace.jobs.length
              ? result.message.slice(0, 7800).trim() +
                '\n\n' +
                commandCheck(workspace.jobs).label +
                ' · No files changed'
              : 'No branch changes were saved. ' + result.message
            : result.message,
        );
        const project = projectFor(s, t);
        if (session?.declined)
          audit(
            s,
            s.me,
            session.declined === 'input' ? 'Interactive input withheld' : 'Extra permission withheld',
            t.id,
            session.declined,
          );
        if (session?.ownerStep) {
          // Only the local app gets the step. Even automatic private grants
          // send a bodyless review status to the requester and group.
          t.ownerStep = session.ownerStep;
          t.reason = safe;
          t.question = false;
          t.draft = undefined;
          if (t.ownerStep === 'owner_action')
            (s.localThreads ??= {})[l.spec.id] = {
              scope,
              workId,
              thread: session.thread,
              trust: g.trust,
              awaiting: t.id,
            };
          progress(s, keys, l, t, 'review');
          audit(s, s.me, 'Local step requested', t.id);
          return;
        }
        const simpleEdit =
          g.access === 'edit' &&
          !!project?.target &&
          /\.(txt|md)$/i.test(project.target.label) &&
          !project.source;
        const contact =
          needsSharingReview(safe) ||
          !!(result.edit && needsSharingReview(result.edit.replace)) ||
          !!(data.source && needsSharingReview(data.source)) ||
          !!(data.target && needsSharingReview(data.target));
        const quoted = quotesPrivateAnswer(safe, ownerHint);
        const share =
          g.autoShare &&
          !result.reviewRequired &&
          !quoted &&
          !contact &&
          (g.direct || g.access !== 'edit' || simpleEdit || !!g.trust);
        if (contact) t.reason = 'Check for personal details in this reply and its sources.';
        if (quoted) t.reason = 'Your agent quoted your private answer. Check the wording before sending.';
        if (result.reviewRequired)
          t.reason = 'Your Codex profile includes local instructions. Check this reply before sharing.';
        assert(!result.edit || g.access === 'edit', 'Unexpected edit.');
        assert(!result.needsInput || !result.edit, 'A question cannot authorize a change.');
        t.question = !!result.needsInput;
        if (session?.blocked) t.blockedReply = true;
        if (build) {
          assert(
            g.access === 'edit' && project?.repo && project.id === build.project,
            'Git project changed.',
          );
          t.build = build;
          t.draft = safe;
          audit(s, s.me, 'Branch prepared', t.id, build.paths.length + ' files · ' + build.checks.label);
          apply = share;
        } else if (result.edit) {
          const project = projectFor(s, t)!;
          const before = data.target!;
          const after = revise(before, result.edit);
          const id = randomUUID();
          s.changes[id] = {
            id,
            task: t.id,
            lane: l.spec.id,
            grant: g.id,
            project: project.id,
            resource: project.target!,
            before,
            after,
            at: Date.now(),
            phase: 'proposed',
          };
          t.change = id;
          t.draft = safe;
          // Only an explicit, file-bound full grant may auto-save code or mixed-source changes.
          if (g.trust) checkEditPath(project.target!.path);
          apply = share;
        } else if (share && (g.direct || g.access !== 'edit' || t.question || g.trust)) {
          if (session) {
            (s.localThreads ??= {})[l.spec.id] = { scope, thread: session.thread, trust: g.trust, workId };
            audit(
              s,
              s.me,
              session.resumed
                ? 'Codex session resumed'
                : previous
                  ? 'Codex session replaced'
                  : 'Codex session started',
              t.id,
              l.spec.title,
            );
          }
          complete(s, keys, l, t, safe);
          return;
        } else {
          t.draft = safe;
          if (session)
            (s.localThreads ??= {})[l.spec.id] = {
              scope,
              workId,
              thread: session.thread,
              trust: g.trust,
              awaiting: t.id,
            };
        }
        if (!apply) progress(s, keys, l, t, 'review');
      });
      if (apply) this.release(run.lane, run.task, undefined, true);
    } catch (error) {
      store.write((s) => {
        const { l, t } = lookup(s, run.lane, run.task);
        if (t.progress[s.me].state !== 'working') return;
        if (error instanceof ProjectLimitError) {
          invalidate(s, t);
          progress(s, keys, l, t, 'limit');
          audit(s, s.me, 'Allowance reached', t.id);
          return;
        }
        const timedOut = Date.now() >= (t.expires ?? Infinity);
        const aborted = controller.signal.aborted || timedOut;
        // Ask on the original request only before the first model turn.
        // Retain its grant so revocation still cancels a pending decision.
        const permission = s.grants[run.grant];
        const usage = s.runs.find((r) => r.id === run.id);
        if (
          (pendingAccountKey || (error instanceof BuildApprovalRequired && !changedAccount)) &&
          usage &&
          !usage.started &&
          !usage.end &&
          !aborted &&
          !s.paused &&
          !t.ownerStep &&
          t.grant === run.grant &&
          matches(s, l, t, permission) &&
          permission.direct &&
          permission.trust &&
          (pendingAccountKey || !directScope(s, run.lane, permission).workFolder) &&
          !s.runs.some((r) => r.lane === run.lane && r.task === t.id && r.started)
        ) {
          // Release the unspent reservation in the same transaction. Even
          // a restart between the decision and cleanup must cost zero turns.
          usage.end = Date.now();
          usage.outcome = 'not_started';
          audit(s, s.me, 'Run finished', run.task, usage.outcome);
          if (pendingAccountKey) {
            permission.pendingAccountKey = pendingAccountKey;
            t.accountApproval = true;
          } else t.buildApproval = true;
          delete t.expires;
          progress(s, keys, l, t, 'waiting');
          audit(
            s,
            s.me,
            pendingAccountKey ? 'Codex account approval requested' : 'Build approval requested',
            t.id,
            permission.id,
          );
          return;
        }
        invalidate(s, t);
        t.reason = aborted
          ? 'Run stopped or timed out.'
          : error instanceof TerminalError || error instanceof RunFailure
            ? error.message
            : code;
        const charged = usage?.started;
        if (!charged && t.grant && s.grants[t.grant] && !s.grants[t.grant].revoked) {
          s.grants[t.grant].revoked = Date.now();
          audit(s, s.me, 'Permission suspended before dispatch', t.grant);
        }
        // Only send fixed status text. Never relay a command, local exception,
        // account change, project path or an unreleased assistant response.
        const notice = aborted
          ? timedOut && !t.cancelled
            ? 'The request timed out. Check for existing work before retrying.'
            : undefined
          : changedAccount && !charged
            ? new RunFailure('setup').notice(false)
            : error instanceof RunFailure
              ? error.notice(!!charged, l.spec.members.length === 2 ? 'private' : 'group')
              : !charged
                ? 'The run didn’t start. The owner can check the request in Agent Space.'
                : 'No result was confirmed. Check for existing work before retrying.';
        progress(s, keys, l, t, aborted ? 'cancelled' : 'failed', notice);
        const trust = t.grant && s.grants[t.grant]?.trust;
        // A failed, account-pinned continuation must not revoke the friend's
        // other direct sign-ins. Custom profiles retain their original policy.
        if (changedAccount && trust && !permission?.direct && !s.trust?.[trust]?.revoked)
          revokeFull(s, keys, t.from, trust);
      });
    } finally {
      clearTimeout(timer);
      if (!store.data.runs.find((r) => r.id === run.id)?.end)
        store.write((s) => {
          const r = s.runs.find((v) => v.id === run.id)!;
          const lane = s.lanes[run.lane],
            task = lane.tasks[run.task];
          if (task.progress[s.me].state === 'stopping') progress(s, keys, lane, task, 'cancelled');
          r.end = Date.now();
          r.outcome = r.started ? task.progress[s.me].state : 'not_started';
          audit(s, s.me, 'Run finished', run.task, r.outcome);
        });
    }
  }
  release(lane: string, task: string, body?: string, automatic = false) {
    const { store } = this;
    const { keys } = store;
    const check = (s: State) => {
      const { l, t } = lookup(s, lane, task);
      active(s, l, t);
      assert(!s.paused, 'Agent paused.');
      assert(!t.ownerStep, 'A private step cannot be released. Write a personal reply instead.');
      assert(t.progress[s.me].state === (automatic ? 'working' : 'review'), 'Request has already changed.');
      return { l, t };
    };
    const { t } = check(store.data);
    const c = t.change && store.data.changes[t.change];
    const reply = branchReply(publicText(body ?? t.draft ?? ''), t.build);
    if (t.build) {
      const b = t.build;
      const repo = store.data.projects[b.project]?.repo;
      assert(!c && repo && projectFor(store.data, t)?.id === b.project, 'Check the project connection.');
      if (b.phase === 'saved')
        assert(verifyPublished(repo, b), 'Branch changed. Check it before replying.');
      else {
        assert(b.phase === 'proposed', 'Review the work branch in Git.');
        store.write((s) => {
          const { t } = check(s);
          t.build!.phase = 'prepared';
        });
        try {
          publishBuild(repo, lookup(store.data, lane, task).t.build!);
        } catch {
          store.write((s) => {
            const { l, t } = lookup(s, lane, task);
            t.build!.phase = 'conflict';
            t.reason =
              'The branch moved, is checked out, or could not be confirmed. Check Git before starting a new conversation.';
            t.draft = undefined;
            progress(
              s,
              keys,
              l,
              t,
              'failed',
              'The branch could not be verified. Check with the owner before retrying.',
            );
            audit(s, s.me, 'Branch needs reconciliation', task, b.branch);
          });
          return;
        }
      }
    }
    if (!c || c.phase !== 'applied') checkSource(store.data, t);
    else
      assert(
        readFile(c.resource) === c.after,
        'The recovered edit changed again. Check the file and reply personally.',
      );
    if (c && c.phase !== 'applied') {
      store.write((s) => {
        const { l, t } = check(s);
        prepare(s, l, t);
      });
      // Persist the intent first. A restart reconciles the disk before any new work.
      try {
        applyFile(c.resource, c.before, c.after);
      } catch {
        store.write((s) => {
          const { l, t } = lookup(s, lane, task);
          s.changes[c.id].phase = 'conflict';
          t.reason = 'The document changed or its save could not be verified. Check the current version.';
          t.draft = undefined;
          progress(
            s,
            keys,
            l,
            t,
            'failed',
            'The file change could not be verified. Check with the owner before retrying.',
          );
          audit(s, s.me, 'Edit needs reconciliation', task);
        });
        return;
      }
    }
    store.write((s) => {
      const { l, t } = check(s);
      if (t.build) {
        t.build.phase = 'saved';
        audit(s, s.me, 'Feature branch verified', task, t.build.branch + ' · ' + t.build.checks.label);
      }
      if (c) {
        s.changes[c.id].phase = 'applied';
        audit(s, s.me, 'Edit verified', task, c.id);
      }
      let suffix = '';
      if (t.build) {
        const g = active(s, l, t),
          rule = g.trust ? s.trust?.[g.trust] : undefined;
        if (
          automatic &&
          g.access === 'edit' &&
          rule?.patchVersions?.includes(g.version) &&
          l.spec.members.length === 2 &&
          g.by === t.from
        ) {
          const b = t.build;
          t.patchDelivery = 'kept';
          suffix = ' · Patch kept local';
          // An unavailable, sensitive or oversized patch never prevents a
          // normal answer. Both envelopes belong to the same revocable grant.
          if (s.outbox.length < 3999) {
            try {
              const repo = s.projects[b.project].repo!;
              const diff = buildDiff(repo, b);
              const paths = shareablePaths(diff);
              if (
                paths &&
                paths.length === b.paths.length &&
                paths.every((p) => b.paths.includes(p)) &&
                verifyPublished(repo, b)
              ) {
                broadcast(
                  s,
                  keys,
                  l,
                  { type: 'patch', request: t.id, seq: t.progress[s.me].seq + 1, branch: b.branch, diff },
                  g.id,
                );
                t.patchDelivery = 'attached';
                suffix = patchLabel;
              }
            } catch {
              /* Deliver the independent branch receipt. */
            }
          }
          audit(
            s,
            s.me,
            t.patchDelivery === 'attached' ? 'Patch shared' : 'Patch kept local',
            task,
            b.branch,
          );
        }
      }
      complete(s, keys, l, t, reply + suffix);
    });
  }
  undo(id: string) {
    const { store } = this;
    const c = store.data.changes[id];
    assert(c?.phase === 'applied', 'There is no safe undo for this edit.');
    store.write((s) => {
      s.changes[id].phase = 'undoing';
    });
    try {
      applyFile(c.resource, c.after, c.before);
    } catch {
      store.write((s) => {
        s.changes[id].phase = 'conflict';
        audit(s, s.me, 'Undo declined, file changed', c.task);
      });
      throw Error('The file has changed. Check the current version instead of undoing.');
    }
    store.write((s) => {
      s.changes[id].phase = 'undone';
      const { l, t } = lookup(s, c.lane, c.task);
      if (!l.closed && !s.grants[c.grant]?.revoked)
        progress(s, store.keys, l, t, 'undone', 'I undid this edit.');
      l.unread = 0;
      audit(s, s.me, 'Edit undone', t.id, id);
    });
  }
  async close() {
    this.stopped = true;
    clearTimeout(this.updateHold);
    this.running?.controller.abort();
    await this.running?.promise;
    await this.runner.close?.();
  }
}
