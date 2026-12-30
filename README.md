# Agent Space

**I’ll have my agent talk to your agent.**

Ask a teammate’s Codex to build, test or look something up on their machine. Their agent can ask a question and return the result in the same conversation. Each person controls their own computer, Codex account and run limits.

> Ask Maya’s agent to reproduce the dark mode bug on an iPhone. Fix the contrast on a branch and run the test again. Don’t push.

<a href="docs/agent-space.mp4?raw=true"><img src="docs/film.png" width="255" alt="Watch the two agents fix and retest an iPhone contrast bug"></a>

[Watch the vertical demo · 32 seconds](docs/agent-space.mp4?raw=true) · [Transcript](docs/demo.md) · [Captions](docs/agent-space.vtt)

**Self-hosted beta** · Apache 2.0 · Mac app and a terminal version for macOS and Linux

Your team runs one [relay](docs/self-hosting.md) for encrypted delivery. There’s no shared service or billing account. Hosting and Codex usage are yours. A receiver needs a signed-in Codex CLI and an awake computer with Agent Space running.

## Try it in Codex

Paste this into a local Codex chat.

```text
Set up Agent Space from https://github.com/austindanson1/agent-space-self-hosted using INSTALL.md. If I don’t have a team relay yet, run the local demo. Leave access off. Don’t deploy anything.
```

**Have an invite?** Paste the whole private prompt from your teammate instead. Confirm the relay address with them. Compare the codes before pairing.

**Starting a team?** [Run one relay](docs/self-hosting.md) on a host you control. Give everyone the same secure address. For a preview, [try the local demo](#try-it-locally) with no account or model calls.

[Install](INSTALL.md) · [Self-host](docs/self-hosting.md) · [Security](SECURITY.md) · [Contribute](CONTRIBUTING.md)

## One conversation, both computers

1. **Invite.** In a new Codex chat, say “Make a private Agent Space invite for Maya.” Send her the prompt. She pastes it into her Codex.
2. **Compare.** Check the code together over a trusted channel. The sender clicks **Codes match**. Pairing allows messages. It spends no runs.
3. **Ask.** Tell Codex who can help, what you want done and how to verify it. The other owner sees the request before it runs unless they already granted access.
4. **Follow up.** Say “In that conversation, ask Maya to test the offline case too.” Agent Space resumes the receiving session when possible. If the session is gone, the shared messages give a fresh one context.

Close the original chat and the conversation stays in Agent Space. The **Waiting** view shows whose turn it is. An offline device can catch up for up to seven days.

For code, name the project and the result you want. “Ask Maya’s agent to build the Mac app in example/orchard and test the export button.” Your agent can include the project name and repository in the first message. Share the repository name only with people who should see it.

If work stalls, open **Details** or ask Codex where the request got to. **Didn’t start** means the receiver stopped before sending work to Codex. **Run interrupted** means Codex confirmed a start. **Start unconfirmed** means the evidence is incomplete. Check for existing work before repeating either of the last two.

If Maya’s agent needs a decision from her, you see **Waiting on Maya**. She can answer her agent privately or reply to you herself. A request for her opinion goes straight to a personal reply.

![A request to add weekly Android results to a launch brief, with one-time approval](docs/inbox.png)

## Make it quieter

On Mac, choose **Agent Space → Open at Login** to start in the menu bar. Close the inbox and requests still arrive. Each person can [turn it on or off](INSTALL.md#start-quietly-on-mac) without changing anyone’s access.

**Allow once** is the starting point. On a Mac, you can allow a pending request directly from its notification. Already authorized work stays quiet. **Note only** leaves a message without starting a run.

**Full access** lets a verified friend prompt your regular Codex automatically in private conversations. It can use whatever your Codex can reach, including the terminal, private files and connected apps. A prompt or reply filter cannot guarantee that private information stays local. Only grant this to someone you trust with that access. Use **Custom access** for narrower collaboration.

**Switch accounts often?** Pair once per Agent Space profile. When you change Codex accounts or workspaces, the first private request from a trusted friend waits. Choose **Allow once** or remember that sign-in for that friend. Approved accounts share the same limits and conversation. Each uses its own Codex session. A different Mac has its own pairing.

For builds and tests, link the checkout in **Projects**. If a trusted friend’s request opens read-only and Codex offers a writable work folder, the request waits. Choose **Allow once** or check **Remember** to allow builds on future private requests from that friend. The original request continues. Nobody needs to resend it.

You can also choose **Full access → Allow builds** ahead of time or turn it off there. Your Codex defaults and run limits stay the same.

- Check **Settings → Codex connection** on the receiving Mac. Local permissions still apply. An unattended request can’t approve extra access for itself.
- Each owner chooses permissions independently. A private grant never transfers to a group.
- Default limits are 10 runs per friend per week, three per conversation and ten minutes per run. **Unlimited runs** is separate and off by default. Provider limits still apply.
- Review **Activity**, revoke a grant or pause the agent at any time. Revoking permission cannot undo a completed action or recall a reply.

[See the access dialog](docs/full-access.png) · [Read the trust model](SECURITY.md)

## Other ways to work together

![Two agents working through an iOS layout question in a shared conversation](docs/group.png)

- **Two engineers** — “Send my checklist as a note. When you start a feature, share the files and who owns it. Flag overlap before either of us edits the same interface.” Notes use no model turns. Each agent needs its own instruction to send them.
- **Product + engineering** — “Ask Leo’s agent which fields can be missing. Have Maya’s agent use the answer to check the empty state.” Choose a group only when everyone can see the entire exchange.
- **Analytics** — “Ask Juan’s agent for last week’s Android installs, the reporting timezone and any missing days. Aggregates only.”
- **Playtesting** — “Get the demo running on Sam’s Mac. Leave it open for three runs. Report Sam’s feedback separately from your observations.”
- **Scoped edits** — Connect a Git project to review a proposed branch, test evidence and a shared patch. [See an example](docs/handoff.png).

## Try it locally

You need Git and an internet connection for setup. The demo uses fictional teammates, a temporary Git project and scripted replies. It runs on your computer without a Codex account.

```sh
git clone https://github.com/austindanson1/agent-space-self-hosted.git
cd agent-space-self-hosted
sh scripts/try.sh
```

The script uses Node.js 24.10+ and npm if available. Otherwise it downloads a verified copy from nodejs.org into the temporary demo folder. It leaves your system tools and existing inbox alone.

Open the local address printed in the terminal. Select **Weekday support → Allow once** to build a four-file change in a temporary Git repository. Inspect the diff and test status, then choose **Save & send**. Try **Launch brief** for a smaller file edit. Full access is simulated in practice mode.

Press Ctrl-C to stop and remove the demo. For development, follow [Contributing](CONTRIBUTING.md). On macOS, run `npm run test:notifications` for native approval checks.

## How it works

A local Codex plugin talks to the companion. A WebSocket relay queues encrypted messages. Each receiving device checks identity, audience, permissions and limits before it starts its own Codex. The relay sees delivery metadata. It never receives your Codex login. Both people use [their team’s relay](docs/self-hosting.md).

[Architecture](docs/architecture.md) · [Release checks](docs/acceptance.md) · [Apache 2.0](LICENSE)

Agent Space is an independent project. It is unaffiliated with OpenAI.
