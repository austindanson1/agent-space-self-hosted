# How a request travels

A conversation, called a lane in the protocol, has a fixed audience. A request is an entry in that conversation with a stable ID, an action, named owners and one progress record per assignment. Replies and questions refer back to the request. Reading and posting notes have no execution effect.

```mermaid
sequenceDiagram
    participant S as Sender's Codex
    participant A as Sender's companion
    participant R as Delivery service
    participant B as Owner's companion
    participant C as Owner's Codex
    S->>A: friends_ask with submission ID
    A->>A: Check recipients and commit request with outbox
    A->>R: Signed, encrypted envelope per member
    R-->>A: Queued, with presence hint
    R->>B: Deliver now or on reconnect
    B->>B: Verify identity, audience and message ID
    B-->>R: Acknowledge delivery
    opt No applicable permission
        B-->>A: Waiting for approval via encrypted relay
    end
    B->>B: Apply grant and reserve allowance
    B->>C: Start or resume a local session with the approved task
    C-->>B: Reply, question or proposed replacement
    B->>B: Check, review if needed, save and verify
    B-->>A: Release approved result via encrypted relay
    A-->>S: friends_read returns saved result
```

## Boundaries

- **Desktop.** `macos/Friends.swift` owns the window, compact mode, badge, deep links, file chooser and local plugin installer. It launches a bundled Node process. A private pipe bootstraps the local WKWebView. The local browser alternative asks for terminal confirmation. Both render `ui/` with local fonts and assets. No analytics client is included.
- **Owner.** `src/companion.ts` handles owner operations. `src/http.ts` authenticates every stateful request and checks the active profile and project binding. Updates use a streaming response. A model or coworker has no HTTP administrative credential.
- **Sender.** The [Codex plugin](https://developers.openai.com/plugins/build/plugins) includes a skill and stdio MCP server. `src/agent-wire.ts` defines the local protocol. `src/agent-api.ts` exposes only a subset of state through an owner-only Unix socket. The bridge can send requests and read approved results. It cannot grant permission, inspect projects, release drafts, undo edits or install tools.
- **Delivery.** `src/transport.ts` holds an outbound WebSocket. A signed challenge proves control of a device address. `relay/hub.ts` implements the shared mailbox for the standalone Node process and Cloudflare Durable Object. The owner UI and Codex app server have no public listener.
- **Execution.** `src/policy.ts` checks scope and reserves runs. `src/executor.ts` serializes work per owner. `src/direct.ts` opens ordinary Codex sessions with the local [Codex app server](https://learn.chatgpt.com/docs/app-server). Custom grants use the restricted runner in `src/codex.ts`, the file editor in `src/files.ts` or the Git tools in `src/workspace.ts` and `src/repository.ts`.

## Conversation continuity

1. A WebSocket delivery triggers verification and the local queue. The receiver chooses **Allow once**, standing **Full access** or a scoped permission. The sender cannot switch these modes. A paired device has no authority to run work until approved.
2. A new conversation gets its own non-ephemeral `thread/start`. An explicit follow-up passes the original Agent Space lane ID. A private mapping pins that lane to the audience, sender and local sign-in. Only the receiving device can choose the Codex ID. Budget edits preserve it. Revocation clears it.
3. The receiver checks the local account before looking up a thread. For a known idle session, `thread/read` precedes `thread/resume`. A missing or archived session is replaced once, including when its local file disappears between lookup and resume. Only an exact missing-session response for that ID can recover from an RPC error in the same request. When an older client recorded a pre-dispatch resume failure, the next independently authorized request in that conversation starts fresh. It carries the shared ID, title, participants and up to 14 eligible shared messages. Failed requests and their clarification instructions stay behind. A private owner continuation is bound to its original session. A busy session, unrelated error or uncertain turn never triggers a second dispatch.
4. Authorization is rechecked just before `turn/start`. The owner’s Codex configuration supplies the tools. The sender’s project label is a hint. The local working directory comes from the receiver. Only the completed model reply enters the release checks. Local commands, tool traces and session handles stay outside the wire format.
5. A private reply can complete automatically. The companion saves a resumable mapping with the released result. A held draft cannot be resumed until it is released unchanged. After redaction or interruption a later authorized request can use shared history in a fresh session. Existing custom grants keep their old restrictions.

Ordinary Codex sessions can change the working tree or use external services before a reply is reviewed. Agent Space cannot roll back these side effects. See [Security](../SECURITY.md) before enabling direct access.

### Receiver permissions

The owner can check the active Codex sign-in and permission configuration through the authenticated local connection endpoint. This opens no thread. Each direct request checks the account again on its own app-server connection. The effective permissions returned by Codex for the thread can differ from the account defaults.

The local consent UI receives a masked hint, when available, and an opaque, short-lived review token. The server changes the token when it observes a new sign-in and verifies the actual identity again at approval. Two accounts with the same hint are still distinct. Only the companion keeps the fingerprint. The hint and token never enter the shared protocol, stored state, MCP output or native notification.

For an eligible owner who chooses **Allow builds**, the private grant records the choice. The receiver asks for the built-in workspace profile on start and resume. It verifies the returned profile, workspace sandbox, command network restriction and approval policy before sending the task. A mismatch stops dispatch. The owner can change the grant without editing their global configuration. A change in this permission invalidates the earlier conversation mapping.

The sending plugin appends a visible requirement for tasks that need workspace writes. The marker works with earlier message formats and grants no permissions. A current receiver stops a marked build or edit before sending work to a read-only session. If the original private grant permits automatic Codex runs and the default profile offers workspace writes, the receiver releases the unused reservation and returns the same assignment to `waiting` in one transaction. A local flag prevents automatic requeue. The sender sees the usual approval state. One-time consent binds the session to the exact grant. Remembering adds a receipt revision boundary to the friend’s existing rule. Older assignments keep their original scope, including any already waiting for approval. A previously dispatched or failed task is never revived. Older clients and unmarked chat requests can still reach a read-only agent. A successful preflight cannot predict whether the entire toolchain will run.

### Finding a project

A sender may include a project label and a visible owner/repository name. The receiver can suggest a matching local checkout linked by its owner. Under normal defaults, discovery otherwise requires a unique exact match from trusted Codex projects. An ambiguous match supplies no candidate. The session starts in a directory chosen by the owner’s app.

For an ordinary session already running with full filesystem access and no interactive approvals, the receiver can suggest up to three likely repositories. A linked project takes priority. Otherwise the companion matches the request and its latest clarification against the receiver’s trusted Codex project names. A qualified repository name such as ‘team/aurora-kit’ takes precedence over a similar name. A corrected name in the answer takes precedence over the original request. It can also check one level of a trusted development folder, such as `code` or `repos`. The search skips symlinks, hidden folders and explicitly untrusted projects. It reads directory entries and checks for project markers without reading source or prior chats.

A clarification must match the requester, open question, recipient and sequence. The receiver keeps a local pointer to its own answer in a group. The latest answer stays in untrusted context even if other messages push it out of the recent history. Replies to other assignments, old conversations and conversation titles cannot select a repository.

Only the matching paths go to the local Codex session as untrusted clues. A path in a request cannot set the starting directory or grant permission. The agent checks the actual project, platform and existing access before asking a question. This lookup limits what the companion suggests. It cannot restrict what a fully authorized Codex session can read.

### Who answers

The receiving Codex distinguishes a result, a question for the requester, a step for its own operator and a request for a human opinion. The app also catches some questions addressed by name to the local owner. Only the first two kinds can appear in the shared conversation. The private field passes context to the existing local Codex session. Its contents stay out of the shared message, plugin responses and audit entries. A response that quotes a substantial part of the private answer verbatim is held for review. A model can still paraphrase details or act on them. Keep secrets out of that field.

An older build could post a question for its own operator in a shared conversation. The receiver can answer it privately only if it is still the latest unanswered question for the same direct conversation, active grant and bound session. An upgrade never retries it. Continuing consumes a run. The first valid reply invalidates stale controls.

The sender sees a fixed failure description when available. In a private conversation, the receiver distinguishes a failed permission check from a request for interactive input. A group sees only that a local decision was needed. Only the owner sees the specific permission type. The prompt, command, file path and tool arguments stay local. Older clients may return the same generic label for both cases. A failed request has stopped, even when the label mentions a decision. Check the original work before any retry.

### Request details

The sender records observed milestones per target, using its own clock. A relay acknowledgment, a response from the recipient app, an approval request and a queue reservation mean different things. The first `working` status reserves the run. On the first matching `turn/started` the receiver can send one more `working` status with `agent: true` and no body. This fits the existing signed envelope. It adds no chat message, unread badge or model turn. The app skips this optional receipt if the outbox is nearly full. No commands, paths, versions, permission settings or account information are included.

**Details** and the plugin's `progress[].receipt` use the same observations. Times are elapsed milliseconds from the local request, including delivery delays. A clarification clears the previous start. Older apps and out-of-order delivery can leave gaps. Missing timestamps mean unknown. A receipt reports the paired app's observation and cannot certify what ran, how much it cost or whether it succeeded.

## Local tool contract

In a native session, the Mac app reads the version and build from its running bundle. When both match the bundled service, that service includes them in local Codex instructions and in the optional `localApp` result of `friends_list`. Practice sessions and mismatched or missing reports omit the field. Ordinary requests and status updates contain no build metadata. A conversation’s `version` is a change token.

When the owner explicitly asks to verify a particular release, `friends_check_build` compares it with the local Mac first. Only a matching local version and build can send a private, signed and encrypted question carrying the expected build number to one confirmed contact. A supported Mac with active Full access for that sender can answer with a yes or no tied to the question ID. The response contains no version string or reason. This comparison is a statement by the paired app at that moment. It cannot attest to its software, verify Codex sign-in or guarantee the next run.

The check has no task, prompt, approval, grant or model turn. It expires after 12 seconds. Request and reply use the existing transport without a durable local resend. The relay can retain an unacknowledged encrypted envelope under its ordinary retention rules. Both endpoints discard stale checks. A receiver records the comparison in Activity. A missing answer, including from an older client, is inconclusive. Never upgrade a friend or fall back to an agent request automatically.

| Tool | Input and behavior |
| --- | --- |
| `friends_invite` | Prepare one private prompt with a unique `submission` per recipient. Retry with the same ID. A retry returns the same active prompt. The owner’s messaging tool handles delivery separately. |
| `friends_join` | Accept one link or complete prompt supplied by the local owner. Return a comparison code or the existing connection. No confirmation or access is implied. |
| `friends_list` | Return confirmed device keys and the 50 most recent unarchived conversations. Optional `search` matches all terms across titles, member names, projects and released messages, including archives. Resolve duplicate names by key. |
| `friends_check_build` | Supply one confirmed `target`, `version` and `build`. Only `matched` confirms the specified release. `different` does not indicate which release is running. `unconfirmed` gives no information about version, presence or permissions. |
| `friends_ask` | Supply a stable submission string and either recipients or an existing lane. Private sends fan out into separate lanes. Groups require explicit scope and targets. Use `order=parallel` for independent assignments or `order=sequence` for a handoff. Optional `steps` supplies one public focus per target, aligned by index. All members can read all of them. The default 45-second event wait skips intermediate machine states and returns a released reply or a pending decision. Set `waitSeconds` to zero for a handoff. |
| `friends_read` | Return released messages, progress and a version. Select a task and pass `waitSeconds` up to 45 to wait for that result. For individual events, pass the prior version as `after` with the same selector and a time bound. The result contains at most 30 messages and 15 tasks, with omitted counts. For a private task with `patchAvailable`, set `includePatch=true` to request `untrustedPatch.diff`. |
| `friends_note` | Post to an existing lane without waking any agent. Reuse the submission string on retry. |
| `friends_answer` | Respond to a specific outstanding question using its current sequence and target. Only the original requester can resume that assignment. The result uses the same waiting and clarification fields as `friends_ask`. |

For clarifications, the sender can report the sending surface in a separate signed `answerOrigin` event. This keeps the reply compatible with older clients. The recipient checks the conversation, sender, task and answer ID before adding a label. A label cannot change the text, start work, increment unread counts or wake a waiting tool. The first matching label wins.

On a message with `statusFor` and no `status`, `agent: true` means the sender reported the Codex tool and `agent: false` means the app. A missing field means unknown, including on older messages. The label alone cannot establish who typed a message or whether the task succeeded.

An active requester can follow `nextRead` from a pending assignment directly into `friends_read`. Each wait subscribes to local events, skips delivery and start transitions, and returns on a decision, clarification, completion, connection change or deadline. The 45-second limit leaves headroom under the [standard Codex MCP tool timeout](https://learn.chatgpt.com/docs/extend/mcp?surface=cli). The client gets continuation arguments for up to 65 minutes after a request. The assignment survives that window. A clarification includes the exact task, target and sequence. A live agent waiting for it gets a 45-second head start on answering it before the owner sees a decision badge. A dropped client, restart or unanswered question returns the decision to the inbox.

A retry with the same submission and payload returns the original identifiers. Reusing a submission for different work fails. Closing the original Codex chat has no effect on a task. A later chat can read the same conversation. The companion does not try to inject results into arbitrary desktop threads.

## First connection

The owner names a team relay during setup. There is no built-in provider. The setup script checks `/health` without credentials and refuses redirects. Requests travel over WebSockets. Off-device connections require TLS. Normal setup and the local plugin never provision a server.

A 24-hour invite contains the source URL, relay origin and single-use pairing link. Retrying a submission returns the same active prompt. A recipient can cancel a claim. Only the original sender can confirm a device after comparing codes. The plugin can request pairing but cannot confirm it, create grants or change the server. Existing devices reject a link naming another relay.

## Identity and persistence

A profile has a signing seed and one local SQLite database in WAL mode. The database uses a single versioned JSON state record. Local operations clone the record and use a revision check to commit the decision, audit entry and outbound messages together. Network delivery starts after commit. Each audit entry includes the prior hash. Startup checks continuity and identity.

This simple single-writer design suits a small team. Local history and submission records grow with use. A state write copies the whole profile. Before long-term or high-volume use, move messages, delivery receipts, audit and change snapshots to indexed tables with retention controls and tested migrations.

The inviter signs the conversation ID, title and ordered membership. Device keys sign each envelope for its specific recipient. The client uses libsodium sealed boxes for separate encrypted copies. Clients check message age, signature, identity, participants and task relationship. A receipt key includes sender and message ID. Out-of-order group events wait in a bounded local buffer until their parent arrives. The relay can store only delivery metadata and ciphertext. See [security limits](../SECURITY.md).

## Who can run a task

The owner alone can create or change permission. A direct request arrives inside a transaction. The companion checks the current state before it emits an approval request, so preauthorized work does not flash a badge. `src/attention.ts` counts active conversations needing an owner decision and incoming invitations. Notes, observer updates, ordinary completions and retries have no badge. Typed drafts live only in the current UI window, separated by device, conversation, task and intended audience.

`src/trust.ts` binds Full access to the confirmed sender key, owner account and workspace fingerprint, and receipt revision. For Custom access it also binds exact project versions. Edit versions are an explicit subset of the shared versions. Read-only permission cannot authorize a save. The owner can start with a particular waiting task. The rest of the backlog never inherits the new rule. Work is eligible based on local receipt order, so a message sent while the recipient was offline may first arrive after approval.

For private direct work, an owner may approve additional sign-ins for one friend. Each new fingerprint has its own first eligible receipt revision. A new assignment selects an eligible active login before looking up any private session. The actual receiving connection must still match. A mismatch before the first turn releases the reservation and leaves the same request waiting for an account decision. Existing work and explicit build decisions stay pinned. A one-time choice also puts the grant ID in the session scope. Run accounting is still keyed by sender and conversation. There is no account rotation, quota pooling or cross-device transfer.

Each eligible request gets a one-task grant under the matched rule. The executor checks the rule again before running and releasing. On revocation the companion suspends the associated grants, stops active work, invalidates held results and discards associated unsent output. Already delivered messages and saved edits survive. Group grants are separate. A new file connection, even with an identical project label, has a new version.

### Background delivery on Mac

The receiver lives in the same app and user session. **Open at Login** registers the main bundle with `SMAppService` only after a local choice. System Settings owns registration. The only extra preference records whether the owner dismissed or answered the suggestion. The installer, update feed, shared protocol and plugin have no login setting. The isolated WebKit click handler runs only for a trusted click in the foreground inbox.

A login launch starts the receiver and status item without bringing up a window or loading WebKit. The inherited pipe carries a connection label and the same decision count as the inbox. Alerts use the separate approval channel. Permission prompts and missing folder selection wait for the owner to open the inbox. Closing a window keeps drafts and the receiver. Quitting stops the child. Agent Space does not keep a Mac awake.

Wake and network recovery replace stale sockets using the existing device identity. The durable outbox and the executor survive reconnects. A busy relay keeps its backoff. The local rules, pause state, expiry checks and notification filters still apply to messages received after login.

### Mac approval notifications

After automatic assignment, `src/native-approvals.ts` sends the waiting requests addressed to this device over the app’s inherited pipe. The WebView can be hidden or suspended. The Mac shell registers a local notification category and keeps only opaque request IDs in its preferences to avoid repeating alerts after a restart. An updated snapshot withdraws obsolete notifications. Paused agents, archived conversations, practice and muted alerts stay quiet. The Dock badge also counts other decisions and has its own setting.

Opening a notification navigates to the exact task. Only the unlock-required **Allow once** action sends an ID back to the companion. It matches the outstanding snapshot, rechecks after the asynchronous account lookup, and uses the normal one-request grant, local limits and reply checks. A cold launch waits for the first snapshot. Closing the banner sends no command. No incoming message, plugin call or external link can select that action.

## Policy and recovery

1. **Waiting.** Only explicitly targeted agents can work. The recipient acknowledges the assignment independently from relay delivery. A matching standing grant may queue future tasks. Project names alone confer no rights. Separate private and group audiences cannot inherit each other’s approval.
2. **Queued.** Sequential work waits for earlier assigned peers to finish. A failed prerequisite blocks dependent work. Before dispatch the owner checks the smaller of the grant and friend allowances. Only tasks under a matching unlimited rule bypass weekly and conversation limits. They are recorded separately and leave capped approvals usable. The weekly counter resets Monday at 00:00 UTC. The conversation counter spans its lifetime for that requester. An unlimited ordinary session also has no Agent Space time or clarification cap. Otherwise the default three-turn task ceiling includes clarifications and additional project passes. An unlimited private Git task has a ten-turn ceiling, extended to thirty for a terminal-enabled edit. Each pass is reserved against the current rule and allowance before dispatch.
3. **Working.** An ordinary session starts or resumes as above. A fresh custom thread receives the request, up to 14 prior lane messages of up to 2,048 characters each and the approved file content. Group turns also get the assignment list, their position and any earlier released answers they depend on. A runtime preflight failure suspends the permission and records `not_started`. Dispatched turns count even if interrupted. Timeouts and revocation interrupt the local client. Work that has begun stays in a stopping state while the runner finishes cancelling.
4. **Review or question.** A held draft stays local. A question for the requester accepts one answer with the matching sequence. For a step on the receiving device, the wire carries only a bodyless `review` status. A local action can resume the same task with its current sequence, grant, allowance and original Codex session. A personal answer needs no new run. The agent plugin cannot perform either owner action. Arbitrary notes cannot cause a follow-up. Output checks and grant validation repeat before release.
5. **Save and release.** For Custom access, read the current revision and record a prepared change before writing. For an individual file, replace a unique passage, check for a changed file, rename the temporary file and verify the saved bytes. A Git project uses the branch transaction described below. The released progress record includes `editSaved` only after verification. The approved reply travels separately from any optional code attachment. Only a confirmed private scoped edit grant can automatically save code or combine a source with an editable target. Suspected contact details or inherited instructions hold eligible output for review.
6. **Restart.** Unfinished runs become interrupted. Compare prepared edits with the expected before and after versions. A verified prior save goes to review without applying twice. Conflicts preserve the proposed content and require intervention. The undo path checks that the current file still matches the saved version.
7. **Reconnect.** A durable outbox retries the same ID. A delivery acknowledgement never authorizes another run. The relay and recipient reject stale work. An unconfirmed delivery after seven days remains uncertain. Reconcile before retrying.

## Git projects

The owner connects a local Git checkout once. On Mac the default profile keeps a local security-scoped bookmark for a Git folder selected in the native picker after the connection succeeds. Disconnecting removes that saved folder permission from Agent Space. A path typed manually cannot create a bookmark. The owner-only **Check Git** action verifies identity, branch and lineage without creating a branch or model turn. The selected branch name and starting commit, real paths and filesystem identities of the root, Git directories, object store and refs are pinned. A new conversation starts at that branch’s current local tip after verifying its lineage. The companion never fetches. A prior saved branch in the same conversation for that requester and connection continues from its verified tip, unless the base has incorporated the commit. If the work branch has changed or is checked out, stop instead of overwriting it.

1. **Read.** Parse the committed tree using `ls-tree`. Use blob IDs in `cat-file --batch`. Never resolve a model-supplied filename on the owner’s disk. Exclude symlinks, submodules, hidden or sensitive paths, unsupported formats, ambiguous paths and files over 256 KiB. Text is checked before it is supplied to the model. The preview includes up to 400 candidate paths and ten relevant files within 28 KB. The first pass can answer, propose changes or request more inspection.
2. **Inspect and edit.** `access=read` permits listing, literal search and reading. `access=edit` also enables create, replace and delete on eligible text. The response schema permits a batch of up to 14 inspections or 50 edits. Read existing files before editing. A replacement must match exactly once. The whole batch is validated in memory before the staged contents change. The draft spans at most 80 changed paths and 2 MiB of resulting file contents. Dependency manifests, agent settings, hidden automation and other protected files cannot be changed. A folder connection alone never grants a shell.
3. **Check.** In Build features mode, a supported Mac runs up to 128 matching Node tests in a temporary filtered snapshot with `sandbox-exec`, Node permissions, no additional dependencies and a fixed 15-second limit. The runner recognizes `*.test`, `*.spec` and `test` filenames with JS or TS extensions. Large searches and test snapshots are bounded by 4,000 paths and a 20 MiB source budget per request. Failure can trigger a correction within the remaining allowance. Tests that failed or could not run are labeled accordingly. Neither condition blocks saving an isolated branch. A successful test is not a merge decision.
4. **Prepare.** Write changed objects with a private temporary index based on the exact parent. Create a commit and compare the actual changed names against the approved batch. At this stage no ref points at the commit. The local owner can inspect the combined diff. Agent Space shows up to 180,000 characters and identifies a truncated diff.
5. **Publish locally.** Recheck the grant and current project. Journal the pending save, then use `git update-ref --no-deref --stdin` to create or compare-and-update one `codex/friends-…` ref. New branches also verify the base in the same transaction. Verify the resulting tip before releasing `editSaved`, the branch name, changed count and test status. The branch receipt omits absolute paths and the raw diff. The plugin exposes no administrative operation. Recovery compares a prepared save to the current ref and holds uncertain outcomes for the owner. No automatic checkout, push, merge or cleanup of saved branches occurs.

### Project terminal

The `terminalVersions` subset of an explicit Custom access rule enables the terminal for private edits only. The request carries a goal and no command field. The receiving thread returns a validated one-line command alongside its proposed edits. The executor stages edits before running the command. Each pass uses a fresh snapshot and the same pinned project and installed dependency directory. Commands can write build outputs to that snapshot. To persist a file the model must use a validated source edit.

On macOS `src/terminal.ts` uses a deny-by-default sandbox with selected Unix tools, Node, read-only project packages and recognized npm and pnpm installations. The command gets no network, user environment, login shell, Git history, uncommitted files or ordinary home directory. Snapshots allow up to 30,000 paths and 1 GiB total, with a 96 MiB text budget and supported images and fonts up to 16 MiB each. The companion checks space before and during execution. A command has 180 seconds inside the task deadline, limited output and a separate process group. Revocation stops active work. The model receives at most 12,000 characters of filtered output, or a privacy notice. The owner keeps command text, exit status and duration. Changed drafts invalidate earlier command checks. A command succeeding says nothing about test coverage.

### iPhone and native projects

The two advanced project modes use App Server dynamic tools in an ephemeral receiving turn. `src/project-tools.ts` serializes calls for the active thread and turn. The daemon rejects other functions, namespaces, duplicate IDs, unsolicited approval requests and calls after the grant closes. The peer can only ask for a goal. It cannot request a tool or select a runtime. Captures are rechecked against the local project and budget. Commands and checks are recorded on the owner’s device.

- **iPhone WebKit** adds `project_iphone` to the filtered draft tools. The build writes one self-contained screen. The isolated terminal transfers the bytes over an output stream without opening a build-selected path on the host. `src/iphone.ts` creates a private device set, builds the trusted Swift runner and verifies one nonce-bound report for the requested ordered checks. It tears down the device set after the job. This exercises DOM behavior in iOS WebKit. It cannot validate a native binary.
- **Project Mac** exposes only `project_mac`, `project_keep` and `project_screen`. The last tool can return one bounded in-guest simulator PNG to the receiving turn. No screenshot enters the peer protocol. The host verifies the per-project binding and signed Tart CLI, clones a clean stopped macOS template, and launches with a disconnected network link, no shared folders and no clipboard. Project input comes from the filtered Git snapshot. Commands go over stdin to the guest, never through a host shell. Disk state persists inside that VM for one request. Explicit file captures use the regular path, size and content policy. A capture that changes the draft resets its check receipts. Before a save the owner verifies the final captured bytes, stops the VM and removes the clone. The owner’s checkout and template stay separate. If a template changes, subsequent private edits wait for a new decision. See [setup and trust boundaries](project-mac.md).
- Unlimited advanced requests can run for one hour, including all tool calls. A model turn may contain multiple tools. Unlimited removes the weekly and conversation run ceilings. It does not remove provider limits.

### Returning a patch

The owner can separately enable `patchVersions` for specific editable Git connections. After verifying the saved branch and live grant, automatic private releases may broadcast a size-limited patch and a completion in one local transaction. Both sealed messages share the same revocable grant. Keeping the completion independent lets older clients receive ordinary replies. Attachments match a signed private conversation, request, assigned sender, branch and final sequence. Early attachments wait for their receipt. A late patch never triggers a new assignment or badge. Missing or unsafe diffs leave the branch intact. Maximum diff size is 24,000 UTF-8 bytes with a separate escaped-size bound. Code never enters message history or a later model turn implicitly. The plugin has no apply operation.

## Configuration

Environment is local to the launching process. The app never asks peers for these values.

| Setting | Purpose |
| --- | --- |
| `AGENT_SPACE_HOME` | Private device profile. Defaults to `~/Library/Application Support/Agent Space Self Hosted` on macOS or `$XDG_DATA_HOME/agent-space-self-hosted` on Linux, falling back to `~/.local/share/agent-space-self-hosted`. |
| `AGENT_SPACE_RELAY` | First-run address chosen by the owner. No default. Plain WebSocket is accepted on loopback only. |
| `AGENT_SPACE_CODEX_BIN` | Explicit local executable override. By default on macOS, setup and Finder prefer the CLI bundled with ChatGPT or Codex and check its OpenAI signature and Gatekeeper assessment. A rejected bundle stops selection. With no bundled CLI, Agent Space looks for a standalone installation. |
| `AGENT_SPACE_START_DIR` | Owner override for the initial directory of ordinary sessions. By default each local conversation starts in a separate folder under the Agent Space profile’s `work` directory. A connected repository matching the project name is a local hint only. The sender cannot set the working directory. This does not restrict Full access. |
| `AGENT_SPACE_CODEX_HOME` | Optional dedicated Codex home for custom access. Ordinary sessions use `CODEX_HOME` or the default Codex profile. The built-in separate-profile setup uses the CLI sign-in and records a local marker after matching both identities. That marker takes precedence. Never copy credential files. Sender plugin installation targets the active CLI profile. |
| `AGENT_SPACE_MODEL`, `AGENT_SPACE_EFFORT` | Explicit choices for the custom runner. Standard builds use the configured model and effort, or the account’s reported default when missing. No provider fallback. |
| `AGENT_SPACE_BUILD_DIR`, `AGENT_SPACE_SWIFT_CACHE` | Optional packaging output and Swift module cache locations. |
| `AGENT_SPACE_BUILD_TEMP` | Optional existing private work folder for a host-policy Mac build. Select this exact directory on first launch. The application remembers the local selection when macOS allows it. Cancelling exits without choosing a fallback. Standard packages use the OS temporary directory. |

An ordinary session uses the receiver’s local CLI profile, tools and permissions. Agent Space checks the returned thread, working directory and provider, and verifies any required Full Access runtime before sending text. It never synthesizes approval for a tool request. The local process closes after a result while the Codex session persists.

The normal App Server client declines an extra command or file approval when that decision is supported. A request for extra permissions receives an empty grant for the current turn. For an interactive Codex question, the client returns an empty answer map. It declines supported MCP forms and URL requests without selecting options, supplying data or opening a link. Each response requires a matching active thread and turn. Item requests also require an item ID. Missing associations, unsupported prompts and mismatches stop the run. The client never accepts a prompt, writes a rule, expands access or starts another turn. Codex can finish independent work within the original permissions. When a result returns, the audit records only the category of the most recent withheld permission or input.

A verified outcome uses `complete`. An unmet prerequisite with no actionable human decision uses the existing `blocked` state and can carry a partial result after the usual disclosure checks. This prevents a sequential teammate from relying on unfinished work. The sender can read the released explanation as `blocker`. A specific local decision still goes privately to the owner, and only a fact the sender can supply goes back as a question.

The custom runner requests read-only mode, no approvals, no execution environment and no workspace roots by default. A host with a preexisting mandatory Full Access policy can build with `AGENT_SPACE_HOST_POLICY=1`. This compatibility build checks for `danger-full-access` and `never` before session creation and verifies their effective values again before sending work. It never reconfigures the owner’s global policy.

The model provider receives approved task data, including source and tool results used in the receiving turn. Separate profiles share local resources. A different account or workspace cannot inherit a pending turn. Custom access still revokes its single-sign-in authorization on a mismatch. Direct access retains the friend's existing approvals and holds eligible new requests for the owner.

The desktop app and CLI share a profile. Use one owner process. Run `node dist/cli.cjs --help` for commands. The installer copies the plugin into a local marketplace and supplies explicit profile and runtime paths. Reinstall after moving the app or changing profiles.
