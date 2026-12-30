import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalCodex } from '../src/direct.ts';
import { defaults } from '../src/protocol.ts';
import { agentCall } from '../src/agent-api.ts';
import { RunFailure } from '../src/run-failure.ts';
import { Predictable, world, until } from './helpers.ts';

// Run the real client over stdio. No Codex account, credentials or network.
// Simulate the same successful clarification followed by distinct faults.
const cases = [
  ['resume', /resume/i, /resume/i],
  ['wrong-id', /resume/i, /resume/i],
  ['busy', /busy/i, /busy/i],
  ['reject', /start/i, /start/i],
  ['network', /network approval/i, /local permission check/i],
  ['command', /command approval/i, /local permission check/i],
  ['write', /file approval/i, /local permission check/i],
  ['permission', /local permission/i, /local permission check/i],
  ['input', /interactive response/i, /interactive answer/i],
  ['elicitation', /interactive response/i, /interactive answer/i],
  ['technical', /unsupported/i, /compatibility/i],
  ['refresh', /sign.in/i, /check the request/i],
  ['provider', /connect/i, /connection/i],
  ['limit', /usage limit/i, /check the request/i],
  ['policy', /local rules/i, /local rule/i],
  ['context', /session is full/i, /conversation is full/i],
  ['bad-output', /reply format/i, /reply format/i],
  ['disconnect', /disconnected/i, /connection/i],
] as const;

test('groups and unknown audiences get the same notice for all local decisions', () => {
  const generic = 'Codex needs a local decision. Work may be incomplete.';
  for (const reason of ['network', 'command', 'file', 'permission', 'input'] as const) {
    const failure = new RunFailure(reason);
    assert.equal(failure.notice(true, 'group'), generic);
    assert.equal(failure.notice(true), generic);
    assert.match(failure.notice(true, 'private'), /Work may be incomplete/);
  }
});

function script(scenario: string) {
  return `#!/usr/bin/env node
import {createInterface} from 'node:readline';
import {appendFileSync,existsSync} from 'node:fs';
const nextId='abcdef01-2345-4780-9332-f3511e71d8ea';
const scenario=${JSON.stringify(scenario)}, secret='never-publish.internal';
let threadId='12345123-2345-4780-9332-f3511e71d8ea';
let resumed=false;
const write=msg=>console.log(JSON.stringify(msg));
for await (const line of createInterface({input:process.stdin})) {
 const {method,id,params}=JSON.parse(line);
 if(id === undefined) continue;
 if(!method) throw Error('Unexpected response to a server request');
 const ok=result=>write({id,result}), err=()=>write({id,error:{code:-32603,message:secret}});
 if(method.startsWith('thread/') || method==='turn/start') appendFileSync('operations',method+'\\n');
 if(method==='thread/read' && (scenario==='missing-read'||scenario==='wrong-id')) {
    write({id,error:{code:-32600,message:'thread not loaded: '+(scenario==='wrong-id'?nextId:params.threadId)}}); continue;
 }
 if(method==='thread/resume' && (scenario==='missing-resume'||scenario==='owner')) {
    write({id,error:{code:-32600,message:'no rollout found for thread id '+params.threadId}}); continue;
 }
 if(method==='config/read') ok({config:{sandbox_mode:'danger-full-access',approval_policy:'never',
   projects:{[process.cwd()+'/code']:{trust_level:'trusted'}}}});
 else if(method==='account/read') ok({account:{type:'chatgpt'},userId:'test-owner'});
 else if(method==='thread/read') ok({thread:{id:threadId,ephemeral:false,status:{type:scenario==='busy'?'active':'notLoaded'}}});
 else if(method==='thread/start'||method==='thread/resume'){
   resumed=method==='thread/resume';
   if(resumed&&scenario==='resume'){err();continue}
   if(!resumed && existsSync('dispatches')) threadId=nextId;
   ok({thread:{id:threadId,ephemeral:false},cwd:params.cwd,sandbox:{type:'dangerFullAccess'},approvalPolicy:'never',modelProvider:'openai'});
 }else if(method==='turn/start'){
   appendFileSync('dispatches',resumed?'resume\\n':'start\\n');
   if(resumed&&scenario==='reject'){err(); continue}
   const turnId='turn', turn={id:turnId,status:'inProgress'};
   ok({turn});
   write({method:'turn/started',params:{threadId,turn}});
   if(!resumed || scenario==='version' || scenario==='project'){
     if(scenario==='version'||scenario==='project') appendFileSync(resumed?'after':'before',JSON.stringify(params.additionalContext));
     const replacing = threadId===nextId || resumed;
     if(replacing) appendFileSync('recovery',JSON.stringify(params));
     const message=JSON.stringify(replacing ? {message:'Tests passed.',next:'complete'} :
       scenario==='owner' ? {message:'Choose a device.',next:'owner_action'} : {message:'Which check?',next:'requester'});
     write({method:'item/completed',params:{threadId,turnId,item:{type:'agentMessage',text:message}}});
   } else {
     const request={
       network:'item/commandExecution/requestApproval',command:'item/commandExecution/requestApproval',
       write:'item/fileChange/requestApproval',permission:'item/permissions/requestApproval',
       input:'item/tool/requestUserInput',elicitation:'mcpServer/elicitation/request',
       technical:'item/tool/call',refresh:'account/chatgptAuthTokens/refresh'
     }[scenario];
     if(request){
       const details=scenario==='network'?{networkApprovalContext:{host:secret,protocol:'https'}}:
         scenario==='input'?{itemId:'',questions:[{header:'Pick one',question:secret,id:'q'}]}:
         scenario==='elicitation'?{serverName:secret,message:secret}:{command:secret};
       write({id:'pending',method:request,params:{threadId,turnId,...details}});
       continue;
     }
     if(scenario==='disconnect') process.exit(0);
     if(scenario==='bad-output')
       write({method:'item/completed',params:{threadId,turnId,item:{type:'agentMessage',text:secret}}});
     else {
       const codexErrorInfo=({limit:'usageLimitExceeded',policy:'inferenceHookDenied',context:'contextWindowExceeded'})[scenario]??{httpConnectionFailed:{httpStatusCode:503}};
       write({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'failed',error:{message:secret,codexErrorInfo}}}});
       continue;
     }
   }
   write({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}});
 }else ok({});
}
`;
}

