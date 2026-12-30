// Explicitly opt-in. One real model turn per enabled case, fresh device identities and a synthetic source file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync } from 'node:fs';
import { CodexRunner } from '../src/codex.ts';
import { world, until } from './helpers.ts';
import { agentCall } from '../src/agent-api.ts';
import { validateRelay } from '../src/protocol.ts';

test('owner Codex proposes a real code change, user verifies it and the original chat can recover it', async (t) => {
  assert.equal(
    process.env.AGENT_SPACE_RUN_CODEX,
    '1',
    'This check consumes a real turn. Set AGENT_SPACE_RUN_CODEX=1 to opt in.',
  );
  const runner = new CodexRunner({
    hostPolicy: process.env.AGENT_SPACE_HOST_POLICY === '1',
    home: process.env.AGENT_SPACE_CODEX_HOME,
    executable: process.env.AGENT_SPACE_CODEX_BIN,
    model: process.env.AGENT_SPACE_MODEL,
    effort: process.env.AGENT_SPACE_EFFORT,
  });
  assert.equal(await runner.status(), 'Signed in with ChatGPT');
  const { a, b, dir } = await world(
    t,
    runner,
    process.env.AGENT_SPACE_TEST_RELAY ? validateRelay(process.env.AGENT_SPACE_TEST_RELAY) : undefined,
  );
  const path = join(dir, 'count.mjs');
  const before = 'export function countVisitors(rows) {\n  return rows.length;\n}\n';
  const after = before.replace('rows.length', 'rows.filter(row => row.active).length');
  writeFileSync(path, before);
  b.act({ op: 'project', name: 'Launch', target: path });
  const args = {
    submission: 'live-code-example',
    recipients: [b.data.me],
    access: 'edit',
    project: 'Launch',
    body: 'In the approved file replace exactly rows.length with rows.filter(row => row.active).length to count active visitors. Leave all other characters unchanged. Give a short explanation.',
  };
  const { requests } = await agentCall(a, { command: 'friends_ask', args });
  const { lane, task } = requests[0];
  const progress = () => b.data.lanes[lane]?.tasks[task]?.progress[b.data.me];
  await until(() => progress()?.state === 'waiting', 'Owner did not receive assignment.', 10000);
  b.act({ op: 'approve', lane, task, grant: { scope: 'once', autoShare: false, limits: b.data.limits } });
  await until(
    () => ['review', 'failed', 'cancelled'].includes(progress()?.state),
    'No proposed change.',
    240000,
  );
  assert.equal(progress().state, 'review');
  const change = Object.values(b.data.changes)[0];
  assert.equal(change.phase, 'proposed');
  assert.equal(change.before, before);
  assert.equal(change.after, after);
  assert.equal(readFileSync(path, 'utf8'), before);
  const draft = b.data.lanes[lane].tasks[task].draft!;
  assert.ok(draft.length > 0);
  assert(!JSON.stringify(a.data).includes(draft));
  // Only the exact known fixture is imported. No arbitrary generated code is evaluated.
  b.act({ op: 'release', lane, task, body: 'Updated the counter to include only active visitors.' });
  const disk = readFileSync(path, 'utf8');
  assert.equal(disk, after);
  const { countVisitors } = await import(
    'data:text/javascript;base64,' + Buffer.from(disk).toString('base64')
  );
  assert.equal(countVisitors([{ active: true }, { active: false }, { active: true }]), 2);
  assert.equal(countVisitors([]), 0);
  await until(
    () => a.data.lanes[lane].tasks[task].progress[b.data.me]?.state === 'complete',
    'Sender did not receive the released result.',
    12000,
  );
  const retry = await agentCall(a, { command: 'friends_ask', args });
  assert.equal(retry.requests[0].task, task);
  const result = await agentCall(a, { command: 'friends_read', args: { lane } });
  assert.equal(result.tasks[0].progress[0].editSaved, true);
  assert.equal(result.messages.length, 2);
  assert(!JSON.stringify(result).includes(dir));
  assert.equal(b.data.runs.length, 1);
  t.diagnostic(
    'Verified exactly one model turn, file change, two fixture cases and one released answer. Reported tokens: ' +
      (b.data.runs[0].tokens ?? 'unavailable'),
  );
  b.act({ op: 'undo', change: change.id });
  assert.equal(readFileSync(path, 'utf8'), before);
  await until(
    () => a.data.lanes[lane].tasks[task].progress[b.data.me]?.state === 'undone',
    'Sender did not receive the undo.',
    12000,
  );
});

