import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalCodex } from '../src/direct.ts';
import { defaults } from '../src/protocol.ts';
import { agentCall } from '../src/agent-api.ts';
import { attention } from '../src/attention.ts';
import { Predictable, world, until } from './helpers.ts';

// An App Server peer for direct sessions. Declining a supported interaction
// must leave this same turn live without choosing an option or approving work.
const secret = 'local-only.example';
const question = {
  id: 'q',
  header: 'Choose',
  question: secret,
  isSecret: true,
  isOther: false,
  options: [
    { label: 'Accept', description: secret },
    { label: 'Stop', description: secret },
  ],
};
const prompt = { itemId: 'q1', questions: [question], isBlocking: true, autoResolutionMs: null };
const form = {
  serverName: secret,
  message: secret,
  mode: 'form',
  _meta: { private: secret },
  requestedSchema: { type: 'object', properties: {} },
};
const url = {
  serverName: secret,
  message: secret,
  mode: 'url',
  url: 'https://' + secret,
  elicitationId: 'e',
};
const interactions = {
  input: prompt,
  optional: { ...prompt, isBlocking: false },
  form,
  url,
  extended: { ...form, mode: 'openai/form' },
  alias: { ...form, mode: 'openaiForm' },
  stale: { ...prompt, turnId: 'past' },
  empty: { ...prompt, questions: [] },
  duplicate: { ...prompt, questions: [question, question] },
  unbound: { ...url, turnId: null },
  foreign: { ...form, threadId: 'elsewhere' },
  missingSchema: { ...form, requestedSchema: null },
  unknown: { ...form, mode: 'unknown' },
  missingId: { ...url, elicitationId: '' },
};
const unanswered = ['input', 'optional'];
const declined = ['form', 'url', 'extended', 'alias'];

function server(scenario: string) {
  return `#!/usr/bin/env node
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const scenario=${JSON.stringify(scenario)}, secret='local-only.example';
const interaction=${JSON.stringify(interactions[scenario as keyof typeof interactions])};
const threadId='72345123-2345-4780-9332-f3511e71d8ea', turnId='turn', itemId='tool';
const roll={threadId,turnId}, send=x=>console.log(JSON.stringify(x));
const file=scenario==='file', permission=scenario==='permissions';
const readOnly=scenario==='readonly';
const methodName=interaction?(interaction.questions?'item/tool/requestUserInput':'mcpServer/elicitation/request'):
  permission?'item/permissions/requestApproval':file?'item/fileChange/requestApproval':'item/commandExecution/requestApproval';
for await(const line of createInterface({input:process.stdin})){
  const {method,id,params,result}=JSON.parse(line);
  if(id===undefined) continue;
  const respond=result=>send({id,result});
  if(!method) {
    appendFileSync('received',JSON.stringify({id,result})+'\\n');
    assert.equal(id,permission?0:'extra');
    assert.deepEqual(result,interaction?(interaction.questions?{answers:{}}:{action:'decline',content:null,_meta:null}):
      permission?{permissions:{},scope:'turn'}:{decision:'decline'});
    if(scenario==='stop'){
      send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'interrupted'}}});
      continue;
    }
    const answer=permission||scenario==='url'?{message:'Choose the local test data.',next:'owner_action'}:
      file||interaction?{message:'Read the existing fixture. Its two checks passed.',next:'complete'}:
      scenario==='review'?{message:'Waiting on example@example.com.',next:'blocked'}:
      {message:'Two offline tests passed. The online check needs authorization.',next:'blocked'};
    send({method:'item/completed',params:{...roll,item:{type:'agentMessage',text:JSON.stringify(answer)}}});
    send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}});
    continue;
  }
  if(method==='config/read')respond({config:{sandbox_mode:readOnly?'read-only':'workspace-write',approval_policy:'on-request'}});
  else if(method==='account/read')respond({account:{type:'chatgpt'},userId:'fixture-owner'});
  else if(method==='thread/start'){
    assert.equal(params.sandbox,undefined);
    assert.equal(params.approvalPolicy,undefined);
    respond({thread:{id:threadId,ephemeral:false},cwd:params.cwd,modelProvider:'openai',sandbox:{type:readOnly?'readOnly':'workspaceWrite'},approvalPolicy:'on-request'});
  }else if(method==='turn/start'){
    appendFileSync('turns','one\\n');
    assert(params.outputSchema.properties.next.enum.includes('blocked'));
    assert.match(params.additionalContext.instructions.value,readOnly?/read-only/:/writable workspace/);
    const turn={id:turnId,status:'inProgress'};
    respond({turn});
    send({method:'turn/started',params:{threadId,turn}});
    const extra=permission?{permissions:{network:{enabled:true}}}:file?{grantRoot:secret}:
      {command:secret,networkApprovalContext:{host:secret,protocol:'https'},availableDecisions:scenario==='no-decline'?['accept','cancel']:['accept','acceptForSession','decline']};
    send({method:methodName,id:permission?0:'extra',params:interaction?{...roll,...interaction}:{...roll,itemId,...extra,
      ...(scenario==='other-turn'?{turnId:'another'}:{}),...(scenario==='other-thread'?{threadId:'another'}:{})}});
  }else respond({});
}`;
}