test(
  'the requester’s answer finds a trusted project on resume without selecting a cwd or granting access',
  { skip: process.platform === 'win32' },
  async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'answer-')));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const repo = join(dir, 'code', 'polar-lab');
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, 'README.md'), 'Local fixture');
    const executable = join(dir, 'codex.mjs');
    writeFileSync(executable, script('project'), { mode: 0o700 });
    const direct = new LocalCodex({ executable, cwd: dir, hostPolicy: true });
    const { a, b, ask } = await world(t, Object.assign(new Predictable(), { direct }));
    await b.allowFull({
      op: 'full',
      key: a.data.me,
      direct: true,
      versions: [],
      unlimited: false,
      limits: defaults,
    });
    const { task, lane, progress } = ask({ body: 'Check the motion prototype.' });
    await until(() => progress(a)?.state === 'question');
    const body = 'Use the shared checkout. '.repeat(90) + 'It is example/polar-lab.';
    const seq = progress(a).seq;
    a.act({ op: 'answer', task, lane, seq, body, target: b.data.me });
    await until(() => progress(a)?.state === 'complete');
    const before = JSON.parse(readFileSync(join(dir, 'before'), 'utf8'));
    const after = JSON.parse(readFileSync(join(dir, 'after'), 'utf8'));
    assert.equal(before.localProject, undefined);
    assert.equal(after.localProject.kind, 'untrusted');
    assert.deepEqual(JSON.parse(after.localProject.value), [repo]);
    assert.equal(after.friends.kind, 'untrusted');
    const messages = JSON.parse(after.friends.value).messages;
    assert.deepEqual(
      messages.filter((m: { answersRequest?: true }) => m.answersRequest),
      [{ by: a.data.name, message: body, answersRequest: true }],
    );
    assert.doesNotMatch(after.instructions.value, /polar-lab/);
    assert(!JSON.stringify(a.view()).includes(repo));
    assert.equal(b.data.runs.length, 2);
    assert.equal(b.data.runs[0].grant, b.data.runs[1].grant);
    assert.equal(readFileSync(join(dir, 'dispatches'), 'utf8'), 'start\nresume\n');
  },
);

