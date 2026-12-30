import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  existsSync,
  writeFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { agentCall } from '../src/agent-api.ts';
import { defaults } from '../src/protocol.ts';
import { LocalCodex } from '../src/direct.ts';
import { signInHint } from '../src/codex.ts';
import { interfaceServer } from '../src/http.ts';
import { receiverStatus } from '../src/receiver-status.ts';
import { recovery } from '../src/receipt.ts';
import { findProjects, linkedCheckout } from '../src/project-hints.ts';
import { RunFailure } from '../src/run-failure.ts';
import { Predictable, world, until, pair } from './helpers.ts';
import { NativeApprovals, type ApprovalNotice } from '../src/native-approvals.ts';
import { fixture } from './repo-fixture.ts';
import { attention } from '../src/attention.ts';
import { commands } from '../src/agent-wire.ts';

// Local config/login protocol, no real account, thread or model. Record only
// operations and the presence of a suggestion, not the request or any path.
const script = `#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { appendFileSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const {config,user,mode,workspace} = JSON.parse(readFileSync('profile.json'));
let opened = false;
const threadId='aaaaaaaa-bbbb-4ccc-8ddd-000000000001';
const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
for await (const line of createInterface({input:process.stdin})) {
  const {method,id,params}=JSON.parse(line);
  if(id === undefined)continue;
  const reply=result=>send({id,result});
  if(method==='config/read') reply({config});
  else if(method==='configRequirements/read') reply(mode==='legacy' ? {} : {requirements:mode==='managed'?{allowedSandboxModes:['read-only']}:null});
  else if(method==='permissionProfile/list') reply({data:[{id:':workspace',allowed:mode!=='denied'}]});
  else if(method==='account/read'){
    assert.equal(params.refreshToken,false);
    reply({account:user?{type:'chatgpt',email:'exampleperson@example.test',workspaceName:'Sample Work'}:null,userId:user,workspaceRouting:{chatgptAccountId:mode==='switch'&&opened?'another-workspace':workspace}});
  }else if(method==='thread/start'){
    opened = true;
    assert.equal(params.cwd,process.cwd());
    const selected = params.permissions === ':workspace';
    assert.deepEqual(Object.keys(params).sort(),selected?['cwd','ephemeral','permissions']:['cwd','ephemeral']);
    appendFileSync('threads','one\\n');
    appendFileSync('settings',selected?'workspace\\n':'inherit\\n');
    const type = mode==='mismatch'?'dangerFullAccess':selected || mode==='legacy'?'workspaceWrite':'readOnly';
    reply({thread:{id:threadId,ephemeral:false},cwd:params.cwd,modelProvider:'openai',
      activePermissionProfile:{id:selected?':workspace':':read-only'},sandbox:{type,networkAccess:mode==='network'},approvalPolicy:'on-request'});
  }else if(method==='turn/start'){
    assert(!('sandboxPolicy' in params)); assert(!('approvalPolicy' in params));
    const hint=params.additionalContext.localProject;
    appendFileSync('turns',(hint?.kind==='untrusted' && JSON.parse(hint.value).length===1?'hint':'no hint')+'\\n');
    const turn={id:'turn',status:'inProgress'};reply({turn});
    send({method:'turn/started',params:{threadId,turn}});
    send({method:'item/completed',params:{threadId,turnId:turn.id,item:{type:'agentMessage',text:JSON.stringify({message:'Fixture finished.',next:'complete'})}}});
    send({method:'turn/completed',params:{threadId,turn:{...turn,status:'completed'}}});
  }else reply({});
}`;

async function receiver(t: TestContext) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'as-receiver-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const executable = join(cwd, 'script.mjs');
  writeFileSync(executable, script, { mode: 0o700 });
  const configure = (
    user: string | null = 'fixture',
    config: object = {},
    mode = 'legacy',
    workspace?: string,
  ) => writeFileSync(join(cwd, 'profile.json'), JSON.stringify({ user, config, mode, workspace }));
  configure();
  const direct = new LocalCodex({ executable, cwd });
  const setup = await world(t, Object.assign(new Predictable(), { direct }));
  const { a, b } = setup;
  const allow = (settings: object = {}) =>
    b.allowFull({
      op: 'full',
      key: a.data.me,
      direct: true,
      versions: [],
      limits: defaults,
      unlimited: false,
      ...settings,
    });
  const ops = (f = 'threads') => (existsSync(join(cwd, f)) ? readFileSync(join(cwd, f), 'utf8') : '');
  const send = (extra: object = {}) =>
    agentCall(a, {
      command: 'friends_ask',
      args: {
        recipients: [b.data.me],
        submission: randomUUID(),
        body: 'Build the game and test the reel.',
        waitSeconds: 5,
        ...extra,
      },
    });
  return { ...setup, cwd, allow, ops, send, configure };
}
const mac = { skip: process.platform === 'win32' };
test('a local sign-in cue is masked, bounded and never falls back to an identifier', () => {
  assert.equal(signInHint('exampleperson@example.test', 'Sample Work'), 'ex•••n@ex•••e · Sa•••k');
  assert.equal(signInHint('abc@abc.test', 'Not\nan account'), 'a•••@a•••');
  assert.equal(signInHint('bad@unbounded.' + 'c'.repeat(256), 'work'), undefined);
  assert.equal(signInHint('username@example.test\u202e', 'Work'), undefined);
  assert.equal(signInHint(undefined, 'Sensitive workspace'), undefined);
});

