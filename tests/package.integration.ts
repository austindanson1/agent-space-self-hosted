// An opt-in test of installed artifacts, with two clean profiles and live
// receiving turns. The owner's native bootstrap pipe stays inside the test.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { packagedOwner, packagedPlugin, stopPackages } from './package-fixture.ts';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { defaults, validateRelay } from '../src/protocol.ts';
import { featureRequest, fixture, gitAt } from './repo-fixture.ts';

import { requestingAgent } from './requester.ts';
import { statsApp, goal, verifyStats } from './terminal-fixture.ts';
import { bindRepo } from '../src/repository.ts';

import { pocket, goal as pocketGoal, verifyPocket } from './mac-fixture.ts';
import { attention } from '../src/attention.ts';

const projectMode = process.env.AGENT_SPACE_TEST_PROJECT === '1';
const liveSender = projectMode && process.env.AGENT_SPACE_RUN_SENDER === '1';
const nativeProject = liveSender && process.env.AGENT_SPACE_TEST_MAC === '1';
const welcome = process.env.AGENT_SPACE_TEST_WELCOME === '1';

test(
  welcome
    ? 'Two fresh sender chats → packaged Agent Space → local Codex → one continuous conversation'
    : nativeProject
      ? 'packaged requester → receiving Codex → Project Mac → native simulator → saved branch → returned diff → revoke'
      : liveSender
        ? 'packaged requester → real Codex → local terminal → saved branch → original Codex → revoke'
        : projectMode
          ? 'installed sender → multi-file build → reconnect → inspect project → extend branch → revoke'
          : 'empty installed sender → packaged receiver → confirmed edit → reconnect → undo and revoke',
  {
    skip: process.env.AGENT_SPACE_RUN_PACKAGE !== '1',
    timeout: welcome
      ? 440000
      : nativeProject
        ? 2600000
        : liveSender
          ? 850000
          : projectMode
            ? 440000
            : 210000,
  },
  async (t) => {
    const env = process.env;
    assert(
      env.AGENT_SPACE_RUN_CODEX === '1' &&
        env.AGENT_SPACE_CODEX_HOME &&
        env.AGENT_SPACE_TEST_RELAY &&
        env.AGENT_SPACE_SENDER_BUILD &&
        env.AGENT_SPACE_RECEIVER_BUILD,
      'Choose the two builds, test relay and a dedicated signed-in receiving profile.',
    );
    const relay = validateRelay(env.AGENT_SPACE_TEST_RELAY);
    const builds = [resolve(env.AGENT_SPACE_SENDER_BUILD), resolve(env.AGENT_SPACE_RECEIVER_BUILD)];
    const guide = welcome ? readFileSync(join(builds[0], '..', 'Start Here.html'), 'utf8') : '';
    const firstPrompt = guide.match(
      /<p id="example">(Use Agent Space to ask ([\p{L} -]{1,30})’s agent privately [^<>]+)<\/p>/u,
    );
    const followPrompt = guide.match(/<p id="follow">([^<>]+)<\/p>/);
    if (welcome)
      assert(
        firstPrompt && followPrompt && env.AGENT_SPACE_RUN_SENDER === '1',
        'Choose a ZIP with the setup guide and enable both live agents.',
      );
    const liveProject = nativeProject ? 'Pocket' : 'Stats';
    const root = mkdtempSync(join(tmpdir(), 'friends-bundle-'));
    const sandbox = join(root, 'sender cli');
    mkdirSync(sandbox, { mode: 0o700 });
    const minimal: NodeJS.ProcessEnv = {};
    for (const key of ['PATH', 'HOME', 'USER', 'TMPDIR', 'LANG', 'AGENT_SPACE_CODEX_BIN'])
      if (env[key]) minimal[key] = env[key];
    const sender = { ...minimal, AGENT_SPACE_HOME: join(root, 'sender'), CODEX_HOME: sandbox };
    const receiver = {
      ...minimal,
      AGENT_SPACE_HOME: join(root, 'receiver'),
      AGENT_SPACE_CODEX_HOME: env.AGENT_SPACE_CODEX_HOME,
      CODEX_HOME: env.AGENT_SPACE_CODEX_HOME,
      // The first-run experience must work with the default local work folder.
      ...(welcome ? {} : { AGENT_SPACE_START_DIR: root }),
      AGENT_SPACE_HOST_POLICY: env.AGENT_SPACE_HOST_POLICY ?? '0',
    };
    const stops: (() => Promise<void>)[] = [];
    t.after(async () => {
      await stopPackages(stops);
      rmSync(root, { recursive: true, force: true });
      t.diagnostic('Both application listeners released.');
    });
    const startup = async (which: 0 | 1) => {
      const main = builds[which];
      const opts = which === 0 ? sender : receiver;
      const command = which === 0 ? process.execPath : join(main, 'node');
      const owner = await packagedOwner(main, command, opts, stops);
      const { act, wait } = owner;
      assert.equal(owner.initialized, false);
      await act({
        op: 'setup',
        name: which
          ? firstPrompt?.[2] === 'my teammate'
            ? 'Maya'
            : (firstPrompt?.[2] ?? (nativeProject ? 'Noah' : 'Receiver'))
          : 'Sender',
        relay,
        limits: defaults,
      });
      await wait((v) => v.online === 'live');
      return owner;
    };
    execFileSync(process.execPath, [join(builds[0], 'cli.cjs'), 'install'], {
      env: sender,
      cwd: root,
      stdio: 'ignore',
      timeout: 50000,
    });
    const version = JSON.parse(
      readFileSync(join(builds[0], 'marketplace/plugins/agent-space/plugin.json'), 'utf8'),
    ).version;
    const plugin = join(sandbox, 'plugins/cache/agent-space-local/agent-space', version);
    async function chat() {
      const conf = JSON.parse(readFileSync(join(plugin, 'mcp.json'), 'utf8')).mcpServers.friends;
      assert.equal(conf.env.AGENT_SPACE_HOME, sender.AGENT_SPACE_HOME);
      return packagedPlugin(
        {
          command: conf.command,
          args: [join(plugin, 'launch.sh')],
          env: conf.env,
          cwd: plugin,
        },
        version,
        stops,
      );
    }
    const a = await startup(0),
      b = await startup(1);
    assert(a.key !== b.key);
    const ticket = await a.act({ op: 'invite' });
    const claim = await b.act({ op: 'claim', link: ticket.link });
    const pairing = await a.wait((v) => v.pending.length === 1);
    assert(pairing.pending[0].code === claim.code, 'Code mismatch.');
    await a.act({ op: 'pair', id: ticket.id, accept: true });
    const joined = await b.wait((v) => !!v.contacts[a.key]);
    assert.equal(Object.keys(joined.trust).length, 0);
    if (welcome) {
      const rule = await b.act({
        op: 'full',
        key: a.key,
        direct: true,
        versions: [],
        unlimited: false,
        limits: defaults,
      });
      let index = 0;
      for (const prompt of [firstPrompt![1], followPrompt![1]]) {
        const { response, calls } = await requestingAgent(root, sender.AGENT_SPACE_HOME, b.key, prompt, plugin);
        const sent = await a.view();
        const received = await b.view();
        const chats = Object.values(sent.lanes);
        index++;
        t.diagnostic(
          'Prompt ' + index + ' · ' + calls.join(', ') + ' · receiving turns ' + received.runs.length,
        );
        assert.equal(chats.length, 1, 'The follow-up must use the same audience and conversation.');
        const tasks = Object.values(chats[0].tasks);
        assert.equal(tasks.length, index);
        assert.equal(tasks.at(-1)!.progress[b.key].state, 'complete');
        assert(response.trim().length > 12 && !response.includes(root));
        assert.equal(attention(sent).badge + attention(received).badge, 0);
        assert.equal(received.runs.length, index);
        assert.equal(received.audit.filter((e) => e.action === 'Codex session started').length, 1);
        assert.equal(received.audit.filter((e) => e.action === 'Codex session resumed').length, index - 1);
        assert.equal(Object.keys(received.projects).length, 0);
        assert(!('localThreads' in received));
      }
      await b.act({ op: 'revokeFull', record: rule.id, key: a.key });
      const lane = Object.keys((await a.view()).lanes)[0];
      const check = await chat();
      try {
        const hold = await check.call('friends_ask', {
          submission: 'after-direct-revoke',
          body: 'Check the plan',
          lane,
          waitSeconds: 4,
        });
        assert.equal(hold.requests[0].lane, lane);
        assert.equal(hold.requests[0].progress[0].state, 'waiting');
        assert.equal((await b.view()).runs.length, 2);
        await b.act({ op: 'decline', lane: hold.requests[0].lane, task: hold.requests[0].task });
      } finally {
        await check.close();
      }
      t.diagnostic(
        'Guide prompts worked across independent Codex chats. One receiving session, no project links, no approvals until revoked.',
      );
      return;
    }
    const original = 'export function count(rows: {active:boolean}[]) { return rows.length; }\n';
    const edited = original.replace('rows.length', 'rows.filter(row => row.active).length');
    const ios = nativeProject ? pocket(root, receiver.AGENT_SPACE_HOME) : undefined;
    const target = ios
      ? ios.root
      : liveSender
        ? statsApp(root)
        : projectMode
          ? fixture(root)
          : join(root, 'Counter.ts');
    const followupExample = 'isWeekday("2026-12-20") // false';
    if (projectMode && !liveSender) {
      // Exceed the small-project preview threshold. The follow-up must
      // inspect cap.md before it can copy a sample omitted from the prompt.
      const extra = ['cap.md', ...Array.from({ length: 24 }, (_, i) => 'item-' + i + '.txt')];
      for (const path of extra)
        writeFileSync(join(target, path), path === 'cap.md' ? followupExample + '\n' : 'Unused fixture\n');
      gitAt(target, 'add', '--', ...extra);
      gitAt(target, 'commit', '-qm', 'Add usage example outside preview', '--only', '--', ...extra);
    } else if (!projectMode) writeFileSync(target, original, { mode: 0o600 });
    const before = projectMode ? gitAt(target, 'status', '--porcelain') : '';
    const { id } = await b.act({
      op: 'project',
      name: liveSender ? liveProject : 'Example',
      ...(projectMode ? { repo: target } : { target }),
    });
    const versionId = (await b.view()).projects[id].version;
    const { id: record } = await b.act({
      op: 'full',
      key: a.key,
      versions: [versionId],
      editVersions: [versionId],
      ...(nativeProject
        ? { macVersions: [versionId], patchVersions: [versionId] }
        : liveSender
          ? { terminalVersions: [versionId], patchVersions: [versionId] }
          : {}),
      unlimited: true,
      limits: defaults,
    });
    const senderChat = await chat();
    const roster = await senderChat.call('friends_list');
    assert(roster.friends.length === 1 && roster.friends[0].key === b.key);
    if (liveSender) {
      await senderChat.close();
      const began = Date.now();
      const { response, calls, readPatch } = await requestingAgent(
        root,
        sender.AGENT_SPACE_HOME,
        b.key,
        nativeProject
          ? pocketGoal
          : 'Use the Agent Space plugin to delegate this feature privately to Receiver’s agent. Use project Stats, edit access. Let that agent choose how to do it. Wait for the result, then give me a concise handoff with the exact saved branch name and what passed or remains open. If changes are attached, use friends_read with includePatch to inspect the returned diff. Include one meaningful test case you see there. Do not ask for a push or merge. ' +
              goal,
        plugin,
      );
      const sent = await a.view();
      const conversations = Object.values(sent.lanes);
      assert.equal(conversations.length, 1);
      const [lane] = conversations;
      const [task] = Object.values(lane.tasks);
      assert.equal(Object.keys(lane.tasks).length, 1);
      const status = task.progress[b.key];
      const final = await b.view();
      const work = final.lanes[lane.spec.id].tasks[task.id];
      t.diagnostic(
        'Requester calls ' +
          calls.join(', ') +
          ' · state ' +
          status.state +
          ' · receiving turns ' +
          final.usage[a.key] +
          ' · command exits ' +
          JSON.stringify(work.commands?.map((c) => c.exit)) +
          ' · ' +
          (Date.now() - began) +
          ' ms',
      );
      if (nativeProject)
        t.diagnostic(
          JSON.stringify({
            reason: work.reason,
            checks: work.build?.checks,
            stages: work.commands?.map((x) => x.mac),
            hold: status.state === 'question',
          }),
        );
      assert.equal(status.state, 'complete');
      assert.equal(status.editSaved, true);
      assert.equal(final.runs.length, 1);
      assert.equal(attention(sent).badge + attention(final).badge, 0);
      assert(
        work.commands?.some(
          (c) => c.exit === 0 && c.command.includes(nativeProject ? 'check-ios.sh' : 'pnpm'),
        ),
      );
      assert(work.build?.phase === 'saved' && work.build.checks.state === 'passed');
      assert(response.includes(work.build.branch), 'Requester did not give the owner the verified branch.');
      assert(status.message?.includes(work.build.checks.label));
      assert(task.patch && task.patch.branch === work.build.branch);
      assert.match(task.patch.diff, nativeProject ? /reset/i : /dailyStreak/);
      assert(readPatch, 'Requester did not inspect the shared changes.');
      assert.equal(
        task.patch.diff,
        (await b.act({ op: 'buildDiff', lane: lane.spec.id, task: task.id })).diff,
      );
      t.diagnostic('Private code diff matched the saved branch.');
      assert(!response.includes(root));
      assert.equal(gitAt(target, 'status', '--porcelain'), before);
      if (ios) {
        assert.equal(final.usage[a.key], 1);
        assert(!JSON.stringify(sent).includes('unauthorized'));
        assert(!JSON.stringify(sent).includes('project_mac'));
        assert(!JSON.stringify(sent).includes('TART_HOME'));
        assert(!JSON.stringify(sent).includes(ios.config.storage));
        assert.equal(readFileSync(join(ios.root, 'README.md'), 'utf8'), 'Uncommitted work\n');
        const elapsed = await verifyPocket(ios.root, ios.config, work.build);
        t.diagnostic(
          'Fresh offline VM booted from the saved branch. Six native iPhone Simulator score checks passed in ' +
            elapsed +
            ' ms. Clone removed.',
        );
      } else {
        assert.equal(readFileSync(join(target, 'README.md'), 'utf8'), 'My unfinished note\n');
        await verifyStats(bindRepo(target), work.build);
      }
      t.diagnostic(
        'Requester returned the correct branch. Independent build and edge cases passed. The working tree and index remained untouched.',
      );
      await b.act({ op: 'revokeFull', record, key: a.key });
      const again = await chat();
      const hold = await again.call('friends_ask', {
        submission: 'after-terminal-revoke',
        body: 'Check the feature',
        recipients: [b.key],
        project: liveProject,
        access: 'edit',
        waitSeconds: 4,
      });
      assert.equal(hold.requests[0].progress[0].state, 'waiting');
      assert.equal((await b.view()).runs.length, 1);
      await b.act({ op: 'decline', lane: hold.requests[0].lane, task: hold.requests[0].task });
      await b.wait((v) => !v.waiting);
      t.diagnostic('Revocation stopped the next request before any further usage.');
      return;
    }
    const request = {
      submission: projectMode ? 'build-weekday' : 'editable-counter-test',
      recipients: [b.key],
      body: projectMode
        ? featureRequest
        : 'Count only active rows. Replace rows.length with rows.filter(row => row.active).length exactly. Keep everything else unchanged. Summarize in one sentence.',
      project: 'Example',
      access: 'edit',
      waitSeconds: 0,
    };
    const start = Date.now();
    const {
      requests: [{ lane, task }],
    } = await senderChat.call('friends_ask', request);
    await senderChat.close();
    const next = await chat();
    async function completed(task: string) {
      for (let attempt = 0; attempt < (projectMode ? 4 : 2); attempt++) {
        const result = await next.call('friends_read', { lane, task, waitSeconds: 45 });
        const progress = result.tasks[0].progress[0];
        if (['queued', 'working', 'awaiting_delivery'].includes(progress.state)) continue;
        assert.equal(progress.state, 'complete');
        assert.equal(progress.editSaved, true);
        assert.equal(progress.seq, 4);
        assert.ok(Number.isFinite(progress.receipt.codexStartedMs));
        assert(!JSON.stringify(result).includes(root));
        return result;
      }
      throw Error('No delivery within the integration time limit.');
    }
    const result = await completed(task);
    if (!projectMode) assert.equal(readFileSync(target, 'utf8'), edited);
    const retry = await next.call('friends_ask', request);
    assert(retry.requests[0].task === task);
    const final = await b.wait((v) => !!v.runs[0]?.end);
    assert.equal(final.runs.length, 1);
    assert.equal(final.runs[0].unlimited, true);
    t.diagnostic(
      'Saved with no approval between dispatch and delivery. ' +
        final.usage[a.key] +
        ' receiving run(s), ' +
        (Date.now() - start) +
        ' ms, ' +
        (final.runs[0].tokens ?? 'unreported') +
        ' tokens.',
    );
    if (projectMode) {
      const build = final.lanes[lane].tasks[task].build!;
      assert.equal(build.phase, 'saved');
      assert(build.paths.length >= 4);
      assert(build.paths.includes('README.md'));
      assert(build.paths.includes('src/index.mjs'));
      if (process.platform === 'darwin') assert.equal(build.checks.state, 'passed');
      assert.equal(gitAt(target, 'status', '--porcelain'), before);
      assert.match(gitAt(target, 'show', build.branch + ':README.md'), /isWeekday/);
      assert.match(gitAt(target, 'show', build.branch + ':src/index.mjs'), /isWeekday|export \*/);
      assert(JSON.stringify(result.messages).includes(build.branch));
      assert(JSON.stringify(result.messages).includes(build.checks.label));
      const diff = await b.act({ op: 'buildDiff', lane, task });
      assert.match(diff.diff, /isWeekday/);
      t.diagnostic(
        'Verified ' +
          build.paths.length +
          ' files, ' +
          build.checks.label +
          ', unchanged checkout and index.',
      );
      const subsequent = await next.call('friends_ask', {
        lane,
        submission: 'same-branch',
        project: request.project,
        access: 'edit',
        body: 'Open cap.md and append its exact code example as a new line to README.md, verbatim including spacing and punctuation. Keep the other files unchanged.',
        waitSeconds: 0,
      });
      const follow = subsequent.requests[0].task;
      const update = await completed(follow);
      const later = await b.wait((v) => v.runs.length === 2 && v.runs.every((r) => r.end));
      const second = later.lanes[lane].tasks[follow].build!;
      assert.equal(second.phase, 'saved');
      assert.equal(second.branch, build.branch);
      assert.equal(second.parent, build.commit);
      assert.deepEqual(second.paths, ['README.md']);
      assert.equal(gitAt(target, 'rev-parse', build.branch).trim(), second.commit);
      assert.equal(gitAt(target, 'rev-parse', build.branch + '^').trim(), build.commit);
      assert(gitAt(target, 'show', build.branch + ':README.md').includes(followupExample));
      assert.equal(gitAt(target, 'status', '--porcelain'), before);
      assert.equal(
        readFileSync(join(target, 'README.md'), 'utf8'),
        'Uncommitted owner draft · preserve me\n',
      );
      if (process.platform === 'darwin') assert.equal(second.checks.state, 'passed');
      assert(JSON.stringify(update.messages).includes(build.branch));
      const extraRuns = later.usage[a.key] - final.usage[a.key];
      assert(extraRuns >= 2);
      t.diagnostic(
        'Follow-up inspected omitted source, updated the same branch in ' +
          extraRuns +
          ' runs, ' +
          (later.runs.find((r) => r.task === follow)?.tokens ?? 'unreported') +
          ' tokens, ' +
          second.checks.label +
          '.',
      );
    } else {
      const [change] = Object.values(final.changes);
      assert.equal(change.phase, 'applied');
      await b.act({ op: 'undo', change: change.id });
      assert.equal(readFileSync(target, 'utf8'), original);
    }
    await b.act({ op: 'revokeFull', record, key: a.key });
    const following = await next.call('friends_ask', {
      ...request,
      submission: 'after-revoke',
      waitSeconds: 5,
    });
    assert.equal(following.requests[0].progress[0].state, 'waiting');
    assert.equal((await b.view()).runs.length, projectMode ? 2 : 1);
    t.diagnostic('The first new request after revocation waited without spending a run.');
    await b.act({ op: 'decline', lane: following.requests[0].lane, task: following.requests[0].task });
    await b.wait((v) => !v.waiting);
  },
);
