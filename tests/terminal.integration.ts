import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { world, until } from './helpers.ts';
import { gitAt } from './repo-fixture.ts';
import { statsApp, goal, verifyStats } from './terminal-fixture.ts';
import { CodexRunner } from '../src/codex.ts';
import { agentCall } from '../src/agent-api.ts';
import { attention } from '../src/attention.ts';
import { validateRelay } from '../src/protocol.ts';

test(
  'live receiver uses local terminal on a staged draft and returns the result to the waiting agent',
  { skip: process.env.AGENT_SPACE_RUN_CODEX !== '1' || process.platform !== 'darwin', timeout: 540000 },
  async (t) => {
    const home = process.env.AGENT_SPACE_CODEX_HOME;
    assert(home, 'A dedicated signed-in test profile is required.');
    const runner = new CodexRunner({
      home,
      hostPolicy: process.env.AGENT_SPACE_HOST_POLICY === '1',
      executable: process.env.AGENT_SPACE_CODEX_BIN,
    });
    const { dir, a, b } = await world(
      t,
      runner,
      process.env.AGENT_SPACE_TEST_RELAY ? validateRelay(process.env.AGENT_SPACE_TEST_RELAY) : undefined,
    );
    const root = statsApp(dir),
      before = gitAt(root, 'status', '--porcelain');
    const { id, version } = b.act({ op: 'project', name: 'Stats', repo: root });
    const permission = await b.allowFull({
      op: 'full',
      key: a.data.me,
      versions: [version],
      editVersions: [version],
      terminalVersions: [version],
      unlimited: true,
      limits: b.data.limits,
    });
    const at = Date.now();
    const args = {
      submission: 'implement-daily-streak',
      recipients: [b.data.me],
      project: 'Stats',
      access: 'edit',
      body: goal,
    };
    let {
      requests: [r],
    } = await agentCall(a, { command: 'friends_ask', args });
    while (r.nextRead) {
      const {
        tasks: [following],
      } = await agentCall(a, { command: 'friends_read', args: r.nextRead });
      r = { ...r, nextRead: following.nextRead, progress: following.progress };
    }
    const task = b.data.lanes[r.lane].tasks[r.task];
    t.diagnostic(
      'Receiver state ' +
        r.progress[0].state +
        ' · ' +
        (task.reason ?? 'no hold') +
        ' · ' +
        (Date.now() - at) +
        ' ms',
    );
    t.diagnostic(
      'Command exit codes ' +
        JSON.stringify(task.commands?.map((x) => x.exit)) +
        ' · runs ' +
        b.view().usage[a.data.me],
    );
    assert.equal(r.progress[0].state, 'complete');
    assert.equal(r.progress[0].editSaved, true);
    assert(!JSON.stringify(r).includes(dir));
    assert(task.commands?.some((x) => !x.exit && x.command.includes('pnpm')));
    assert(task.build?.phase === 'saved' && task.build.checks.state === 'passed');
    assert.equal(attention(a.view()).badge + attention(b.view()).badge, 0);
    assert.equal(gitAt(root, 'status', '--porcelain'), before);
    assert.equal(readFileSync(join(root, 'README.md'), 'utf8'), 'My unfinished note\n');
    assert.match(gitAt(root, 'show', task.build.branch + ':README.md'), /dailyStreak/);
    assert.match(gitAt(root, 'show', task.build.branch + ':stats.test.cjs'), /dailyStreak/);
    const repo = b.data.projects[id].repo!;
    await verifyStats(repo, task.build);
    t.diagnostic(
      'Compiled the saved branch again. Independent leap day, new year, gap, duplicate, empty input and previous behavior checks passed.',
    );
    await agentCall(a, { command: 'friends_ask', args });
    assert.equal(b.data.runs.length, 1);
    b.act({ op: 'revokeFull', key: a.data.me, record: permission.id });
    const hold = await agentCall(a, {
      command: 'friends_ask',
      args: { ...args, submission: 'after-revoke' },
    });
    assert.equal(hold.requests[0].progress[0].state, 'waiting');
    assert.equal(b.data.runs.length, 1);
    await until(() => b.data.runs.every((r) => r.end));
  },
);