test(
  'the owner reviews the actual receiving account, even when two workspaces have the same hint',
  mac,
  async (t) => {
    const { a, b, ask, ops, configure } = await receiver(t);
    const web = await interfaceServer(b, { assets: join(process.cwd(), 'ui'), native: true, port: 0 });
    t.after(web.close);
    const post = (endpoint: string, data: object = {}, auth = true) =>
      fetch(web.origin + '/' + endpoint, {
        method: 'POST',
        headers: {
          Origin: web.origin,
          Authorization: auth ? 'Bearer ' + web.session : '',
          'X-Friends': '1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(data),
      });
    const inspect = async () =>
      (await (await post('connection')).json()) as { hint: string; review: string };
    const approve = (action: object, review?: string) => post('act', { action, review, device: b.data.me });
    const rule = {
      op: 'full',
      key: a.data.me,
      versions: [],
      unlimited: false,
      limits: defaults,
      direct: true,
    };
    configure('only-owner', {}, 'legacy', 'workspace-a');
    assert.equal((await post('connection', {}, false)).status, 401);
    const first = await inspect();
    assert.equal(first.hint, 'ex•••n@ex•••e · Sa•••k');
    assert.ok(first.review);
    assert.doesNotMatch(
      JSON.stringify(first),
      /exampleperson|example.test|only-owner|workspace-a|Sample Work/,
    );
    assert.equal((await approve(rule)).status, 400);
    configure('only-owner', {}, 'legacy', 'workspace-b');
    assert.equal((await approve(rule, first.review)).status, 400);
    assert.equal(Object.keys(b.view().trust).length, 0);
    const second = await inspect();
    assert.equal(first.hint, second.hint);
    assert.notEqual(first.review, second.review);
    assert.equal((await approve(rule, second.review)).status, 200);
    configure('only-owner', {}, 'legacy', 'workspace-a');
    const r = ask();
    await until(() => !!b.data.lanes[r.lane]?.tasks[r.task]?.accountApproval);
    const task = b.data.lanes[r.lane].tasks[r.task];
    const choice = {
      op: 'allowAgent',
      lane: r.lane,
      task: r.task,
      accountFor: task.grant,
      seq: task.progress[b.data.me].seq,
      scope: 'remember',
    };
    assert.equal((await approve(choice, second.review)).status, 400);
    const third = await inspect();
    assert.notEqual(third.review, first.review);
    configure('only-owner', {}, 'legacy', 'workspace-b');
    assert.equal((await approve(choice, third.review)).status, 400);
    assert.equal(ops(), '');
    assert.equal(ops('turns'), '');
    assert.equal(b.view().usage[a.data.me], 0);
    configure('only-owner', {}, 'legacy', 'workspace-a');
    assert.equal((await approve(choice, third.review)).status, 200);
    await until(() => r.progress(a)?.state === 'complete');
    assert.equal(ops('turns'), 'no hint\n');
    assert.equal(Object.values(b.view().trust)[0].accountCount, 2);
    const state = JSON.stringify([b.data, a.data, b.view(), await receiverStatus(b)]);
    for (const value of [
      third.hint,
      first.review,
      second.review,
      third.review,
      'exampleperson@example.test',
      'Sample Work',
    ])
      assert(!state.includes(value));
  },
);

test('one-time accounts cannot enable builds for other logins', mac, async (t) => {
  const { a, b, allow, ask, configure, ops } = await receiver(t);
  const rule = await allow();
  configure('temporary', {}, 'fresh');
  const r = ask({ access: 'edit' });
  const task = () => b.data.lanes[r.lane]?.tasks[r.task];
  await until(() => !!task()?.accountApproval);
  const base = { op: 'allowAgent', lane: r.lane, task: r.task };
  await b.allowAgent({
    ...base,
    accountFor: task().grant,
    seq: task().progress[b.data.me].seq,
    scope: 'once',
  });
  await until(() => !!task()?.buildApproval);
  await assert.rejects(
    b.allowAgent({ ...base, buildFor: task().grant, scope: 'remember' }),
    /one-time account/,
  );
  assert.equal(ops('turns'), '');
  await b.allowAgent({ ...base, buildFor: task().grant, scope: 'once' });
  await until(() => r.progress(a)?.state === 'complete');
  assert.equal(b.view().trust[rule.id].accountCount, 1);
  assert.equal(b.view().trust[rule.id].workFolder, undefined);
  assert.equal(b.view().usage[a.data.me], 1);
  assert.equal(ops('turns'), 'no hint\n');
});
test(
  'a new workspace holds the same task across restart, even for the same user, without starting Codex',
  mac,
  async (t) => {
    const { a, b, client, allow, send, ops, configure } = await receiver(t);
    configure('one-person', {}, 'legacy', 'personal-profile');
    const saved = await allow();
    configure('one-person', {}, 'legacy', 'work-profile');
    const submission = randomUUID();
    const first = (await send({ submission })).requests[0];
    const { lane, task } = first;
    assert.equal(first.progress[0].state, 'waiting');
    assert.equal(first.progress[0].receipt.codexStartedMs, undefined);
    assert.doesNotMatch(JSON.stringify(first), /account|work-profile|personal-profile|one-person/i);
    assert.equal(ops(), '');
    assert.equal(ops('turns'), '');
    assert.equal(b.view().usage[a.data.me], 0);
    const runner = b.executor.runner;
    const pending = b.data.lanes[lane].tasks[task];
    assert.ok(pending.accountApproval);
    await b.close();
    const after = client('Maya', runner);
    await until(() => after.link.state === 'live');
    assert.equal(after.data.me, b.data.me);
    assert.equal(after.view().trust[saved.id].accountCount, 1);
    assert.equal((await send({ submission })).requests[0].task, task);
    const choice = {
      op: 'allowAgent',
      lane,
      task,
      accountFor: pending.grant,
      scope: 'remember',
      seq: pending.progress[b.data.me].seq,
    };
    await assert.rejects(after.allowAgent({ ...choice, accountKey: 'personal-profile' }));
    await after.allowAgent(choice);
    await until(() => a.data.lanes[lane].tasks[task].progress[b.data.me].state === 'complete');
    assert.equal(after.view().trust[saved.id].accountCount, 2);
    assert.equal(ops(), 'one\n');
    assert.equal(ops('turns'), 'no hint\n');
    await after.close();
    const restored = client('Maya', runner);
    await until(() => restored.link.state === 'live');
    for (const profile of ['personal-profile', 'work-profile']) {
      configure('one-person', {}, 'legacy', profile);
      assert.equal((await receiverStatus(restored)).check, 'connected');
      assert.equal((await send()).requests[0].progress[0].state, 'complete');
    }
    assert.equal(restored.view().usage[a.data.me], 3);
    assert.equal(restored.view().trust[saved.id].accountCount, 2);
    assert.equal(ops('turns'), 'no hint\n'.repeat(3));
    configure('another-person', {}, 'legacy', 'work-profile');
    const next = (await send()).requests[0];
    assert.equal(next.progress[0].state, 'waiting');
    assert.equal(ops(), 'one\n'.repeat(3));
    assert.equal(restored.view().usage[a.data.me], 3);
    assert.equal(restored.data.runs.at(-1)!.outcome, 'not_started');
    assert.doesNotMatch(
      JSON.stringify(restored.view()),
      /approvedAccounts|pendingAccountKey|one-person|work-profile|personal-profile/,
    );
  },
);

test(
  'switching sign-ins cannot spend a build approval or silently change the workspace',
  mac,
  async (t) => {
    const { a, b, allow, ask, configure, ops } = await receiver(t);
    configure('a', {}, 'fresh');
    await allow();
    configure('b', {}, 'fresh');
    const r = ask({ access: 'edit' });
    const task = () => b.data.lanes[r.lane]?.tasks[r.task];
    await until(() => !!task()?.accountApproval);
    await b.allowAgent({
      op: 'allowAgent',
      lane: r.lane,
      task: r.task,
      accountFor: task().grant,
      scope: 'remember',
      seq: task().progress[b.data.me].seq,
    });
    await until(() => !!task()?.buildApproval);
    assert.equal(b.view().usage[a.data.me], 0);
    assert.equal(ops('turns'), '');
    const build = { op: 'allowAgent', lane: r.lane, task: r.task, buildFor: task().grant, scope: 'once' };
    configure('a', {}, 'fresh');
    await assert.rejects(b.allowAgent(build), /account/);
    assert.equal(ops('turns'), '');
    configure('b', {}, 'fresh');
    await b.allowAgent(build);
    await until(() => r.progress(a)?.state === 'complete');
    assert.equal(ops('turns'), 'no hint\n');
    assert.equal(ops('settings'), 'inherit\nworkspace\n');
    assert.equal(b.view().usage[a.data.me], 1);
  },
);

test(
  'a workspace change while the local thread opens withholds the prompt and costs no run',
  mac,
  async (t) => {
    const { a, b, ask, allow, ops, configure } = await receiver(t);
    configure('owner', {}, 'switch', 'original');
    const rule = await allow();
    const r = ask();
    await until(() => !!b.data.lanes[r.lane]?.tasks[r.task]?.accountApproval);
    assert.equal(ops(), 'one\n');
    assert.equal(ops('turns'), '');
    assert.equal(b.view().usage[a.data.me], 0);
    assert.equal(b.view().trust[rule.id].accountCount, 1);
    const pending = b.data.lanes[r.lane].tasks[r.task];
    configure('owner', {}, 'legacy', 'original');
    await b.allowAgent({
      op: 'allowAgent',
      lane: r.lane,
      task: r.task,
      accountFor: pending.grant,
      scope: 'once',
      seq: pending.progress[b.data.me].seq,
    });
    await until(() => r.progress(a)?.state === 'complete');
    assert.equal(ops('turns'), 'no hint\n');
    assert.equal(b.view().usage[a.data.me], 1);
  },
);

test('checking a receiver is local, free, and never starts a thread or alters access', mac, async (t) => {
  const { a, b, allow, ops, configure } = await receiver(t);
  const inspect = () => receiverStatus(b);
  assert.deepEqual(await inspect(), { signedIn: true, check: 'connected', mode: 'default' });
  await allow();
  const rev = b.data.rev;
  configure('second-profile');
  assert.deepEqual(await inspect(), { signedIn: true, check: 'reviewAccess', mode: 'default' });
  configure(null);
  assert.deepEqual(await inspect(), { signedIn: false, check: 'signIn' });
  configure('fixture', { model_provider: 'other' });
  assert.deepEqual(await inspect(), { signedIn: false, check: 'profile' });
  configure('fixture', { sandbox_mode: 'read-only' });
  assert.deepEqual(await inspect(), { signedIn: true, check: 'connected', mode: 'read' });
  assert.equal(b.data.rev, rev);
  assert.equal(ops(), '');
  assert.equal(b.data.runs.length, 0);
  assert.equal(Object.keys(a.data.lanes).length, 0);
  assert.equal(attention(b.view()).badge, 0);
});
test('a sign-out after a successful check stops before a thread and stays private', mac, async (t) => {
  const { b, configure, allow, ops, send } = await receiver(t);
  await allow();
  assert.equal((await receiverStatus(b)).check, 'connected');
  configure(null);
  const r = await send();
  const answer = r.requests[0].progress[0];
  assert.equal(answer.state, 'failed');
  assert.equal(answer.recovery.stage, 'not_started');
  assert.equal(answer.recovery.issue, 'codex_unavailable');
  assert.doesNotMatch(JSON.stringify(r), /sign.in|credential|account|fixture/i);
  assert.match(Object.values(b.data.lanes)[0].tasks[r.requests[0].task].reason!, /sign-in/);
  assert.equal(ops(), '');
  assert.equal(b.data.runs[0].outcome, 'not_started');
  assert.equal(attention(b.view()).badge, 0);
});
test(
  'a verified repo in a chat gets a local hint once, with no privilege or working-directory override',
  mac,
  async (t) => {
    const { a, b, dir, ops, send, allow } = await receiver(t);
    const repo = fixture(dir);
    b.act({ op: 'project', repo, name: 'Calendar Tools' });
    await allow();
    const submission = randomUUID(),
      repository = 'example/calendar-tools';
    const first = await send({ repository, submission });
    const task = first.requests[0];
    const request = a.data.lanes[task.lane].tasks[task.task].request;
    assert.equal(request.body.split(repository).length, 2);
    assert.equal(request.access, 'chat');
    assert.equal(request.project, '');
    assert.equal(task.progress[0].state, 'complete');
    assert.equal(task.progress[0].receipt.approvalRequestedMs, undefined);
    assert(!JSON.stringify(first).includes(repo));
    assert.equal((await send({ repository, submission })).requests[0].task, task.task);
    await assert.rejects(send({ submission, repository: 'example/other' }), /another request/);
    assert.equal(ops('turns'), 'hint\n');
    assert.deepEqual(b.data.runs[0].runtime, {
      configured: 'default',
      sandbox: 'workspaceWrite',
      approval: 'on-request',
      project: 'linked',
    });
    assert.doesNotMatch(JSON.stringify(first), /workspaceWrite|on-request|configured|runtime/);
    assert.equal(ops(), 'one\n');
    assert.equal(attention(b.view()).badge, 0);
  },
);
test('a stale owner link cannot silently fall through to another folder or spend a run', mac, async (t) => {
  const { b, dir, ops, send, allow } = await receiver(t);
  const repo = fixture(dir);
  b.act({ op: 'project', repo, name: 'Game' });
  await allow();
  renameSync(repo, repo + '-moved');
  const result = await send({ project: 'Game' });
  assert.equal(result.requests[0].progress[0].recovery.issue, 'project_link');
  assert(!JSON.stringify(result).includes(dir));
  assert.equal(ops(), '');
  assert.equal(b.data.runs[0].outcome, 'not_started');
});
test('ordinary profiles only suggest a unique exact match in an owner-trusted location', mac, async (t) => {
  const { dir } = await world(t);
  const home = realpathSync(dir);
  const code = join(home, 'code'),
    other = join(home, 'Projects');
  const one = join(code, 'sample-game'),
    two = join(other, 'sample-game');
  for (const path of [one, two, join(code, 'sample-game-demo')]) {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'README.md'), 'demo');
  }
  const trusted = { trust_level: 'trusted' };
  const config = { [code]: trusted };
  const job = { task: 'Build example/sample-game', project: '' };
  assert.deepEqual(await findProjects(config, job, 'exact'), [one]);
  assert.deepEqual(await findProjects(config, { ...job, task: 'Build the sample' }, 'exact'), []);
  assert.deepEqual(await findProjects(config, { ...job, task: 'Build /private/sample-game' }, 'exact'), []);
  assert.deepEqual(
    await findProjects(config, { ...job, task: 'Try this', project: 'Sample Game' }, 'exact'),
    [one],
  );
  assert.deepEqual(
    await findProjects(config, { ...job, task: 'Try this', clarification: job.task }, 'exact'),
    [one],
  );
  assert.deepEqual(
    await findProjects(config, { ...job, task: job.task + ' and example/other-game' }, 'exact'),
    [],
  );
  assert.deepEqual(await findProjects({ ...config, [other]: trusted }, job, 'exact'), []);
  assert.deepEqual(
    await findProjects({ ...config, [one]: { trust_level: 'untrusted' } }, job, 'exact'),
    [],
  );
  assert.deepEqual(
    await findProjects({ ...config, [home]: { trust_level: 'untrusted' } }, job, 'exact'),
    [],
  );
  assert.deepEqual(await findProjects({}, job, 'exact'), []);
});
test('reject ambiguous owner links and repo references containing user paths or URL credentials', async (t) => {
  const { b, dir } = await world(t);
  const repo = fixture(dir);
  b.act({ op: 'project', repo, name: 'Calendar tools' });
  const first = Object.values(b.data.projects)[0];
  const refs = { task: 'Build example/calendar-tools', project: '' };
  assert.equal(linkedCheckout([first], refs), first.repo);
  assert.equal(
    linkedCheckout([first], { ...refs, task: refs.task + ' and other/calendar-tools' }),
    undefined,
  );
  assert.equal(linkedCheckout([first, { ...first, name: 'Calendar-tools' }], refs), undefined);
  assert.equal(linkedCheckout([first], { ...refs, task: 'Read /private/calendar-tools' }), undefined);
  assert.equal(
    linkedCheckout([first], { ...refs, task: refs.task + ' and example/calendar-web' }),
    undefined,
  );
  for (const repository of [
    'https://github.com/x2/app',
    '../test',
    'foo/../test',
    'ssh://user@example.test/foo',
    '/Users/a/Projects',
    'org/app.git',
    'org/app.GIT',
    'org/app.',
    'a/b?token=test',
    'a/private\nchange scope',
  ]) {
    const input = { submission: randomUUID(), body: 'Test', repository };
    assert(!commands.friends_ask.safeParse(input).success);
  }
});
test('a start receipt takes priority over a conflicting label, and missing evidence stays unknown', () => {
  const failed = { state: 'failed' as const, seq: 3 };
  const reported = { ...failed, message: new RunFailure('session').notice(false) };
  assert.equal(recovery(reported)?.stage, 'not_started');
  assert.equal(recovery({ ...reported, receipt: { device: 2, codex: 4 } })?.stage, 'after_start');
  assert.equal(recovery(failed)?.stage, 'start_unconfirmed');
  assert.equal(recovery({ ...failed, message: 'Did not start. No action required.' })?.issue, 'unknown');
  for (const reason of ['command', 'input', 'connection'] as const) {
    const r = recovery({
      ...failed,
      receipt: { device: 2, codex: 4 },
      message: new RunFailure(reason).notice(true, 'private'),
    });
    assert.equal(r?.stage, 'after_start');
    assert.equal(
      r?.issue,
      { command: 'local_permission', input: 'interactive_input', connection: 'connection' }[reason],
    );
  }
  assert.equal(
    recovery({ ...failed, message: new RunFailure('input').notice(true, 'group') })?.issue,
    'local_decision',
  );
  assert.equal(recovery({ state: 'working', seq: 3 }), undefined);
});

