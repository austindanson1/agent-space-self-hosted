import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolve, join } from 'node:path';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { interfaceServer } from '../src/http.ts';
import { agentServer, agentCall } from '../src/agent-api.ts';
import { fixtureSocket, world, until, pair } from './helpers.ts';
import { modelSettings, validateRuntime } from '../src/codex.ts';

test('the plugin uses a discoverable stdio manifest without CLI-only timeout keys', () => {
  const manifest = JSON.parse(readFileSync(resolve('plugins/agent-space/mcp.json'), 'utf8'));
  // Codex can silently drop the whole server when CLI-only fields are present.
  assert.deepEqual(manifest.mcpServers, {
    friends: {
      type: 'stdio',
      command: 'node',
      args: ['${PLUGIN_ROOT}/bridge.cjs'],
      cwd: '${PLUGIN_ROOT}',
    },
  });
});

test('the owner HTTP interface requires the exact local origin and window capability', async (t) => {
  const { a } = await world(t);
  const web = await interfaceServer(a, { assets: resolve('ui'), native: true, port: 0 });
  t.after(web.close);
  const html = await fetch(web.origin + '/');
  assert.equal(html.status, 200);
  assert.ok(html.headers.get('Content-Security-Policy')?.includes("frame-ancestors 'none'"));
  assert(!html.headers.has('Access-Control-Allow-Origin'));
  assert(!(await html.text()).includes(web.session));
  const headers = {
    'Content-Type': 'application/json',
    Origin: web.origin,
    'X-Friends': '1',
    Authorization: 'Bearer ' + web.session,
  };
  const post = (path: string, extra = {}, body: any = {}) =>
    fetch(web.origin + '/' + path, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    });
  assert.equal((await post('view', { Origin: 'https://other.invalid' })).status, 403);
  assert.equal((await post('view', { 'X-Friends': '' })).status, 403);
  assert.equal((await post('view', { Authorization: '' })).status, 401);
  assert.equal((await post('login', { Authorization: '' })).status, 401);
  const data = (await (await post('view')).json()) as any;
  assert.equal(data.me, a.data.me);
  assert.equal(data.outbox, undefined);
  assert.equal(data.received, undefined);
  const stale = await post('act', {}, { device: 'another-device', action: { op: 'pause', paused: true } });
  assert.equal(stale.status, 400);
  assert(!a.data.paused);
  const response = await post('stream');
  const reader = response.body!.getReader();
  assert((await reader.read()).value?.length);
  assert.equal(
    (await post('act', {}, { device: a.data.me, action: { op: 'pause', paused: true } })).status,
    200,
  );
  assert((await reader.read()).value?.length);
  await reader.cancel();
  assert(a.data.paused);
});

