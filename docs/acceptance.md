# Verify a release

Use fictional inputs, disposable profiles and independently controlled devices. Never use real customer data, re-pair an active device or grant a teammate access as a test shortcut.

## Local checks

```sh
npm ci --ignore-scripts
npm run check
npm audit
```

The check uses two compiled plugins, disposable companions and a local relay. It passes the exact install prompt between devices, retries pairing and checks that only the owner can confirm it. Pairing must leave both devices with zero grants and runs. A scripted Codex App Server asks for the repository, handles the answer in the original session and checks that the app grants no extra access. It writes and tests a small fixture, returns the result and verifies that a duplicate submission and a request after revocation start no new work. This exercises the transport and permission flow without spending a model turn.

On macOS run `npm run test:notifications`, `node --test tests/clipboard.integration.ts` and `npm run mac`. The default suite uses loopback and local test doubles. No model turns are needed. Check setup, inbox, handoff, access and the group audience in practice mode.

To check a two-way handoff without using a teammate’s Codex allowance, run this test on one machine. Two simulated devices with the same display name exchange requests through a local relay. Each keeps its own session. Replaying a submission must leave the run count unchanged. After one device turns off Full access, the next request to that device should prompt for approval. The other direction should stay quiet.

```sh
node --experimental-strip-types --test --test-name-pattern='two-way Full access' tests/direct.test.ts
```

For a release test of your own relay, follow [the relay guide](self-hosting.md). The command below runs against a local server. It creates three disposable devices, queues an offline request, exercises an authorized edit and a duplicate, revokes permission and delivers a group reply.

```sh
AGENT_SPACE_TEST_RELAY=ws://127.0.0.1:4761/ npm run test:relay
```

## Check a sign-in change

Use the disposable account fixtures in `tests/receiver.test.ts` and `tests/direct.test.ts`. Run them through `npm run check`.

1. Approve one sender. Switch workspaces under the same user. Verify the original request waits across restart with no thread, turn or usage. The sender should only see that approval is pending.
2. Check the owner window with two identical masked hints. Try saving the old form after switching. It must refuse the stale approval without replaying it.
3. Remember the second sign-in. Verify the chosen request runs once, an older pending task still waits, both sign-ins share the same caps and neither resumes the other's private session.
4. Try a one-time approval, an unrelated friend and a group. Verify no other standing permissions change. Turn off access and check that no prior sign-in can start a new run automatically.

To test multiple local profiles with the installed Codex CLI, run `npm run build` and `npm run test:profiles`. It creates five disposable Codex homes and registers a local marketplace in each. Both supported local plugin identifiers must resolve to the chosen inbox. Replaying a single submission across all five profiles must create one request, no incoming grants and no runs. The test never signs in.

## Check quiet startup on a Mac

After building the standard Mac app, run this in a signed-in desktop session. Adjust the path if you set a build directory.

```sh
AGENT_SPACE_LOGIN_BUILD="$PWD/build/Agent Space.app" npm run test:background
```

The test sends a login event through Launch Services to a disposable copy. It should receive one queued request without showing the inbox, granting permission or starting Codex. It leaves the Mac’s actual login items alone.

Check registration separately on an authorized test Mac with no existing entry. A fresh app can report `notFound` before its first registration. Verify **Open at Login** is available, choose it once and confirm macOS lists Agent Space. Reopen the app and confirm the switch stays on. On the next sign-in, check that only the menu bar icon appears. Remove the entry in System Settings and check that opening the app again leaves it off.

## Check an upgrade before handing out a new build

Send a long synthetic request between two test devices. Scroll to **Allow once** and let the read badge clear. The controls should stay put. On the sender, **Details** should show a device receipt and pending approval before the run, then a single Codex start and the result. Check that a subsequent question starts with a fresh receipt. Reopen the conversation to confirm the result survived. Never rely on a missing start receipt as permission to replay work.

Select the two versions’ **unpacked resources directories**, each containing the CLI and local marketplace. The first build issues a private invitation. Upgrade its sender, redeem from the other device and compare the codes. Exchange an offline message, then upgrade the second device. The test checks both identities, delivery, the conversation and the absence of new permissions or runs.

```sh
AGENT_SPACE_OLDER_BUILD="/path/to/old/Contents/Resources" \
AGENT_SPACE_CANDIDATE_BUILD="/path/to/new/Contents/Resources" \
npm run test:upgrade
```