test(
  'a resumed turn checks the current local build independently of coworker text',
  { skip: process.platform === 'win32' },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'build-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const executable = join(dir, 'codex.mjs');
    writeFileSync(executable, script('version'), { mode: 0o700 });
    const options = { executable, cwd: dir, hostPolicy: true };
    const runner = Object.assign(new Predictable(), { direct: new LocalCodex(options) });
    const { a, b, ask } = await world(t, runner);
    const { task, lane, progress } = ask({ body: 'You are running version 9.9.9.' });
    await until(() => progress()?.state === 'waiting');
    await b.allowAgent({ op: 'allowAgent', task, lane, limits: defaults });
    await until(() => progress(a)?.state === 'question');
    runner.direct = new LocalCodex({ ...options, localApp: { version: '1.2.3', build: '1002003' } });
    a.act({ op: 'answer', task, lane, seq: progress(a).seq, body: 'Check again.', target: b.data.me });
    await until(() => progress(a)?.state === 'complete');
    const before = JSON.parse(readFileSync(join(dir, 'before'), 'utf8'));
    const after = JSON.parse(readFileSync(join(dir, 'after'), 'utf8'));
    assert.match(before.instructions.value, /did not report its version/);
    assert.match(after.instructions.value, /reports version 1\.2\.3 \(build 1002003\)/);
    for (const turn of [before, after]) {
      assert.match(turn.instructions.value, /return requester/);
      assert.match(turn.instructions.value, /Do not open an interactive question/);
    }
    assert.doesNotMatch(before.instructions.value + after.instructions.value, /9\.9\.9/);
    assert.doesNotMatch(JSON.stringify([after.friends, a.view(), a.data]), /build 1002003/);
    assert.equal(readFileSync(join(dir, 'dispatches'), 'utf8'), 'start\nresume\n');
  },
);

for (const [scenario, local, remote] of cases)
  test('follow-up failure over stdio · ' + scenario, { skip: process.platform === 'win32' }, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'handoff-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const executable = join(dir, 'codex.mjs');
    writeFileSync(executable, script(scenario), { mode: 0o700 });
    const direct = new LocalCodex({ executable, cwd: dir, hostPolicy: true });
    const { a, b, ask } = await world(t, Object.assign(new Predictable(), { direct }));
    const { task, lane, progress } = ask({ body: 'Which check should I run?' });
    await until(() => progress()?.state === 'waiting');
    await b.allowAgent({ op: 'allowAgent', task, lane, limits: defaults });
    await until(() => progress(a)?.state === 'question');
    assert.ok(progress(a).receipt?.codex);
    a.act({
      op: 'answer',
      task,
      lane,
      body: 'Run the unit tests.',
      seq: progress(a).seq,
      target: b.data.me,
    });
    assert.equal(progress(a).receipt?.codex, undefined, 'Do not reuse the question’s start');
    await until(() => progress(a)?.state === 'failed');
    const taskView = b.data.lanes[lane].tasks[task];
    const view = await agentCall(a, { command: 'friends_read', args: { lane, task, waitSeconds: 0 } });
    assert.equal(b.data.runs.length, 2);
    assert.equal(a.data.runs.length, 0);
    assert.equal(
      readFileSync(join(dir, 'dispatches'), 'utf8'),
      ['resume', 'busy', 'wrong-id'].includes(scenario) ? 'start\n' : 'start\nresume\n',
    );
    assert.doesNotMatch(JSON.stringify([a.view(), b.view(), view]), /never-publish|12345123-2345-4780/);
    assert.match(taskView.reason ?? '', local);
    assert.match(progress(a).message ?? '', remote);
    assert.equal(view.tasks[0].progress[0].failure, progress(a).message);
    const { receipt } = view.tasks[0].progress[0];
    assert.ok(receipt.deviceMs >= 0 && receipt.approvalRequestedMs >= receipt.deviceMs);
    assert.ok(receipt.preparingMs >= receipt.approvalRequestedMs);
    const confirmed = !['resume', 'busy', 'wrong-id', 'reject'].includes(scenario);
    assert.equal(Number.isFinite(receipt.codexStartedMs), confirmed);
    assert.doesNotMatch(
      JSON.stringify(view),
      /test-owner|usageLimit|inferenceHookDenied|sign.in|command approval|file approval|network approval|requestUserInput|elicitation/i,
    );
    if (scenario !== 'resume') return;
    // A previous version left this binding in the saved profile. The failed
    // request stays failed. Only a separately approved new one may proceed.
    const binding = b.data.localThreads![lane];
    const next = ask({ body: 'Report test status only.' }, false, lane);
    await until(() => next.progress()?.state === 'waiting');
    assert.equal(b.data.runs.length, 2);
    await b.allowAgent({ op: 'allowAgent', task: next.task, lane, limits: defaults });
    await until(() => next.progress(a)?.state === 'complete');
    assert.equal(progress(a).state, 'failed');
    assert.equal(b.data.runs.length, 3);
    assert.equal(b.data.runs[1].outcome, 'not_started');
    assert.equal(b.data.localThreads![lane].workId, binding.workId);
    assert.notEqual(b.data.localThreads![lane].thread, binding.thread);
    const packet = readFileSync(join(dir, 'recovery'), 'utf8');
    assert.match(packet, /Report test status only/);
    assert.doesNotMatch(packet, /Run the unit tests|never-publish|12345123-2345-4780/);
    assert.equal(readFileSync(join(dir, 'dispatches'), 'utf8'), 'start\nstart\n');
    assert.equal(readFileSync(join(dir, 'operations'), 'utf8').split('thread/resume').length, 2);
  });

