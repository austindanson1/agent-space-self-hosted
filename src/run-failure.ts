// Only these fixed labels can leave the receiver. Never interpolate an RPC
// error, command, argument, account detail, path or model output into a label.
const local = {
  setup: 'Couldn’t open Codex. Check the local installation and sign-in.',
  profile: 'This Codex profile can’t take requests. Check the local provider and policy.',
  project: 'The linked Git checkout changed. Reconnect it in Projects.',
  workspace: 'Codex is read-only. This task needs to write files.',
  workspaceChoice: 'Codex couldn’t confirm the selected workspace permissions.',
  resume: 'Couldn’t resume this Codex session. Check the original session.',
  busy: 'This Codex session is busy. Let the current turn finish.',
  session: 'Couldn’t verify this Codex session. No message was sent.',
  start: 'Codex rejected the turn before confirming a start.',
  network: 'Codex asked for network approval. Check the session on this Mac.',
  command: 'Codex asked for command approval. Check the session on this Mac.',
  file: 'Codex asked for file approval. Check the session on this Mac.',
  permission: 'Codex asked for a local permission. Check the session on this Mac.',
  input: 'Codex requested an interactive response. Check the session on this Mac.',
  unsupported: 'Codex sent an unsupported request. Check the app and Codex versions.',
  signIn: 'Check your Codex sign-in before continuing.',
  usage: 'Codex reported a usage limit. Check your plan in Codex.',
  connection: 'Codex couldn’t maintain its service connection. Check the original session.',
  disconnected: 'Codex disconnected before confirming a result. Check the original session.',
  restricted: 'Codex couldn’t complete the action under the local rules. Check the session.',
  context: 'This Codex session is full. Start a new conversation with a short recap.',
  reply: 'Codex returned an unexpected reply format. Check the session before retrying.',
  turn: 'Codex stopped without a result. Check the session before retrying.',
} as const;
type Reason = keyof typeof local;
export class RunFailure extends Error {
  readonly reason: Reason;
  constructor(reason: Reason) {
    super(local[reason]);
    this.reason = reason;
  }
  // Dispatch is the boundary after which side effects must be assumed possible.
  notice(dispatched: boolean, audience: 'private' | 'group' = 'group') {
    switch (this.reason) {
      case 'busy':
        return 'The previous session is busy. This follow-up didn’t start.';
      case 'resume':
        return 'Codex couldn’t resume the session. This follow-up didn’t start.';
      case 'network':
      case 'command':
      case 'file':
      case 'permission':
      case 'input':
        if (audience !== 'private') return 'Codex needs a local decision. Work may be incomplete.';
        return this.reason === 'input'
          ? 'Codex stopped for an interactive answer. Work may be incomplete.'
          : 'Codex stopped at a local permission check. Work may be incomplete.';
      case 'unsupported':
        return 'Codex compatibility issue. The owner can check the request.';
      case 'workspace':
      case 'workspaceChoice':
        return audience === 'private'
          ? 'The owner needs to check workspace access. This run didn’t start.'
          : 'The owner needs to check local access. This run didn’t start.';
      case 'project':
        return 'The owner needs to check the project link. This run didn’t start.';
      case 'profile':
      case 'setup':
      case 'signIn':
      case 'usage':
        return dispatched
          ? 'Codex became unavailable. The owner can check the request.'
          : 'Codex is unavailable. This run didn’t start.';
      case 'restricted':
        return 'A local rule stopped Codex. Work may be incomplete.';
      case 'context':
        return 'This Codex conversation is full. Use a new conversation for future work.';
      case 'turn':
        return 'Codex stopped without a result. Work may be incomplete.';
      case 'connection':
      case 'disconnected':
        return 'Codex lost its connection before confirming a result.';
      case 'session':
        return 'Codex couldn’t open the session. This run didn’t start.';
      case 'start':
        return 'Codex didn’t confirm a start. Check for existing work before retrying.';
      case 'reply':
        return 'Unexpected reply format. Work may have finished.';
      default:
        return dispatched
          ? 'No result was confirmed. The owner can check the request before retrying.'
          : 'The run didn’t start. The owner can check the request in Agent Space.';
    }
  }
}

// Raised locally only before turn/start, after Codex reports both the
// effective read-only session and an available built-in workspace profile.
export class BuildApprovalRequired extends RunFailure {
  constructor() {
    super('workspace');
  }
}

export function serverRequestFailure(method: string, params: { networkApprovalContext?: unknown } | null) {
  switch (method) {
    case 'execCommandApproval':
    case 'item/commandExecution/requestApproval':
      return new RunFailure(params?.networkApprovalContext ? 'network' : 'command');
    case 'applyPatchApproval':
    case 'item/fileChange/requestApproval':
      return new RunFailure('file');
    case 'item/permissions/requestApproval':
      return new RunFailure('permission');
    case 'item/tool/requestUserInput':
    case 'mcpServer/elicitation/request':
      return new RunFailure('input');
    case 'account/chatgptAuthTokens/refresh':
      return new RunFailure('signIn');
    default:
      return new RunFailure('unsupported');
  }
}

export function turnFailure(info: unknown) {
  const code = typeof info === 'object' && info !== null ? Object.keys(info)[0] : info;
  switch (code) {
    case 'unauthorized':
      return new RunFailure('signIn');
    case 'sessionBudgetExceeded':
    case 'usageLimitExceeded':
    case 'rateLimitExceeded':
      return new RunFailure('usage');
    case 'contextWindowExceeded':
      return new RunFailure('context');
    case 'httpConnectionFailed':
    case 'responseStreamConnectionFailed':
    case 'responseStreamDisconnected':
      return new RunFailure('connection');
    case 'sandboxError':
    case 'inferenceHookDenied':
      return new RunFailure('restricted');
    default:
      return new RunFailure('turn');
  }
}