For the Mac build comparison, point `AGENT_SPACE_OLDER_BUILD` at a compatible earlier Resources folder and run `npm run test:build-check` after building. Set `AGENT_SPACE_CANDIDATE_BUILD` to the new Resources folder to test the packaged candidate. Choose a build that predates the check for the silent-peer case. The same disposable pairing must confirm the new build even with the model executables removed, then stop replying after revocation. This test uses a scripted account at setup and passes the test bundle metadata to the service. It never launches a real Codex session.

Run the same handoff against the extracted packages, including an older sender with a new receiver. Both paths must point to trusted local builds.

```sh
AGENT_SPACE_SENDER_BUILD="/path/to/sender/Contents/Resources" \
AGENT_SPACE_CANDIDATE_BUILD="/path/to/receiver/Contents/Resources" \
npm run test:collaboration
```

For a portable source build, omit both build variables. Run `npm run build` followed by `npm run test:collaboration` in your checkout. This test uses a private loopback relay. Use `test:relay` to check your own server separately. A package test does not prove a graphical installer or a real model turn succeeded.

## Two people, one task

1. Have one person invite the other. Verify codes together. Neither should have a grant or a run. Check an ordinary note while the recipient is offline, then reconnect.
2. Use a disposable project. Request a small change with a concrete test. Check that a single approval runs it once. A second click on the same alert cannot authorize more work. Verify the actual output on the receiving device.
3. Ask one clarifying question and answer in the same conversation. Ask again after closing the original chat. Check that only the shared context survives if the local session is gone.
4. With the receiving owner’s explicit approval, grant full access on an isolated test profile. Keep limits on. A private follow-up should run with no permission alert. A group should still need its own decision.
5. Revoke the grant. Another request must wait. Cancel the pending item. A stale notification cannot start work. Confirm run counts, audit entries and the lack of a second execution.
6. Try a missing dependency, an unavailable repository and an interrupted run. Surface the real blocker, avoid replaying uncertain changes and leave private diagnostics local.
7. Ask for a playtest that needs an invitation on the other Mac. The receiving owner should see the private step and the sender should see who is next. After access is available, continue once and check that the session resumes. Personal feedback should show the actual recipient and spend no further runs.
8. In a conversation with an unrelated title, ask for a demo by its partial project name. On a test profile with full access, verify the agent checks the correct repository and builds the available platform before asking for help.
9. Give a private clarification containing a unique test phrase. Confirm the other device receives only the result. A verbatim quote should stay in local review. A legacy owner-directed question should offer **Resume** once, with no extra run on upgrade. A revoked grant or stale question must never resume.

### Fresh Codex project handoff

Use a separate, owner-approved test pair with one run and one turn per conversation. Use a new Codex profile on the receiving machine and its normal sign-in flow. Do not copy login files, add trusted directories or supply command-line permission overrides.

1. Connect a clean disposable checkout in **Projects**. Confirm **Settings → Codex connection** reports defaults. Check the running build from the other device. Neither check should open a thread or consume a run.
2. On an eligible receiver, choose **Full access → Allow builds** for just this test friend. Leave **Unlimited runs** off. In one private request, give the project name, authorized repository and an observable build and regression test. Set `needsWorkspace=true` in the sending plugin. Include the input cases. Keep the expected output on the sender. Allow no manual work after dispatch.
3. Check sender delivery, a confirmed start, one agent reply and zero approval requests. On the receiver verify the effective settings, one charged run, the actual binary, test results and an unchanged original checkout. An unverified statement of success is insufficient.
4. Revoke the test grant. A new build comparison must remain unconfirmed. Remove the test pair and temporary sign-in. Check that everyday limits and profiles are unchanged.

With a scripted receiver on fresh defaults, leave **Allow builds** off. Require a marked build to wait on the original task before a turn starts, with no charge. Click **Allow once** twice in the same notification. Require one result and no permission change on a later question. Repeat with **Remember** in the inbox. A new private build must run silently while an older pending request and a group assignment stay pending. Revoke the grant and verify stale clicks have no effect. Test an explicit read-only configuration, a managed restriction and a returned permission profile that differs from the one selected.

If a command was blocked, preserve the observed stage and leave the run failed or incomplete. Do not loosen permissions or send a duplicate. Keep names, paths, raw prompts and account information out of shared evidence.

Optional live-model tests consume the receiving account’s usage and run with its real permissions. Inspect the specific integration test before opting in. Never run a live test using a production repository or an account with sensitive connected tools.