test(
  'an isolated receiver can answer a real trusted request without a human decision',
  {
    skip: process.env.AGENT_SPACE_RUN_TRUSTED !== '1',
  },
  async (t) => {
    assert.ok(
      process.env.AGENT_SPACE_CODEX_HOME && process.env.AGENT_SPACE_RUN_CODEX === '1',
      'Use a dedicated, signed-in profile for this fixture.',
    );
    const runner = new CodexRunner({
      hostPolicy: process.env.AGENT_SPACE_HOST_POLICY === '1',
      home: process.env.AGENT_SPACE_CODEX_HOME,
      executable: process.env.AGENT_SPACE_CODEX_BIN,
      model: process.env.AGENT_SPACE_MODEL,
      effort: process.env.AGENT_SPACE_EFFORT,
    });
    const { a, b, c, dir } = await world(
      t,
      runner,
      process.env.AGENT_SPACE_TEST_RELAY ? validateRelay(process.env.AGENT_SPACE_TEST_RELAY) : undefined,
    );
    const source = join(dir, 'Daily.csv');
    writeFileSync(source, 'day,installs\n2026-12-20,910\n2026-12-21,1060\n');
    const { id } = b.act({ op: 'project', name: 'Store', source });
    const trust = await b.allowFull({
      op: 'full',
      key: a.data.me,
      versions: [b.data.projects[id].version],
      unlimited: true,
      limits: b.data.limits,
    });
    const args = {
      recipients: [b.data.me],
      body: 'How many installs in total on Dec 20 and 21, 2026 from the approved report? Include the figure as digits and name both dates. One short sentence.',
      access: 'read',
      project: 'Store',
      submission: 'approved-installs',
      waitSeconds: 35,
    };
    const start = Date.now();
    const {
      requests: [sent],
    } = await agentCall(a, { command: 'friends_ask', args });
    const { lane, task } = sent;
    const state = () => a.data.lanes[lane]?.tasks[task]?.progress[b.data.me]?.state;
    await until(
      () => ['complete', 'review', 'failed', 'cancelled', 'limit'].includes(state()),
      'No trusted result.',
      180000,
    );
    assert.equal(state(), 'complete');
    const { messages } = await agentCall(a, { command: 'friends_read', args: { lane, task } });
    assert.equal(messages.length, 2);
    assert.ok(/1[\s,]?970/.test(messages[1].body), 'Expected the combined figure.');
    assert.ok(!JSON.stringify(messages).includes(dir));
    assert.equal(b.data.runs.length, 1);
    assert.equal(b.data.runs[0].outcome, 'complete');
    assert.equal(b.data.runs[0].unlimited, true);
    assert.equal(b.data.lanes[lane].tasks[task].progress[b.data.me].seq, 4);
    assert.ok(b.data.lanes[lane].tasks[task].progress[b.data.me].receipt?.codex);
    assert.equal(Object.keys(c.data.lanes).length, 0);
    const sentAgain = await agentCall(a, { command: 'friends_ask', args });
    assert.equal(sentAgain.requests[0].task, task);
    assert.equal(b.data.runs.length, 1);
    b.act({ op: 'revokeFull', record: trust.id, key: a.data.me });
    t.diagnostic(
      'Trusted answer verified · total 1,970 · delivery ' +
        (Date.now() - start) +
        ' ms · first call ' +
        sent.progress[0].state +
        ' · tokens ' +
        (b.data.runs[0].tokens ?? 'unreported'),
    );
  },
);