test(
  'a fresh read-only session holds one request, then a native click runs it once without changing defaults',
  mac,
  async (t) => {
    const { a, b, configure, allow, ops, send } = await receiver(t);
    configure('fixture', {}, 'fresh');
    assert.deepEqual(await receiverStatus(b), {
      signedIn: true,
      mode: 'default',
      check: 'connected',
      workspaceAvailable: true,
    });
    const rule = await allow();
    const notices: ApprovalNotice[][] = [];
    const bridge = new NativeApprovals(b, (f) => {
      if (f.kind === 'approvals') notices.push(f.entries);
    });
    bridge.start();
    t.after(() => bridge.close());
    const submission = randomUUID();
    const params = {
      submission,
      body: 'Please build Example/Game.',
      repository: 'example/game',
      needsWorkspace: true,
    };
    const {
      requests: [r],
    } = await send(params);
    assert.equal(r.progress[0].state, 'waiting');
    assert.equal(r.progress[0].recovery, undefined);
    assert.equal(typeof r.progress[0].receipt.approvalRequestedMs, 'number');
    assert.equal(r.nextRead, undefined);
    assert.equal(b.data.runs[0].outcome, 'not_started');
    assert.equal(b.data.lanes[r.lane].tasks[r.task].buildApproval, true);
    assert.equal(r.progress[0].receipt.codexStartedMs, undefined);
    assert.equal(
      a.data.lanes[r.lane].tasks[r.task].request.body,
      params.body + '\n\nRequires a writable workspace.',
    );
    assert.equal((await send(params)).requests[0].task, r.task);
    assert.equal(ops('settings'), 'inherit\n');
    assert.equal(ops('turns'), '');
    assert.equal(b.view().usage[a.data.me], 0);
    assert.equal(b.view().capped[a.data.me], 0);
    assert.equal(attention(b.view()).badge, 1);
    assert.doesNotMatch(JSON.stringify(r), /readOnly|workFolder|buildApproval|buildFor/);
    await assert.rejects(send({ workFolder: true }));
    await assert.rejects(send({ buildFor: r.task, scope: 'remember' }));
    await assert.rejects(
      b.allowAgent({ op: 'allowAgent', lane: r.lane, task: r.task, limits: defaults }),
      /allow this build/,
    );
    assert.throws(
      () =>
        b.act({
          op: 'approve',
          lane: r.lane,
          task: r.task,
          grant: { scope: 'once', autoShare: true, limits: defaults },
        }),
      /allow this build/,
    );
    assert.equal(notices.flat().length, 1);
    const notice = notices.flat()[0];
    assert.equal(notice.build, true);
    assert.equal(notice.task, r.task);
    assert.equal(notice.audience, 2);
    assert(!('grant' in notice));
    await Promise.all([bridge.allowOnce(notice.id), bridge.allowOnce(notice.id)]);
    await until(() => a.data.lanes[r.lane].tasks[r.task].progress[b.data.me].state === 'complete');
    await bridge.allowOnce(notice.id);
    assert.equal(attention(b.view()).badge, 0);
    assert.equal(b.data.trust![rule.id].workFolder, undefined);
    assert.equal(b.data.lanes[r.lane].tasks[r.task].buildApproval, undefined);
    assert.equal(ops('settings'), 'inherit\nworkspace\n');
    assert.equal(ops('turns'), 'no hint\n');
    assert.equal(b.view().usage[a.data.me], 1);
    assert.equal((await send(params)).requests[0].progress[0].state, 'complete');
    const question = await send({
      lane: r.lane,
      recipients: undefined,
      body: 'Where is the physics function?',
    });
    assert.equal(question.requests[0].progress[0].state, 'complete');
    assert.equal(ops('settings'), 'inherit\nworkspace\ninherit\n');
    assert.equal(b.view().usage[a.data.me], 2);
    assert.equal(notices.flat().length, 1);
  },
);
test(
  'only the recipient can opt a friend into the built-in workspace profile, without approving tools or changing defaults',
  mac,
  async (t) => {
    const { a, b, allow, configure, ops, send } = await receiver(t);
    configure('fixture', {}, 'fresh');
    const first = await allow();
    const rule = await allow({ expected: first.id, workFolder: true });
    assert.equal(b.view().trust[rule.id].workFolder, true);
    const result = await send({ needsWorkspace: true });
    const task = result.requests[0];
    assert.equal(task.progress[0].state, 'complete');
    assert.equal(task.progress[0].receipt.approvalRequestedMs, undefined);
    assert.equal(ops('settings'), 'workspace\n');
    assert.equal(ops('turns'), 'no hint\n');
    assert.equal(b.data.runs[0].runtime?.sandbox, 'workspaceWrite');
    assert.equal(b.data.runs[0].runtime?.approval, 'on-request');
    assert.equal(b.view().usage[a.data.me], 1);
    assert.equal(attention(b.view()).badge, 0);
    assert.doesNotMatch(JSON.stringify(result), /workFolder|workspaceWrite|on-request/);
    assert.ok(b.data.localThreads?.[task.lane]);
    const renewed = await allow({ workFolder: true, expected: rule.id, unlimited: true });
    assert.equal(b.data.localThreads?.[task.lane].trust, renewed.id);
    await allow({ expected: renewed.id });
    assert.equal(b.data.localThreads?.[task.lane], undefined);
    const again = await send({ lane: task.lane, recipients: undefined, needsWorkspace: true });
    assert.equal(again.requests[0].progress[0].state, 'waiting');
    assert.equal(b.data.lanes[task.lane].tasks[again.requests[0].task].buildApproval, true);
    assert.equal(ops('settings'), 'workspace\ninherit\n');
    assert.equal(ops('turns'), 'no hint\n');
  },
);
test(
  'managed rules, explicit owner settings and changes after a grant prevent selecting workspace writes',
  mac,
  async (t) => {
    const { a, b, allow, configure, ops, send } = await receiver(t);
    for (const mode of ['legacy', 'denied', 'managed']) {
      configure('fixture', {}, mode);
      await assert.rejects(allow({ workFolder: true }), /Workspace writes/);
    }
    for (const config of [
      { sandbox_mode: 'read-only' },
      { default_permissions: ':read-only' },
      { default_permissions: 'custom' },
      { sandbox_workspace_write: { network_access: true } },
      { approval_policy: 'never' },
    ]) {
      configure('fixture', config, 'fresh');
      await assert.rejects(allow({ workFolder: true }), /Workspace writes/);
    }
    configure('fixture', {}, 'fresh');
    await assert.rejects(allow({ direct: undefined, workFolder: true }));
    await allow({ workFolder: true });
    configure('fixture', { sandbox_mode: 'read-only' }, 'fresh');
    assert.equal((await receiverStatus(b)).check, 'reviewAccess');
    assert.equal((await send()).requests[0].progress[0].recovery.issue, 'workspace_access');
    assert.equal(ops(), '');
    for (const mode of ['mismatch', 'network']) {
      configure('fixture', {}, mode);
      const r = await send();
      assert.equal(r.requests[0].progress[0].recovery.issue, 'workspace_access');
    }
    assert.equal(ops('turns'), '');
    assert.equal(b.view().usage[a.data.me], 0);
  },
);

