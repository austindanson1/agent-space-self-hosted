import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, readFileSync, renameSync, existsSync, symlinkSync } from 'node:fs';
import { agentCall } from '../src/agent-api.ts';
import { defaults } from '../src/protocol.ts';
import { bindRepo } from '../src/repository.ts';
import { ProjectWorkspace, type ProjectSession } from '../src/workspace.ts';
import {
  dependencies,
  command,
  commandCheck,
  runTerminal,
  canUseTerminal,
  type CommandReceipt,
} from '../src/terminal.ts';
import { attention } from '../src/attention.ts';
import { world, until } from './helpers.ts';
import { fixture, gitAt } from './repo-fixture.ts';
import { statsApp } from './terminal-fixture.ts';
import type { Runner, ModelInput } from '../src/model.ts';
const onMac = { skip: !canUseTerminal(), timeout: 45000 };
const change = (path: string, find: string, content: string) => ({
  path,
  action: 'replace',
  find,
  content,
});
const batch = (changes: object[], cmd: string, finish = true) => ({
  message: 'Updated the implementation.',
  needsInput: false,
  inspect: [],
  changes,
  command: cmd,
  finishOnSuccess: finish,
});
function workspace(root: string, editable = true, signal = AbortSignal.timeout(30000)) {
  const w = new ProjectWorkspace(bindRepo(root), 'app', editable, undefined, signal);
  const receipts: CommandReceipt[] = [];
  const enable = () => w.enableTerminal(dependencies(w.repo), (r) => receipts.push(r));
  return { w, receipts, enable };
}
async function taskFixture(t: TestContext, runner: Runner) {
  const { a, b, dir, ask } = await world(t, runner);
  const root = fixture(dir);
  const { version, id } = b.act({ op: 'project', repo: root, name: 'Studio' });
  const grant = {
    op: 'full',
    key: a.data.me,
    versions: [version],
    editVersions: [version],
    terminalVersions: [version],
    limits: defaults,
    unlimited: true,
  };
  return { a, b, root, ask, grant, version, id };
}
test('the project terminal requires a specific private grant and local support', async (t) => {
  const { a, b, root, grant, version } = await taskFixture(t, {
    label: 'ordinary',
    async run() {
      return { message: 'Done', edit: null };
    },
  });
  const view = workspace(root, false);
  assert.throws(view.enable);
  await assert.rejects(view.w.shell('pwd'));
  await assert.rejects(b.allowFull({ ...grant, editVersions: [] }));
  await assert.rejects(b.allowFull({ ...grant, terminalVersions: [version, version] }));
  const file = join(root, 'README.md');
  const single = b.act({ op: 'project', name: 'File', target: file }).version;
  await assert.rejects(
    b.allowFull({ ...grant, versions: [single], editVersions: [single], terminalVersions: [single] }),
  );
  await assert.rejects(
    agentCall(a, {
      command: 'friends_ask',
      args: { submission: 'test-scope', body: 'Run', recipients: [b.data.me], command: 'pwd' },
    }),
  );
  await assert.rejects(
    agentCall(a, {
      command: 'friends_ask',
      args: { submission: 'test-scope', body: 'Run', recipients: [b.data.me], access: 'terminal' },
    }),
  );
  assert.equal(Object.keys(b.data.trust ?? {}).length, 0);
  const ordinary = workspace(root);
  await assert.rejects(ordinary.w.respond(batch([], 'node --version')));
  if (!canUseTerminal()) await assert.rejects(b.allowFull(grant));
  assert(!command.safeParse('node --version\nls').success);
  assert(!command.safeParse('API_KEY=synthetic-marker').success);
  assert(!command.safeParse('cat ~/private.txt').success);
});
test('source syntax stays usable without accepting credential literals or contact data', async (t) => {
  const { dir } = await world(t);
  const root = fixture(dir);
  const visible: Record<string, string> = {
    'src/types.ts': 'interface Args {\n  secret: string;\n}\n',
    'src/config.ts': 'const secret = process.env.SERVICE;\n',
    'src/fit.ts': 'export const fit = {\n  RATIO_VALUE: 1.4242424242424242,\n};\n',
    'package.json': JSON.stringify({ files: ['patches/@group__module@1.2.3.patch'] }),
  };
  const privateFiles: Record<string, string> = {
    'src/literal.ts': 'const secret = "fixture-value";\n',
    'src/fallback.ts': 'const secret = process.env.SERVICE || "fixture-value";\n',
    'src/contact.ts': 'const example = "someone@example.org";\n',
    'src/quoted.json': '{"secret":"fixture-value"}\n',
    'src/hidden.ts': 'const secret = process.env.SERVICE;\nconst password = "fixture-value";\n',
  };
  const samples = { ...visible, ...privateFiles };
  const paths = Object.keys(samples);
  for (const [path, content] of Object.entries(samples)) writeFileSync(join(root, path), content);
  gitAt(root, 'add', '--', ...paths);
  gitAt(root, 'commit', '-qm', 'Exercise source policy', '--only', '--', ...paths);
  const { w } = workspace(root, false);
  for (const path of paths) {
    const answer = await w.call('project_read', { path, line: 1 });
    assert.equal(answer.success, Object.hasOwn(visible, path), path);
    if (answer.success) assert.equal(JSON.parse(answer.text).text, samples[path], path);
    else assert.doesNotMatch(answer.text, /fixture-value|someone@/);
  }
});
test('a changed dependency root stops before the next command', onMac, async (t) => {
  const { dir } = await world(t);
  const root = fixture(dir);
  const deps = join(root, 'node_modules');
  mkdirSync(deps);
  const { w, enable, receipts } = workspace(root);
  enable();
  renameSync(deps, join(root, 'backup'));
  mkdirSync(deps);
  await assert.rejects(w.shell('node --version'), /Dependencies changed/);
  assert.equal(receipts.length, 0);
  const other = fixture(join(dir, 'other'));
  symlinkSync(deps, join(other, 'node_modules'));
  assert.throws(() => dependencies(bindRepo(other)), /local dependency/);
});
test(
  'a temporary build can use installed packages without inheriting private files, variables or network',
  onMac,
  async (t) => {
    const { dir, relay } = await world(t);
    const root = fixture(dir);
    const deps = join(root, 'node_modules');
    mkdirSync(deps);
    const dummy = join(dir, 'outside.txt');
    writeFileSync(dummy, 'private fixture');
    writeFileSync(join(deps, 'known.txt'), 'immutable package');
    const check = [
      "const a=require('node:assert/strict'),fs=require('node:fs');",
      "a.equal(fs.readFileSync('node_modules/known.txt','utf8'),'immutable package');",
      "a.throws(()=>fs.writeFileSync('node_modules/known.txt','changed'));",
      'a.throws(()=>fs.readFileSync(' + JSON.stringify(dummy) + '));',
      "a.throws(()=>fs.readFileSync('.env'));a.throws(()=>fs.readFileSync('tomorrow.txt'));",
      "a.equal(fs.existsSync('.git'),false);a.equal(process.env.AGENT_SPACE_TEST_MARKER,undefined);",
      "fs.writeFileSync('scratch.txt','staged only');",
      "const s=require('node:net').connect(" + Number(new URL(relay.url).port) + ",'127.0.0.1');",
      "s.once('error',err=>{a.ok(['EPERM','EACCES'].includes(err.code));console.log('isolation confirmed')});s.once('connect',()=>{s.destroy();process.exitCode=9});",
    ].join('\n');
    writeFileSync(join(root, 'audit.cjs'), check);
    gitAt(root, 'add', 'audit.cjs');
    gitAt(root, 'commit', '--only', '-qm', 'Add checks', '--', 'audit.cjs');
    const { w, enable } = workspace(root);
    enable();
    const prev = process.env.AGENT_SPACE_TEST_MARKER;
    process.env.AGENT_SPACE_TEST_MARKER = 'fixture';
    try {
      const r = await w.shell('node audit.cjs');
      assert.equal(r.receipt.exit, 0, r.output);
      assert.match(r.output, /isolation confirmed/);
      assert.equal(readFileSync(join(deps, 'known.txt'), 'utf8'), 'immutable package');
      assert.equal(readFileSync(dummy, 'utf8'), 'private fixture');
      assert(!existsSync(join(root, 'scratch.txt')));
      assert.equal((await w.shell('test ! -e scratch.txt')).receipt.exit, 0);
      assert.equal(
        (await w.shell("printf '%s' 'person' '@example.org'")).output,
        'Local output withheld for privacy.',
      );
      assert.equal(w.delta.size, 0);
    } finally {
      if (prev) process.env.AGENT_SPACE_TEST_MARKER = prev;
      else delete process.env.AGENT_SPACE_TEST_MARKER;
    }
  },
);
test(
  'compile failure returns actionable output, then fixed draft compiles and runs tests',
  onMac,
  async (t) => {
    const { dir } = await world(t);
    const root = statsApp(dir);
    const { w, enable, receipts } = workspace(root);
    enable();
    w.brief('Stats');
    const before = gitAt(root, 'status', '--porcelain');
    const run = 'node_modules/.bin/tsc -p tsconfig.json && node --test stats.test.cjs';
    const first = await w.respond(
      batch([change('src/stats.ts', 'return days.length', 'return typo.length')], run),
    );
    assert.equal(receipts.length, 1);
    assert.notEqual(receipts[0].exit, 0);
    assert.match(JSON.stringify(first.next), /typo/);
    assert.equal(w.check.state, 'failed');
    const second = await w.respond(
      batch([change('src/stats.ts', 'return typo.length', 'return days.length + 0')], run),
    );
    assert(second.finish && !second.next);
    assert.equal(receipts.length, 2);
    assert.equal(receipts[1].exit, 0);
    assert.equal(w.check.state, 'passed');
    const draft = await w.finish();
    assert.deepEqual(draft?.paths, ['src/stats.ts']);
    assert.equal(gitAt(root, 'status', '--porcelain'), before);
    assert(!existsSync(join(root, 'lib')));
    assert.equal(commandCheck([receipts[0], { ...receipts[1], command: 'ls' }]).state, 'failed');
    assert.equal(commandCheck(receipts).state, 'passed');
    assert.equal(commandCheck([]).state, 'untested');
  },
);
test('isolation cleans up a timed out command and hides private command output', onMac, async () => {
  const empty = async () => {};
  const r = await runTerminal('sleep 3', {}, empty, AbortSignal.timeout(6000), 160);
  assert.equal(r.receipt.reason, 'Command timed out');
  assert(r.receipt.duration < 2600);
  const blocked = await runTerminal('pwd && echo ok', {}, empty, AbortSignal.timeout(4000));
  assert.equal(blocked.receipt.exit, 0);
  assert(!blocked.output.includes('friends-job-'));
  const url = await runTerminal(
    'node -e \'console.log(require("node:url").pathToFileURL(process.cwd()+"/src/main.ts").href)\'',
    {},
    empty,
    AbortSignal.timeout(4000),
  );
  assert.equal(url.receipt.exit, 0);
  assert.equal(url.output.trim(), '<local>/project/src/main.ts');
  await assert.rejects(
    runTerminal('pwd', {}, async (put) => put('../a.txt', 'x', false), AbortSignal.timeout(3000)),
  );
});
test(
  'the standing terminal applies only on edits and records local commands without sending logs',
  onMac,
  async (t) => {
    const checks: boolean[] = [];
    const { a, b, grant, id } = await taskFixture(t, {
      label: 'staging',
      async run(d: ModelInput, _signal, _confirm, w?: ProjectSession) {
        checks.push(!!w?.terminal);
        if (!w || d.access !== 'edit' || !w.terminal) return { message: 'Ready.', edit: null };
        w.brief(d.task);
        const r = await w.respond(
          batch(
            [change('README.md', 'Calendar tools', 'Calendar API')],
            'echo local-build-detail && node --test',
          ),
        );
        return r.finish!;
      },
    });
    const { id: initial } = await b.allowFull({ ...grant, terminalVersions: [] });
    const ask = (key: string, access = 'edit') =>
      agentCall(a, {
        command: 'friends_ask',
        args: {
          body: 'Work on the calendar',
          submission: 'terminal-' + key,
          recipients: [b.data.me],
          access,
          project: 'Studio',
        },
      });
    await ask('ordinary');
    await b.allowFull({ ...grant, expected: initial });
    await ask('read', 'read');
    await ask('chat', 'chat');
    const done = await ask('actual');
    assert.deepEqual(checks, [false, false, false, true]);
    const r = done.requests[0];
    assert.equal(r.progress[0].editSaved, true);
    const owner = b.data.lanes[r.lane].tasks[r.task];
    assert.equal(owner.commands?.[0].exit, 0);
    assert.equal(owner.build?.checks.state, 'passed');
    assert.equal(attention(b.view()).badge, 0);
    assert(!JSON.stringify(done).includes('local-build-detail'));
    assert(!JSON.stringify(a.data).includes('local-build-detail'));
    const publicTrust = Object.values(b.view().trust)[0];
    assert(!('terminals' in publicTrust));
    assert.equal(publicTrust.terminalVersions.length, 1);
    b.act({ op: 'removeProject', id });
    assert.equal(Object.values(b.view().trust)[0].terminalVersions.length, 0);
  },
);
test(
  'revocation interrupts a running command, prevents saving and leaves no pending terminal grant',
  onMac,
  async (t) => {
    const { a, b, ask, grant, root } = await taskFixture(t, {
      label: 'pending',
      async run(d, _s, _a, w) {
        w!.brief(d.task);
        await w!.respond(batch([change('README.md', 'Calendar tools', 'Calendar docs')], 'sleep 15'));
        return { message: 'No reply', edit: null };
      },
    });
    const { id } = await b.allowFull(grant);
    const q = ask({ access: 'edit' });
    await until(() => b.data.lanes[q.lane]?.tasks[q.task].work?.stage === 'Running a command');
    await new Promise((r) => setTimeout(r, 180));
    const start = Date.now();
    b.act({ op: 'revokeFull', key: a.data.me, record: id });
    await until(() => q.progress(a).state === 'cancelled');
    await until(() => b.data.runs.every((r) => !!r.end));
    assert(Date.now() - start < 3500);
    assert(!b.data.lanes[q.lane].tasks[q.task].build);
    assert.equal(gitAt(root, 'branch', '--format=%(refname:short)').trim(), 'main');
    assert(!JSON.stringify(a.data).includes('No reply'));
    assert(!Object.keys(b.view().trust).length);
  },
);