test('a real MCP stdio client survives chat exit, returns only released results and reuses retries', async (t) => {
  const { a, b, dir } = await world(t);
  const profile = join(dir, 'Elijah');
  const sock = fixtureSocket(t, profile);
  const stop = await agentServer(() => a, sock);
  t.after(stop);
  assert.equal(statSync(sock).mode & 0o777, 0o600);
  await assert.rejects(() => agentServer(() => a, sock));
  const file = join(dir, 'Review.md');
  writeFileSync(file, 'Local draft: TBD');
  b.act({ op: 'project', name: 'Studio', target: file });
  async function open() {
    const c = new Client({ name: 'fixture', version: '1.0.0' });
    const tpt = new StdioClientTransport({
      command: process.execPath,
      args: ['--experimental-strip-types', resolve('src/bridge.ts')],
      env: { AGENT_SPACE_HOME: profile },
    });
    await c.connect(tpt);
    return c;
  }
  let client = await open();
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    assert(!r.isError);
    return JSON.parse((r.content as { text: string }[])[0].text);
  };
  try {
    assert.deepEqual((await client.listTools()).tools.map((x) => x.name).sort(), [
      'friends_answer',
      'friends_ask',
      'friends_check_build',
      'friends_invite',
      'friends_join',
      'friends_list',
      'friends_note',
      'friends_read',
    ]);
    const list = await call('friends_list', {});
    assert.equal(list.friends.length, 1);
    assert.equal(list.friends[0].key, b.data.me);
    const args = {
      submission: 'practice-submission-01',
      body: 'Update the date.',
      recipients: [b.data.me],
      access: 'edit',
      project: 'Studio',
    };
    const sent = (await call('friends_ask', args)).requests[0];
    const { lane, task } = sent;
    await until(() => b.data.lanes[lane]);
    await client.close();
    b.act({ op: 'approve', lane, task, grant: { scope: 'once', autoShare: false, limits: b.data.limits } });
    await until(() => a.data.lanes[lane].tasks[task].progress[b.data.me].state === 'review');
    client = await open();
    const held = await call('friends_read', { lane });
    assert(!JSON.stringify(held).includes('Local draft'));
    assert(!JSON.stringify(held).includes('Friday works.'));
    const pending = call('friends_read', { lane, after: held.version, waitSeconds: 3 });
    b.act({ op: 'release', lane, task, body: 'Date confirmed.' });
    const result = await pending;
    assert.equal(result.messages.at(-1).body, 'Date confirmed.');
    assert(!JSON.stringify(result).includes(file));
    assert.equal((await call('friends_ask', args)).requests[0].task, task);
    const replay = await client.callTool({
      name: 'friends_ask',
      arguments: { ...args, body: 'Different task' },
    });
    assert(replay.isError);
    assert.equal(b.data.runs.length, 1);
    assert.equal((await call('friends_read', { lane })).version, result.version);
    assert.equal((await call('friends_read', { lane })).messages.length, 2);
  } finally {
    await client.close();
  }
});

test('assignments are private by default and adding a group cannot reveal another lane', async (t) => {
  const { a, b, c } = await world(t);
  await pair(a, c);
  const args = {
    submission: 'parallel-private',
    body: 'Propose a heading.',
    recipients: [b.data.me, c.data.me],
  };
  const direct = await agentCall(a, { command: 'friends_ask', args });
  assert.equal(direct.requests.length, 2);
  const [left, right] = direct.requests;
  await until(() => b.data.lanes[left.lane] && c.data.lanes[right.lane]);
  b.act({ op: 'reply', lane: left.lane, task: left.task, body: 'Private concept A' });
  c.act({ op: 'reply', lane: right.lane, task: right.task, body: 'Private concept B' });
  await until(
    () => a.data.lanes[left.lane].messages.length === 2 && a.data.lanes[right.lane].messages.length === 2,
  );
  const [leftAgain] = (await agentCall(a, { command: 'friends_ask', args })).requests;
  assert.equal(leftAgain.lane, left.lane);
  const shared = { ...args, body: 'Approved summary only.', scope: 'group', submission: 'group-brief' };
  await assert.rejects(() => agentCall(a, { command: 'friends_ask', args: shared }));
  const { requests } = await agentCall(a, {
    command: 'friends_ask',
    args: { ...shared, targets: [b.data.me] },
  });
  const team = requests[0].lane;
  await until(() => b.data.lanes[team] && c.data.lanes[team]);
  assert(!JSON.stringify(c.data).includes('Private concept A'));
  assert(!JSON.stringify(b.data).includes('Private concept B'));
  assert.equal(b.data.lanes[team].messages.length, 1);
  assert.equal(c.data.runs.length, 0);
  await assert.rejects(() =>
    agentCall(a, {
      command: 'friends_ask',
      args: { submission: 'wrong-scope', lane: team, body: 'This is private.' },
    }),
  );
  await assert.rejects(() => agentCall(a, { command: 'friends_list', args: { op: 'approve' } }));
});

