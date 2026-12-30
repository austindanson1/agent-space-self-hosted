import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CodexRunner } from '../src/codex.ts';
import { agentCall } from '../src/agent-api.ts';
import { validateRelay } from '../src/protocol.ts';
import { ProjectWorkspace } from '../src/workspace.ts';
import { world, until } from './helpers.ts';
import { fixture, gitAt, featureRequest } from './repo-fixture.ts';

test(
  'a named project receives a real feature request with no file approvals',
  { timeout: 210000, skip: process.env.AGENT_SPACE_RUN_CODEX !== '1' },
  async (t) => {
    const home = process.env.AGENT_SPACE_CODEX_HOME;
    assert(home, 'Use a dedicated signed-in Codex profile.');
    const runner = new CodexRunner({
      home,
      hostPolicy: process.env.AGENT_SPACE_HOST_POLICY === '1',
      executable: process.env.AGENT_SPACE_CODEX_BIN,
    });
    const tool = ProjectWorkspace.prototype.call;
    const actions: string[] = [];
    t.mock.method(
      ProjectWorkspace.prototype,
      'call',
      async function (this: ProjectWorkspace, n: string, args: unknown) {
        const r = await tool.call(this, n, args);
        actions.push(n + (r.success ? ' ✓' : ' failure'));
        if (!r.success) t.diagnostic(n + ' ' + r.text.slice(0, 120));
        return r;
      },
    );
    const { a, b, dir } = await world(
      t,
      runner,
      process.env.AGENT_SPACE_TEST_RELAY ? validateRelay(process.env.AGENT_SPACE_TEST_RELAY) : undefined,
    );
    const root = fixture(dir);
    const before = gitAt(root, 'status', '--porcelain');
    const { id } = b.act({ op: 'project', name: 'Calendar', repo: root });
    const version = b.data.projects[id].version;
    await b.allowFull({
      op: 'full',
      key: a.data.me,
      versions: [version],
      editVersions: [version],
      unlimited: true,
      limits: b.data.limits,
    });
    const args = {
      submission: 'feature-one',
      recipients: [b.data.me],
      access: 'edit',
      project: 'Calendar',
      body: featureRequest,
      waitSeconds: 0,
    };
    const start = Date.now();
    const {
      requests: [{ lane, task }],
    } = await agentCall(a, { command: 'friends_ask', args });
    const state = () => a.data.lanes[lane].tasks[task].progress[b.data.me].state;
    await until(
      () => ['complete', 'failed', 'limit', 'question', 'review', 'cancelled'].includes(state()),
      'Timed out',
      190000,
    );
    const own = b.data.lanes[lane].tasks[task];
    t.diagnostic(
      'Final state ' +
        state() +
        ' · ' +
        (own.reason ?? 'no hold') +
        ' · ' +
        (Date.now() - start) +
        ' ms · ' +
        b.data.runs[0]?.tokens +
        ' tokens',
    );
    t.diagnostic('Project operations · ' + actions.join(', '));

    assert.equal(state(), 'complete');
    assert.equal(own.progress[b.data.me].seq, 4);
    assert.ok(own.progress[b.data.me].receipt?.codex);
    assert.equal(own.progress[b.data.me].editSaved, true);
    assert.equal(own.build?.phase, 'saved');
    const build = own.build!;
    t.diagnostic('Confirmed ' + build.paths.length + ' files · ' + build.checks.label);
    assert(build.paths.length >= 4);
    assert(build.paths.includes('README.md'));
    assert(build.paths.includes('src/index.mjs'));
    if (process.platform === 'darwin') assert.equal(build.checks.state, 'passed');
    assert.equal(gitAt(root, 'status', '--porcelain'), before);
    assert.equal(readFileSync(join(root, 'README.md'), 'utf8'), 'Uncommitted owner draft · preserve me\n');
    assert.match(gitAt(root, 'show', build.branch + ':README.md'), /isWeekday/);
    assert.match(gitAt(root, 'show', build.branch + ':src/index.mjs'), /isWeekday|export \*/);
    const fresh = new ProjectWorkspace(
      b.data.projects[id].repo!,
      id,
      false,
      build,
      AbortSignal.timeout(5000),
    );
    assert((await fresh.call('project_read', { path: 'README.md', line: 1 })).text.includes('isWeekday'));
    const outcome = await agentCall(a, { command: 'friends_read', args: { lane, task } });
    assert.equal(outcome.tasks[0].progress[0].editSaved, true);
    assert(JSON.stringify(outcome.messages).includes(build.branch));
    assert(!JSON.stringify(outcome).includes(dir));
    await agentCall(a, { command: 'friends_ask', args });
    assert.equal(b.data.runs.length, 1);
  },
);