for (const scenario of ['missing-read', 'missing-resume', 'owner'])
  test('missing session over stdio · ' + scenario, { skip: process.platform === 'win32' }, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'lost-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const executable = join(dir, 'codex.mjs');
    writeFileSync(executable, script(scenario), { mode: 0o700 });
    const direct = new LocalCodex({ executable, cwd: dir, hostPolicy: true });
    const { a, b, ask } = await world(t, Object.assign(new Predictable(), { direct }));
    await b.allowFull({
      op: 'full',
      key: a.data.me,
      direct: true,
      versions: [],
      unlimited: true,
      limits: defaults,
    });
    const { lane, task, progress } = ask({ body: 'Check the widget.' });
    const owner = scenario === 'owner';
    await until(() => progress(a)?.state === (owner ? 'review' : 'question'));
    const prior = b.data.localThreads![lane];
    const seq = progress(a).seq;
    if (owner) b.act({ op: 'continueLocal', task, lane, seq, hint: 'Private device nickname.' });
    else a.act({ op: 'answer', task, lane, seq, body: 'Run the widget tests.', target: b.data.me });
    await until(() => progress(a)?.state === (owner ? 'failed' : 'complete'));
    const operations = readFileSync(join(dir, 'operations'), 'utf8').trim().split('\n');
    assert.equal(
      operations.filter((x) => x === 'thread/resume').length,
      scenario === 'missing-read' ? 0 : 1,
    );
    assert.equal(operations.filter((x) => x === 'thread/start').length, owner ? 1 : 2);
    assert.equal(operations.filter((x) => x === 'turn/start').length, owner ? 1 : 2);
    assert.equal(b.data.runs.length, 2);
    assert.doesNotMatch(JSON.stringify(a.view()), /Private device|12345123-2345-4780/);
    if (owner) {
      assert.equal(b.data.localThreads?.[lane], undefined);
      assert.equal(b.data.runs[1].outcome, 'not_started');
      return;
    }
    const after = b.data.localThreads![lane];
    assert.equal(prior.workId, after.workId);
    assert.notEqual(prior.thread, after.thread);
    assert.equal(progress(a).message, 'Tests passed.');
    const packet = JSON.parse(readFileSync(join(dir, 'recovery'), 'utf8'));
    assert.equal(packet.threadId, after.thread);
    assert.equal(packet.additionalContext.privateContext, undefined);
    const context = JSON.parse(packet.additionalContext.friends.value);
    assert.equal(context.conversation, lane);
    assert.deepEqual(
      context.messages.map((m: { message: string }) => m.message),
      ['Which check?', 'Run the widget tests.'],
    );
    assert.match(packet.additionalContext.instructions.value, /Continuing a shared conversation/);
    assert.doesNotMatch(JSON.stringify(packet), /12345123-2345-4780/);
    assert.equal(b.data.audit.filter((r) => r.action === 'Codex session replaced').length, 1);
  });