test(
  'remembering builds covers this task and future private work only, with the same limits',
  mac,
  async (t) => {
    const { a, b, c, configure, allow, ask, ops } = await receiver(t);
    await pair(a, c);
    configure('fixture', {}, 'fresh');
    const limits = { ...defaults, weekly: 2, lane: 2 };
    const rule = await allow({ limits });
    const pending = ask({ access: 'edit' });
    const now = ask({ access: 'edit' });
    const task = (r: typeof now) => b.data.lanes[r.lane]?.tasks[r.task];
    await until(() => task(now)?.buildApproval && task(pending)?.buildApproval);
    const choice = {
      op: 'allowAgent',
      lane: now.lane,
      task: now.task,
      buildFor: task(now).grant,
      scope: 'remember',
    };
    await assert.rejects(b.allowAgent({ ...choice, buildFor: task(pending).grant }), /changed/);
    await assert.rejects(b.allowAgent({ ...choice, limits: defaults }));
    await b.allowAgent(choice);
    await until(() => now.progress(a)?.state === 'complete');
    assert.equal(task(pending).buildApproval, true);
    assert.equal(pending.progress()?.state, 'waiting');
    assert.equal(b.data.trust![rule.id].workFolder, true);
    assert.deepEqual(b.data.trust![rule.id].limits, limits);
    assert.equal(b.data.trust![rule.id].unlimited, false);
    assert.equal(b.data.runs.filter((r) => r.started).length, 1);
    await assert.rejects(b.allowAgent(choice), /changed/);
    const follow = ask({ access: 'edit' });
    await until(() => follow.progress(a)?.state === 'complete');
    assert.equal(follow.progress(a)?.receipt?.approval, undefined);
    assert.equal(task(pending).buildApproval, true);
    const group = ask({ access: 'edit' }, true);
    await until(() => group.progress(a)?.seq);
    assert.equal(group.progress()?.state, 'waiting');
    assert(!task(group).buildApproval);
    const capped = ask({ access: 'edit' });
    await until(() => capped.progress(a)?.state === 'limit');
    assert.equal(b.view().usage[a.data.me], 2);
    assert.equal(ops('settings'), 'inherit\ninherit\nworkspace\nworkspace\n');
    assert.equal(ops('turns'), 'no hint\nno hint\n');
    b.act({ op: 'revokeFull', key: a.data.me, record: rule.id });
    await until(() => pending.progress(a)?.state === 'cancelled');
    assert.equal(task(pending).buildApproval, undefined);
    const next = ask({ access: 'edit' });
    await until(() => next.progress(a)?.seq);
    assert.equal(next.progress()?.state, 'waiting');
    assert.equal(b.data.runs.filter((r) => r.started).length, 2);
  },
);