for (const scenario of [
  'network',
  'file',
  'permissions',
  'review',
  'readonly',
  'stop',
  'no-decline',
  'other-turn',
  'other-thread',
  ...Object.keys(interactions),
]) {
  test('direct permission boundary · ' + scenario, { skip: process.platform === 'win32' }, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'as-decision-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const executable = join(dir, 'server.mjs');
    writeFileSync(executable, server(scenario), { mode: 0o700 });
    const direct = new LocalCodex({ executable, cwd: dir });
    const { a, b, ask } = await world(t, Object.assign(new Predictable(), { direct }));
    await b.allowFull({
      op: 'full',
      key: a.data.me,
      direct: true,
      versions: [],
      unlimited: true,
      limits: defaults,
    });
    const { lane, task, progress } = ask({ body: 'Check the fixture and report confirmed results.' });
    const interactive = scenario in interactions;
    const refused = interactive
      ? !unanswered.includes(scenario) && !declined.includes(scenario)
      : ['other-turn', 'other-thread', 'no-decline'].includes(scenario);
    const expected =
      refused || scenario === 'stop'
        ? 'failed'
        : scenario === 'file' || (interactive && scenario !== 'url')
          ? 'complete'
          : ['permissions', 'review', 'url'].includes(scenario)
            ? 'review'
            : 'blocked';
    await until(
      () => progress(a)?.state === expected,
      'Expected ' + expected + ', found no matching result.',
    );
    const received = join(dir, 'received');
    assert.equal(readFileSync(join(dir, 'turns'), 'utf8'), 'one\n');
    assert.equal(b.data.runs.length, 1);
    assert.equal(a.data.runs.length, 0);
    if (refused) assert(!existsSync(received));
    else
      assert.deepEqual(
        JSON.parse(readFileSync(received, 'utf8')),
        unanswered.includes(scenario)
          ? { id: 'extra', result: { answers: {} } }
          : declined.includes(scenario)
            ? { id: 'extra', result: { action: 'decline', content: null, _meta: null } }
            : scenario === 'permissions'
              ? { id: 0, result: { permissions: {}, scope: 'turn' } }
              : { id: 'extra', result: { decision: 'decline' } },
      );
    if (expected === 'review') assert.equal(progress(a).message, undefined);
    if (scenario === 'permissions' || scenario === 'url') {
      assert.equal(b.data.lanes[lane].tasks[task].ownerStep, 'owner_action');
      assert.equal(attention(b.view()).badge, 1);
    }
    if (scenario === 'review') {
      assert(b.data.lanes[lane].tasks[task].blockedReply);
      b.act({ op: 'release', lane, task, body: 'Pending access.' });
      await until(() => progress(a).state === 'blocked');
      assert.equal(progress(a).message, 'Pending access.');
      assert.equal(b.data.lanes[lane].tasks[task].blockedReply, undefined);
    }
    if (expected === 'blocked' || expected === 'complete') {
      const audit = b.data.audit.filter(
        (e) =>
          e.action === (interactive ? 'Interactive input withheld' : 'Extra permission withheld') &&
          e.subject === task,
      );
      assert.deepEqual(
        audit.map((e) => e.note),
        [interactive ? 'input' : scenario === 'file' ? 'file' : 'network'],
      );
      assert.equal(attention(b.view()).badge, 0);
      assert.equal(b.data.runs[0].outcome, expected);
      assert.match(progress(a).message!, /checks passed|tests passed/);
    }
    if (expected === 'failed')
      assert.match(progress(a).message!, interactive ? /interactive answer/ : /local permission check/);
    const view = await agentCall(a, { command: 'friends_read', args: { lane, task, waitSeconds: 0 } });
    assert.equal(view.tasks[0].nextRead, undefined);
    assert.equal(
      view.tasks[0].progress[0].blocker,
      progress(a).state === 'blocked' ? progress(a).message : undefined,
    );
    assert.doesNotMatch(
      JSON.stringify([a.view(), b.data.audit, view]),
      /local-only.example|example@example.com|Choose the local|72345123-2345/,
    );
  });
}