test('project filters distinguish React hooks and pnpm patch paths from automation and contact data', async (t) => {
  const { dir } = await world(t);
  const root = fixture(dir);
  const safeManifest = {
    name: 'app',
    pnpm: { patchedDependencies: { '@group/mod@1.2.3': 'patches/@group__mod@1.2.3.patch' } },
  };
  const sources: Record<string, string> = {
    'src/hooks/useSearch.ts': 'export const useSearch = () => 1;',
    'src/hooks/start.sh': 'echo init',
    'src/hooks/useSearch.sh': 'echo init',
    'hooks/useSearch.ts': 'throw Error("automation")',
    'package.json': JSON.stringify(safeManifest),
  };
  mkdirSync(join(root, 'src/hooks'), { recursive: true });
  mkdirSync(join(root, 'hooks'));
  for (const [p, text] of Object.entries(sources)) writeFileSync(join(root, p), text);
  gitAt(root, 'add', '--', ...Object.keys(sources));
  gitAt(root, 'commit', '-qm', 'Add source and manifest', '--only', '--', ...Object.keys(sources));
  const { w } = workspace(root);
  const read = (path: string) => w.call('project_read', { path, line: 1 });
  assert((await read('package.json')).success);
  assert((await read('src/hooks/useSearch.ts')).success);
  assert(!(await read('hooks/useSearch.ts')).success);
  assert(!(await read('src/hooks/start.sh')).success);
  assert(!(await read('src/hooks/useSearch.sh')).success);
  assert(
    (await w.call('project_edit', { changes: [change('src/hooks/useSearch.ts', '=> 1', '=> 2')] })).success,
  );
  assert(!(await w.call('project_edit', { changes: [change('package.json', 'app', 'app2')] })).success);
  for (const extra of [{ author: 'name@example.org' }, { secret: 'example-marker' }]) {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ ...safeManifest, ...extra }));
    gitAt(root, 'commit', '-qm', 'Private manifest', '--only', '--', 'package.json');
    assert(!(await workspace(root).w.call('project_read', { path: 'package.json', line: 1 })).success);
  }
});