test(
  'a stale build decision never changes trust or starts work after a profile switch, pause, cancel or revocation',
  mac,
  async (t) => {
    const { a, b, configure, allow, ask, ops } = await receiver(t);
    configure('fixture', {}, 'fresh');
    const rule = await allow();
    const offered = async () => {
      const req = ask({ access: 'edit' });
      const { lane, task } = req;
      await until(() => b.data.lanes[lane]?.tasks[task]?.buildApproval);
      return {
        req,
        approval: {
          op: 'allowAgent',
          lane,
          task,
          scope: 'remember',
          buildFor: b.data.lanes[lane].tasks[task].grant,
        },
      };
    };
    const { req, approval } = await offered();
    configure('different', {}, 'fresh');
    await assert.rejects(b.allowAgent(approval), /account/);
    configure('fixture', {}, 'managed');
    await assert.rejects(b.allowAgent(approval), /available/);
    configure('fixture', {}, 'fresh');
    b.act({ op: 'pause', paused: true });
    await assert.rejects(b.allowAgent(approval), /Resume/);
    b.act({ op: 'pause', paused: false });
    await assert.rejects(
      b.allowAgent(approval, () => false),
      /sign-in/,
    );
    a.act({ op: 'cancel', lane: req.lane, task: req.task });
    await until(() => req.progress()?.state === 'cancelled');
    await assert.rejects(b.allowAgent(approval), /changed/);
    const next = await offered();
    b.act({ op: 'revokeFull', key: a.data.me, record: rule.id });
    await assert.rejects(b.allowAgent(next.approval), /changed/);
    assert.equal(b.data.trust![rule.id].workFolder, undefined);
    assert.equal(ops('turns'), '');
    assert.equal(b.view().usage[a.data.me], 0);
    assert.equal(attention(b.view()).badge, 0);
  },
);

