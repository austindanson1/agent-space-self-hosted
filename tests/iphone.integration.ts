import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { world, until } from './helpers.ts';
import { fixture, gitAt } from './repo-fixture.ts';
import { CodexRunner } from '../src/codex.ts';
import { agentCall } from '../src/agent-api.ts';
import { attention } from '../src/attention.ts';
import { canUseIPhone } from '../src/iphone.ts';
import { validateRelay } from '../src/protocol.ts';

test(
  'one private prompt edits a web app, runs commands and checks the saved UI on a real iPhone Simulator',
  {
    skip:
      !canUseIPhone() || process.env.AGENT_SPACE_TEST_IPHONE !== '1' || process.env.AGENT_SPACE_RUN_CODEX !== '1',
    timeout: 680000,
  },
  async (t) => {
    const home = process.env.AGENT_SPACE_CODEX_HOME;
    assert(home, 'Use a separate signed-in test profile.');
    const runner = new CodexRunner({
      home,
      hostPolicy: process.env.AGENT_SPACE_HOST_POLICY === '1',
      executable: process.env.AGENT_SPACE_CODEX_BIN,
    });
    const { a, b, dir } = await world(
      t,
      runner,
      process.env.AGENT_SPACE_TEST_RELAY ? validateRelay(process.env.AGENT_SPACE_TEST_RELAY) : undefined,
    );
    const root = fixture(dir);
    writeFileSync(
      join(root, 'index.html'),
      '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Reading list</title><h1>Reading list</h1><p id="count">0 books</p><button id="add">Add book</button><script>let n=0;document.querySelector("#add").onclick=()=>{n++;document.querySelector("#count").textContent=n+" books"}</script>',
    );
    gitAt(root, 'add', 'index.html');
    gitAt(root, 'commit', '-qm', 'Add a book counter', '--', 'index.html');
    const before = gitAt(root, 'status', '--porcelain');
    const { version } = b.act({ op: 'project', name: 'Reader', repo: root });
    const { id } = await b.allowFull({
      op: 'full',
      key: a.data.me,
      versions: [version],
      editVersions: [version],
      terminalVersions: [version],
      simulatorVersions: [version],
      unlimited: true,
      limits: b.data.limits,
    });
    const args = {
      submission: 'improve-reader',
      recipients: [b.data.me],
      project: 'Reader',
      access: 'edit',
      body: 'In index.html fix singular/plural in the book counter and add a Reset button with id reset. Keep the one-file app. Run the existing Node test suite and test the actual app in iPhone Simulator. Verify 0 books initially, 1 book after Add, 2 books after Add again, and 0 books after Reset. Report back with what passed.',
    };
    const start = Date.now();
    let {
      requests: [r],
    } = await agentCall(a, { command: 'friends_ask', args });
    while (r.nextRead) {
      const {
        tasks: [next],
      } = await agentCall(a, { command: 'friends_read', args: r.nextRead });
      r = { ...r, nextRead: next.nextRead, progress: next.progress };
    }
    const task = b.data.lanes[r.lane].tasks[r.task];
    t.diagnostic(
      JSON.stringify({
        elapsed: Date.now() - start,
        state: r.progress[0].state,
        reason: task.reason,
        checks: task.build?.checks,
        jobs: task.commands?.map((c) => ({ exit: c.exit, screen: c.screen, reason: c.reason })),
        runs: b.view().usage[a.data.me],
      }),
    );
    if (!task.build)
      t.diagnostic('Synthetic result ' + (task.progress[b.data.me].message ?? '').slice(0, 400));
    assert.equal(r.progress[0].state, 'complete');
    assert(!JSON.stringify(r).includes(dir));
    assert(!JSON.stringify(r).includes('exclude-this-line'));
    assert.equal(attention(a.view()).badge + attention(b.view()).badge, 0);
    assert.equal(gitAt(root, 'status', '--porcelain'), before);
    assert(task.build?.phase === 'saved' && task.build.checks.state === 'passed');
    assert.match(gitAt(root, 'show', task.build.branch + ':index.html'), /reset/i);
    assert(task.commands?.some((c) => !c.screen && c.exit === 0 && c.command.includes('node')));
    assert(task.commands?.some((c) => c.exit === 0 && c.screen && c.screen.completed >= 7));
    assert.equal(b.data.runs.length, 1);
    assert(!b.data.runs[0].continuations?.length);
    b.act({ op: 'revokeFull', key: a.data.me, record: id });
    await until(() => b.data.runs.every((r) => r.end));
  },
);