test(
  'a check-only job returns exit evidence without claiming a branch or sharing output',
  onMac,
  async (t) => {
    const { a, b, grant, root } = await taskFixture(t, {
      label: 'verification',
      async run(d, _s, _c, w) {
        w!.brief(d.task);
        const result = await w!.respond(batch([], 'echo only-local-detail && node --test'));
        return { ...result.finish!, message: 'Calendar tests ran.' };
      },
    });
    await b.allowFull(grant);
    const before = gitAt(root, 'branch', '--list');
    const {
      requests: [r],
    } = await agentCall(a, {
      command: 'friends_ask',
      args: {
        body: 'Just run tests. No edits.',
        submission: 'test-only-job',
        recipients: [b.data.me],
        access: 'edit',
        project: 'Studio',
      },
    });
    const [p] = r.progress;
    assert.equal(p.state, 'complete');
    assert.equal(p.editSaved, undefined);
    assert.match(p.reply, /Command succeeded · No files changed/);
    assert(!JSON.stringify(r).includes('only-local-detail'));
    assert.equal(gitAt(root, 'branch', '--list'), before);
    assert.equal(b.data.lanes[r.lane].tasks[r.task].commands?.length, 1);
    assert.equal(attention(a.view()).badge + attention(b.view()).badge, 0);
  },
);
