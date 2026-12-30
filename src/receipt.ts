import { RunFailure } from './run-failure.ts';
import type { Progress } from './model.ts';

// Measure from the local copy of the request. The two clocks needn't agree.
// A missing checkpoint means unconfirmed, including on older peers. Don't
// synthesize a start from a reservation, result, device setting or message.
export function requestReceipt(at: number, p: Progress) {
  const elapsed = (time?: number) => (time === undefined ? undefined : Math.max(0, time - at));
  const receipt = p.receipt;
  return {
    relayMs: elapsed(p.delivery?.at),
    deviceMs: elapsed(receipt?.device),
    approvalRequestedMs: elapsed(receipt?.approval),
    queuedMs: elapsed(receipt?.queued),
    preparingMs: elapsed(receipt?.preparing),
    codexStartedMs: elapsed(receipt?.codex),
    lastStatusMs: elapsed(p.received),
  };
}

// Decode only fixed app notices, never keywords in a coworker's prose.
// No new wire fields. An older peer can omit the start *and* the reason.
const notStarted = new Map<string, string>([
  [new RunFailure('setup').notice(false), 'codex_unavailable'],
  [new RunFailure('busy').notice(false), 'busy'],
  [new RunFailure('resume').notice(false), 'resume'],
  [new RunFailure('session').notice(false), 'session'],
  [new RunFailure('project').notice(false), 'project_link'],
  [new RunFailure('workspace').notice(false, 'private'), 'workspace_access'],
  [new RunFailure('workspace').notice(false), 'local_access'],
  ['The run didn’t start. The owner can check the request in Agent Space.', 'preparation'],
] as const);
const beforeStartHelp = new Map<string, string>([
  ['busy', 'Let the current turn finish.'],
  ['workspace_access', 'The owner can review workspace access in Friends. No model turn was used.'],
  ['project_link', 'The owner can reconnect the project in Agent Space.'],
  ['resume', 'The owner can check the original session in Codex.'],
]);
const timeoutNotice = 'The request timed out. Check for existing work before retrying.';
const issue = new Map<string, string>([
  [new RunFailure('command').notice(true, 'private'), 'local_permission'],
  [new RunFailure('input').notice(true, 'private'), 'interactive_input'],
  [new RunFailure('command').notice(true, 'group'), 'local_decision'],
  ['Codex needs a local decision. Check with the owner before retrying.', 'local_decision'],
  [new RunFailure('restricted').notice(true), 'local_policy'],
  [new RunFailure('connection').notice(true), 'connection'],
  [new RunFailure('start').notice(true), 'dispatch'],
  [new RunFailure('reply').notice(true), 'reply'],
  [new RunFailure('setup').notice(true), 'codex_unavailable'],
  [new RunFailure('unsupported').notice(true), 'compatibility'],
  [new RunFailure('context').notice(true), 'context'],
  [timeoutNotice, 'timeout'],
]);

export function recovery(p: Progress) {
  if (p.state === 'blocked') {
    return {
      stage: p.receipt?.codex === undefined ? 'start_unconfirmed' : 'after_start',
      issue: 'blocked',
      next: 'Check the partial result before retrying.',
    };
  }
  if (p.state !== 'failed' && !(p.state === 'cancelled' && p.message === timeoutNotice)) return;
  const started = p.receipt?.codex !== undefined;
  const label = p.message ?? '';
  const before = notStarted.get(label);
  if (!started && before) {
    return {
      stage: 'not_started',
      issue: before,
      next: beforeStartHelp.get(before) ?? 'The owner can check Codex in Agent Space settings.',
    };
  }
  const cause = issue.get(label) ?? 'unknown';
  const local = ['local_decision', 'local_permission', 'local_policy', 'interactive_input'].includes(cause);
  return {
    stage: started ? 'after_start' : 'start_unconfirmed',
    issue: cause,
    next: local
      ? 'The owner can check this request in Agent Space. Don’t resend.'
      : 'Check for existing work before retrying.',
  };
}

export function failureStage(p: Progress) {
  switch (recovery(p)?.stage) {
    case 'not_started':
      return 'Didn’t start';
    case 'after_start':
      return 'Run interrupted';
    default:
      return 'Start unconfirmed';
  }
}
