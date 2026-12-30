import type {
  Access,
  GrantForm,
  Invite,
  LaneSpec,
  Limits,
  Person,
  RequestData,
  Status,
} from './protocol.ts';
export type Contact = Person & { confirmed: number; blocked: boolean; limit: number };
export type Pair = {
  id: string;
  other: Person;
  invite: Invite;
  side: 'incoming' | 'outgoing';
  code: string;
};
export type Source = { path: string; label: string; parentDev: string; parentIno: string };
export type Project = {
  id: string;
  name: string;
  repo?: import('./repository.ts').Repo;
  source?: Source;
  target?: Source;
  version: string;
};
export type Trust = {
  direct?: true;
  workFolder?: true;
  // An inline extension only covers private requests received after this revision.
  workFolderAfter?: number;
  id: string;
  by: string;
  versions: string[];
  editVersions: string[];
  terminals?: Record<string, string>;
  simulatorVersions?: string[];
  macs?: Record<string, string>;
  patchVersions?: string[];
  unlimited: boolean;
  limits: Limits;
  issued: number;
  sinceRev: number;
  accountKey?: string;
  // Per friend, local only. Each added sign-in is valid for future requests.
  approvedAccounts?: { key: string; sinceRev: number }[];
  revoked?: number;
};
export type Grant = GrantForm & {
  direct?: true;
  trust?: string;
  // An owner choice on this exact request, never part of a remote grant form.
  build?: 'once' | 'remember';
  accountChoice?: 'once' | 'remember';
  pendingAccountKey?: string;
  id: string;
  by: string;
  project: string;
  version: string;
  lane: string;
  request: string;
  accountKey?: string;
  audience: string[];
  files?: string[];
  access: Access;
  issued: number;
  revoked?: number;
};
export type Message = {
  id: string;
  from: string;
  at: number;
  body: string;
  agent?: boolean;
  request?: string;
  statusFor?: string;
  status?: Status;
};
export type Progress = {
  state: Status;
  editSaved?: true;
  seq: number;
  message?: string;
  received?: number;
  delivery?: { at: number; online: boolean };
  // Local observation times. Never put clocks or device metadata on the wire.
  receipt?: {
    device: number;
    approval?: number;
    queued?: number;
    preparing?: number;
    codex?: number;
  };
};
export type Task = {
  id: string;
  from: string;
  at: number;
  request: RequestData;
  receivedRev?: number;
  progress: Record<string, Progress>;
  grant?: string;
  buildApproval?: true;
  accountApproval?: true;
  sourceRevision?: string;
  commands?: import('./terminal.ts').CommandReceipt[];
  patch?: { branch: string; diff: string };
  patchDelivery?: 'attached' | 'kept';
  work?: { stage: import('./workspace.ts').WorkStage; files: number };
  build?: import('./repository.ts').Build;
  reason?: string;
  draft?: string;
  blockedReply?: true;
  question?: boolean;
  // Local pointer to the requester's last verified answer for this recipient.
  localAnswerId?: string;
  // A local step is never a message, draft, or answerable requester question.
  ownerStep?: 'owner_action' | 'owner_reply';
  change?: string;
  cancelled?: boolean;
  expires?: number;
  pendingAt?: number;
};
export type Lane = {
  spec: LaneSpec;
  messages: Message[];
  tasks: Record<string, Task>;
  updated: number;
  unread: number;
  closed?: boolean;
  archived?: boolean;
};
export type Run = {
  id: string;
  task: string;
  lane: string;
  friend: string;
  grant: string;
  start: number;
  end?: number;
  tokens?: number;
  continuations?: number[];
  // Local diagnostics only. No paths, settings files or identifiers.
  runtime?: import('./direct.ts').LocalRuntime;
  started?: boolean;
  unlimited?: true;
  outcome?: string;
};
export type Audit = {
  n: number;
  at: number;
  who: string;
  action: string;
  subject: string;
  note: string;
  prev: string;
  hash: string;
};
export type Change = {
  id: string;
  task: string;
  lane: string;
  grant: string;
  project: string;
  resource: Source;
  before: string;
  after: string;
  at: number;
  phase: 'proposed' | 'prepared' | 'applied' | 'undoing' | 'undone' | 'conflict';
};
export type Pending = {
  id: string;
  to: string;
  box: string;
  at: number;
  lane?: string;
  task?: string;
  grant?: string;
};
export type State = {
  localThreads?: Record<
    string,
    {
      thread: string;
      scope: string;
      awaiting?: string;
      trust?: string;
      workId?: string;
      ownerHint?: string;
    }
  >;
  name: string;
  relay: string;
  me: string;
  limits: Limits;
  initialized: boolean;
  contacts: Record<string, Contact>;
  pending: Record<string, Pair>;
  invitations: Record<string, Invite>;
  invitePrompts?: Record<string, { nonce: string; expires: number }>;
  joinedPrompts?: Record<string, { nonce: string; key: string; expires: number }>;
  lanes: Record<string, Lane>;
  projects: Record<string, Project>;
  grants: Record<string, Grant>;
  trust?: Record<string, Trust>;
  runs: Run[];
  changes: Record<string, Change>;
  audit: Audit[];
  outbox: Pending[];
  submissions?: Record<string, { fingerprint: string; lane: string; message: string }>;
  deferred?: { from: string; id: string; box: string; lane: string; at: number }[];
  received: Record<string, number>;
  rev: number;
  paused: boolean;
  badges?: boolean;
  approvalAlerts?: boolean;
};
export type InputFile = { source?: string; target?: string };
export type ModelInput = InputFile & {
  task: string;
  access: Access;
  project: string;
  history: { by: string; message: string; answersRequest?: true }[];
  group?: {
    requester: string;
    audience: string[];
    position: number;
    order: 'sequence' | 'parallel';
    assignments: { name: string; focus?: string; priorReply?: string }[];
  };
};
export type Proposal = {
  message: string;
  edit: null | { find: string; replace: string };
  tokens?: number;
  needsInput?: boolean;
  reviewRequired?: boolean;
};
export interface Runner {
  direct?: import('./direct.ts').DirectAgent;
  label: string;
  checksAccount?: boolean;
  run(
    input: ModelInput,
    signal: AbortSignal,
    authorize?: (identity: string) => void,
    workspace?: import('./workspace.ts').ProjectSession,
    onTurnStarted?: () => void,
  ): Promise<Proposal>;
  status?(): Promise<string>;
  account?(): Promise<string>;
  separate?: boolean;
  close?(): Promise<void>;
}
