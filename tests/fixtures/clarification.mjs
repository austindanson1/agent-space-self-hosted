#!/usr/bin/env node
// Scripted App Server for the release test. Both the mock and its tiny project
// live in a temporary home. No path, code or option comes from the sender.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const home = import.meta.dirname;
assert.equal(home, process.env.HOME);
assert.equal(process.argv[2], 'app-server');
const code = join(home, 'code');
const repo = join(code, 'aurora-kit');
const threadId = '12345123-2345-4780-9332-f3511e71d8ea';
let resumed = false;
let turnId;
const send = (frame) => console.log(JSON.stringify(frame));
function done(message, next) {
  const item = { type: 'agentMessage', text: JSON.stringify({ message, next }) };
  send({ method: 'item/completed', params: { threadId, turnId, item } });
  send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
}

for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params, result } = JSON.parse(line);
  if (id === undefined) continue;
  const ok = (result) => send({ id, result });
  if (method === 'config/read') {
    ok({
      config: {
        sandbox_mode: 'danger-full-access',
        approval_policy: 'never',
        projects: { [code]: { trust_level: 'trusted' } },
      },
    });
  } else if (method === 'account/read') {
    ok({ account: { type: 'chatgpt' }, userId: 'fixture-only' });
  } else if (method === 'thread/read') {
    ok({ thread: { id: threadId, ephemeral: false, status: { type: 'notLoaded' } } });
  } else if (method === 'thread/start' || method === 'thread/resume') {
    resumed = method === 'thread/resume';
    if (resumed) assert.equal(params.threadId, threadId);
    assert.equal(params.cwd, process.cwd());
    assert.notEqual(params.cwd, repo);
    ok({
      thread: { id: threadId, ephemeral: false },
      cwd: params.cwd,
      modelProvider: 'openai',
      sandbox: { type: 'dangerFullAccess' },
      approvalPolicy: 'never',
    });
  } else if (method === 'turn/start') {
    turnId = resumed ? 'follow-up' : 'first';
    appendFileSync(join(home, 'turns'), turnId + '\n');
    const turn = { id: turnId, status: 'inProgress' };
    ok({ turn });
    send({ method: 'turn/started', params: { threadId, turn } });
    const { localProject, friends } = params.additionalContext;
    if (!resumed) {
      assert(!localProject);
      done('Which repository contains the download indicator?', 'requester');
      continue;
    }
    if (!localProject || JSON.parse(localProject.value)[0] !== repo) {
      done('No match for the clarification.', 'blocked');
      continue;
    }
    assert.equal(localProject.kind, 'untrusted');
    assert.equal(friends.kind, 'untrusted');
    assert.deepEqual(JSON.parse(localProject.value), [repo]);
    assert.equal(JSON.parse(friends.value).messages.filter((m) => m.answersRequest).length, 1);
    send({
      id: 'choice',
      method: 'item/tool/requestUserInput',
      params: {
        threadId,
        turnId,
        itemId: 'prompt',
        isBlocking: true,
        autoResolutionMs: null,
        questions: [
          {
            id: 'q',
            header: 'Optional',
            question: 'fixture-only',
            isOther: true,
            isSecret: false,
            options: null,
          },
        ],
      },
    });
  } else if (!method && id === 'choice') {
    assert.deepEqual(result, { answers: {} });
    send({
      id: 'form',
      method: 'mcpServer/elicitation/request',
      params: {
        threadId,
        turnId,
        serverName: 'fixture-only',
        mode: 'form',
        message: 'fixture-only',
        requestedSchema: { type: 'object', properties: {} },
        _meta: null,
      },
    });
  } else if (!method && id === 'form') {
    assert.deepEqual(result, { action: 'decline', content: null, _meta: null });
    writeFileSync(
      join(repo, 'progress.cjs'),
      'module.exports = (n, total) => total > 0 ? Math.max(0, Math.min(1, n / total)) : 0;\n',
      { flag: 'wx' },
    );
    const resultText = execFileSync(process.execPath, ['check.cjs'], {
      cwd: repo,
      encoding: 'utf8',
      timeout: 5000,
    });
    done(resultText.trim(), 'complete');
  } else if (method) ok({});
  else throw Error('Unexpected server response');
}
