// A full handoff between two built companions without a teammate, account or model.
// Only the Codex App Server is scripted. Use the extracted packages when supplied.
import assert from 'node:assert/strict';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { listenRelay } from '../relay/node.ts';
import { attention } from '../src/attention.ts';
import { defaults } from '../src/protocol.ts';
import { packagedOwner, packagedPlugin, stopPackages } from './package-fixture.ts';

test(
  'two compiled plugins → invite and compare → answer → edit and test once → revoke',
  {
    timeout: 60000,
    skip: process.platform === 'win32',
  },
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'space-pair-')));
    const stops: (() => Promise<void>)[] = [];
    t.after(async () => {
      await stopPackages(stops);
      rmSync(root, { recursive: true, force: true });
    });
    const relay = await listenRelay(join(root, 'relay.sqlite'), 0);
    stops.push(() => relay.close());

    async function device(name: string, build?: string) {
      const home = join(root, name);
      mkdirSync(home, { mode: 0o700 });
      const fixture = join(home, 'codex.mjs');
      copyFileSync('tests/fixtures/clarification.mjs', fixture);
      chmodSync(fixture, 0o700);
      const env = {
        HOME: home,
        TMPDIR: root,
        PATH: process.env.PATH ?? '',
        AGENT_SPACE_HOME: join(home, 'state'),
        CODEX_HOME: join(home, 'codex'),
        AGENT_SPACE_CODEX_BIN: fixture,
        AGENT_SPACE_HOST_POLICY: '1',
        AGENT_SPACE_RELAY: relay.url,
      };
      const main = resolve(build ?? 'dist');
      const command = existsSync(join(main, 'node')) ? join(main, 'node') : process.execPath;
      const owner = await packagedOwner(main, command, env, stops);
      assert(!owner.initialized);
      await owner.act({ op: 'setup', name, relay: relay.url, limits: defaults, approvalAlerts: true });
      await owner.wait((v) => v.online === 'live');
      const plugin = resolve(build ? join(build, 'marketplace') : '.', 'plugins/agent-space');
      const version = JSON.parse(readFileSync(join(plugin, 'plugin.json'), 'utf8')).version;
      const { call } = await packagedPlugin(
        { command, args: [join(plugin, 'bridge.cjs')], env, cwd: home },
        version,
        stops,
      );
      assert.equal((await call('friends_list')).me, owner.key);
      return { ...owner, home, call };
    }
    const a = await device('Eli', process.env.AGENT_SPACE_SENDER_BUILD);
    const b = await device('Maya', process.env.AGENT_SPACE_CANDIDATE_BUILD);
    const { call } = a;
    // Pass the full install line exactly as a new user would paste it. Neither
    // plugin may confirm the contact, grant access or spend a turn on its own.
    const inviteRequest = { submission: 'first-invite-qa' };
    const { prompt } = await call('friends_invite', inviteRequest);
    assert(prompt.includes('https://github.com/austindanson1/agent-space-self-hosted using INSTALL.md'));
    assert(!prompt.includes('\n') && !prompt.includes('/releases/download/'));
    assert((await call('friends_invite', inviteRequest)).prompt === prompt);
    const joinRequest = { invite: prompt };
    const claim = await b.call('friends_join', joinRequest);
    assert.equal(claim.status, 'compare');
    assert((await b.call('friends_join', joinRequest)).code === claim.code);
    const pending = await a.wait((v) => v.pending.length === 1);
    assert(claim.code && pending.pending[0].code === claim.code);
    for (const endpoint of [a, b]) {
      assert.equal((await endpoint.call('friends_list')).friends.length, 0);
    }
    await a.act({ op: 'pair', id: pending.pending[0].id, accept: true });
    await b.wait((v) => !!v.contacts[a.key]);
    assert.equal((await b.call('friends_join', joinRequest)).status, 'already_connected');
    for (const endpoint of [a, b]) {
      const view = await endpoint.view();
      assert.equal((await endpoint.call('friends_list')).friends.length, 1);
      assert.equal(Object.keys(view.trust).length + Object.keys(view.grants).length, 0);
      assert.equal(view.runs.length, 0);
    }
    const rule = await b.act({
      op: 'full',
      key: a.key,
      direct: true,
      unlimited: false,
      limits: defaults,
      versions: [],
    });

    const project = join(b.home, 'code', 'aurora-kit');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'README.md'), 'Download indicator');
    writeFileSync(
      join(project, 'check.cjs'),
      [
        "const progress=require('./progress.cjs');",
        'const values=[[5,10],[2,1],[1,0],[-1,1]].map(p=>progress(...p));',
        "require('node:assert/strict').deepEqual(values,[0.5,1,0,0]);",
        "console.log('Checks passed for '+values.join(', ')+'.');",
      ].join('\n'),
    );
    const request = {
      recipients: [b.key],
      body: 'Handle out-of-range values for the download indicator and run the checks.',
      title: 'Progress bar',
      submission: 'isolated-qa-request',
      waitSeconds: 8,
    };
    const [
      {
        lane,
        task,
        progress: [question],
      },
    ] = (await call('friends_ask', request)).requests;
    assert.equal(question.state, 'question');
    assert.equal(attention(await b.view()).badge, 0);
    const answer = {
      lane,
      task,
      seq: question.seq,
      target: b.key,
      body: 'The repo is example/aurora-kit.',
      waitSeconds: 8,
    };
    const [result] = (await call('friends_answer', answer)).requests;
    assert.equal(result.task, task);
    assert.equal(
      result.progress[0].state,
      'complete',
      /[\\/]\./.test(project)
        ? 'Project discovery skips hidden folders. Set TMPDIR to a visible directory for this test.'
        : undefined,
    );
    assert.equal(result.progress[0].reply, 'Checks passed for 0.5, 1, 0, 0.');
    assert(Number.isFinite(result.progress[0].receipt.codexStartedMs));
    const read = await call('friends_read', { lane, task, waitSeconds: 0 });
    assert.equal(read.messages.at(-1).agent, true);
    assert(!JSON.stringify(read).includes(root));
    assert(!JSON.stringify(read).includes('fixture-only'));
    assert.equal((await call('friends_ask', request)).requests[0].task, task);
    const finished = await b.view();
    assert.equal(finished.runs.length, 2);
    assert.equal(attention(finished).badge, 0);
    await b.act({ op: 'revokeFull', record: rule.id, key: a.key });
    const [hold] = (
      await call('friends_ask', {
        lane,
        submission: 'after-qa-revoke',
        body: 'Check again.',
        waitSeconds: 4,
      })
    ).requests;
    assert.equal(hold.progress[0].state, 'waiting');
    assert.equal((await b.view()).runs.length, 2);
    assert.equal(readFileSync(join(b.home, 'turns'), 'utf8'), 'first\nfollow-up\n');
    await b.act({ op: 'decline', lane, task: hold.task });
    await a.wait((v) => v.lanes[lane].tasks[hold.task].progress[b.key].state === 'declined');
  },
);