test('the runtime gate rejects plugin access, changed policy, provider, model, cwd and persistent threads', () => {
  const config = {
    thread: { ephemeral: true, environments: [] },
    runtimeWorkspaceRoots: [],
    approvalPolicy: 'never',
    sandbox: { type: 'readOnly' },
    modelProvider: 'openai',
    cwd: '/empty',
    model: 'fixture',
    reasoningEffort: 'xhigh',
    instructionSources: [],
  };
  const test = (override: object) =>
    validateRuntime({ ...config, ...override }, '/empty', 'fixture', 'xhigh', false);
  test({});
  for (const wrong of [
    { thread: { ephemeral: false, environments: [] } },
    { approvalPolicy: 'on-request' },
    { thread: { ephemeral: true, environments: [{}] } },
    { sandbox: { type: 'dangerFullAccess' } },
    { modelProvider: 'other' },
    { model: 'fallback' },
    { cwd: '/project' },
    { runtimeWorkspaceRoots: ['/project'] },
  ]) {
    assert.throws(() => test(wrong));
  }
});

test('model selection respects explicit configuration and only uses the account default when needed', async () => {
  const choice = { model: 'account-choice', defaultReasoningEffort: 'medium', isDefault: true };
  const none = async () => {
    throw Error('No request to the model catalog expected');
  };
  const catalog = async () => ({ data: [{ ...choice, model: 'other', isDefault: false }, choice] });
  assert.deepEqual(await modelSettings({}, {}, catalog), { model: 'account-choice', effort: 'medium' });
  assert.deepEqual(
    await modelSettings({}, { model: 'owner-choice', model_reasoning_effort: 'high' }, none),
    { model: 'owner-choice', effort: 'high' },
  );
  assert.deepEqual(await modelSettings({ hostPolicy: true }, {}, none), {
    model: 'gpt-6.1-sol',
    effort: 'xhigh',
  });
  await assert.rejects(() => modelSettings({ model: 'unlisted' }, {}, catalog), /supported model/);
  await assert.rejects(
    () => modelSettings({ model: 'unknown/model', effort: 'high' }, {}, none),
    /configured/,
  );
});

test('one ask waits through intermediate events and returns the released answer with one run', async (t) => {
  const { a, b, ask } = await world(t);
  const q = ask();
  await until(() => q.progress());
  q.allow('project');
  await until(() => q.progress(a).state === 'complete');
  const before = a.events.listenerCount('changed');
  const args = {
    submission: 'quick-round-trip',
    body: 'Do we have a date?',
    project: 'Studio',
    recipients: [b.data.me],
  };
  const result = await agentCall(a, { command: 'friends_ask', args });
  const [p] = result.requests[0].progress;
  assert.equal(p.state, 'complete');
  assert.equal(p.reply, 'Friday works.');
  assert.equal(b.data.runs.length, 2);
  assert.equal(a.events.listenerCount('changed'), before);
  const retry = await agentCall(a, { command: 'friends_ask', args: { ...args, waitSeconds: 0 } });
  assert.equal(retry.requests[0].task, result.requests[0].task);
  assert.equal(b.data.runs.length, 2);
});

test('a wait for one task ignores unrelated messages, returns review without a draft and cleans up', async (t) => {
  const { a, b } = await world(t);
  const request = await agentCall(a, {
    command: 'friends_ask',
    args: { waitSeconds: 0, submission: 'no-wait-needed', body: 'Plan the week', recipients: [b.data.me] },
  });
  const { lane, task } = request.requests[0];
  await until(() => b.data.lanes[lane]);
  const before = a.events.listenerCount('changed');
  const read = { lane, task, waitSeconds: 8 };
  const pending = agentCall(a, { command: 'friends_read', args: read });
  b.act({ op: 'send', lane, data: { type: 'note', body: 'Unrelated note' } });
  b.act({ op: 'approve', lane, task, grant: { scope: 'once', autoShare: false, limits: b.data.limits } });
  const result = await pending;
  assert.equal(result.tasks[0].progress[0].state, 'review');
  assert.equal(result.messages.length, 1);
  assert(!JSON.stringify(result).includes('Friday works.'));
  assert.equal(a.events.listenerCount('changed'), before);
  const stop = new AbortController();
  const again = agentCall(
    a,
    {
      command: 'friends_ask',
      args: { submission: 'abort-quick-wait', body: 'Plan another week', recipients: [b.data.me] },
    },
    stop.signal,
  );
  stop.abort();
  await again;
  assert.equal(a.events.listenerCount('changed'), before);
});