test('managed and explicitly read-only profiles never offer to change access', mac, async (t) => {
  const { a, b, configure, allow, ask, ops } = await receiver(t);
  await allow();
  for (const mode of ['managed', 'denied', 'fresh']) {
    configure('fixture', mode === 'fresh' ? { sandbox_mode: 'read-only' } : {}, mode);
    const req = ask({ access: 'edit' });
    await until(() => req.progress(a)?.state === 'failed');
    assert.equal(recovery(req.progress(a)!)?.stage, 'not_started');
    assert.equal(b.data.lanes[req.lane].tasks[req.task].buildApproval, undefined);
    assert.equal(attention(b.view()).badge, 0);
  }
  assert.equal(ops('turns'), '');
  assert.equal(b.view().usage[a.data.me], 0);
});

test('a pending build survives a restart without spending a turn or requiring a resend', mac, async (t) => {
  const { a, b, client, configure, allow, ask, ops } = await receiver(t);
  configure('fixture', {}, 'fresh');
  await allow();
  const req = ask({ access: 'edit' });
  const { lane, task } = req;
  await until(
    () =>
      b.data.lanes[lane]?.tasks[task]?.buildApproval &&
      req.progress(a)?.state === 'waiting' &&
      req.progress(a)?.seq,
  );
  const pending = b.data.lanes[lane].tasks[task];
  const runner = b.executor.runner;
  await b.close();
  const after = client('Maya', runner);
  await until(() => after.link.state === 'live');
  assert.equal(after.data.me, b.data.me);
  assert.equal(after.data.lanes[lane].tasks[task].grant, pending.grant);
  assert.equal(after.view().usage[a.data.me], 0);
  assert.equal(attention(after.view()).badge, 1);
  assert.equal(ops('turns'), '');
  await after.allowAgent({ op: 'allowAgent', lane, task, buildFor: pending.grant, scope: 'once' });
  await until(() => req.progress(a)?.state === 'complete');
  assert.equal(ops('settings'), 'inherit\nworkspace\n');
  assert.equal(ops('turns'), 'no hint\n');
  assert.equal(after.view().usage[a.data.me], 1);
  assert.equal(attention(after.view()).badge, 0);
});
