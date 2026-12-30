import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  mkdirSync,
  writeFileSync,
  renameSync,
  symlinkSync,
  existsSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { fixture, gitAt } from './repo-fixture.ts';
import { attention } from '../src/attention.ts';
import { checkAudit } from '../src/store.ts';
import { defaults } from '../src/protocol.ts';
import { agentCall } from '../src/agent-api.ts';
import { until, world, pair } from './helpers.ts';
import { bindRepo, buildDiff, publishBuild, verifyRepo } from '../src/repository.ts';
import { ProjectLimitError, ProjectWorkspace, type ProjectSession } from '../src/workspace.ts';
import { runTests } from '../src/checks.ts';
import { practice } from '../src/practice.ts';
import type { ModelInput, Runner } from '../src/model.ts';

const create = (path: string, content = 'A new file\n') => ({ path, action: 'create', find: '', content });
const replace = (path: string, find: string, content: string) => ({
  path,
  action: 'replace',
  find,
  content,
});
const proposal = (changes: object[], message = 'Updated the calendar.') => ({
  message,
  needsInput: false,
  inspect: [],
  changes,
});
const first = [
  create(
    'src/weekday.mjs',
    'export function isWeekday(s){return ![0,6].includes(new Date(s).getUTCDay())}\n',
  ),
  replace(
    'src/index.mjs',
    'export { daysBetween }',
    "export { isWeekday } from './weekday.mjs';\nexport { daysBetween }",
  ),
  replace('README.md', '# Calendar tools', '# Calendar tools\nUse isWeekday for work days.'),
  create(
    'weekday.test.mjs',
    "import test from 'node:test'; import assert from 'node:assert/strict'; import {isWeekday} from './src/index.mjs'; test('weekend',()=>assert.equal(isWeekday('2026-12-20'),false));\n",
  ),
];
class Author implements Runner {
  label = 'test';
  checksAccount = true;
  calls = 0;
  more = 0;
  beforeReturn?: () => void;
  async account() {
    return 'test-owner';
  }
  async run(data: ModelInput, signal: AbortSignal, allow?: (id: string) => void, w?: ProjectSession) {
    this.calls++;
    allow?.(await this.account());
    if (!w) return { message: 'Chat without code.', edit: null };
    const files = w.brief(data.task);
    assert(!JSON.stringify(data).includes('Calendar tools'));
    assert(!JSON.stringify(files).includes('Uncommitted owner draft'));
    assert(!JSON.stringify(files).includes('Local only'));
    if (data.access === 'read') return { message: 'A calendar library.', edit: null };
    for (let i = 0; i < this.more; i++) if (!w.more('test-owner', i + 2)) throw new ProjectLimitError();
    const next = data.task === 'Follow up' ? [replace('README.md', 'work days', 'weekdays')] : first;
    const r = await w.respond(proposal(next));
    assert(r.finish && !r.next, 'Expected a complete proposal.');
    this.beforeReturn?.();
    signal.throwIfAborted();
    return r.finish;
  }
}
async function setup(t: TestContext) {
  const runner = new Author(),
    ctx = await world(t, runner);
  const { dir, a, b } = ctx;
  const root = fixture(realpathSync(dir));
  const { id, version } = b.act({ op: 'project', name: 'Studio', repo: root });
  const permission = {
    op: 'full',
    key: a.data.me,
    versions: [version],
    editVersions: [version],
    unlimited: true,
    limits: defaults,
  };
  const grant = (extra: object = {}) => b.allowFull({ ...permission, ...extra });
  const workspace = (edit = true) =>
    new ProjectWorkspace(b.data.projects[id].repo!, id, edit, undefined, AbortSignal.timeout(18000));
  return { ...ctx, id, runner, root, version, grant, workspace };
}
test('one project grant produces a tested feature branch and extends it across a private conversation', async (t) => {
  const { a, b, root, ask, grant, runner } = await setup(t);
  const original = gitAt(root, 'status', '--porcelain'),
    originalTree = gitAt(root, 'write-tree'),
    originalCommit = gitAt(root, 'rev-parse', 'HEAD');
  const { id } = await grant();
  const one = ask({ access: 'edit', body: 'Build a feature' });
  await until(() => one.progress(a)?.state === 'complete', 'Failed to build', 12000);
  const branch = b.data.lanes[one.lane].tasks[one.task].build!;
  assert.equal(one.progress(a)?.seq, 3);
  assert.equal(one.progress(a)?.editSaved, true);
  assert.equal(branch.phase, 'saved');
  assert.equal(branch.paths.length, 4);
  if (process.platform === 'darwin') assert.equal(branch.checks.state, 'passed');
  assert.match(branch.branch, /^codex\/friends-[0-9a-f]{8}$/);
  assert.match(gitAt(root, 'show', branch.branch + ':README.md'), /work days/);
  assert.match(b.act({ op: 'buildDiff', lane: one.lane, task: one.task }).diff, /isWeekday/);
  assert.equal(attention(b.view()).badge, 0);
  assert.throws(() => b.act({ op: 'project', name: 'studio', repo: root }), /already connected/);
  const two = ask({ access: 'edit', project: 'stUDio', body: 'Follow up' }, false, one.lane);
  await until(() => two.progress(a)?.state === 'complete', 'Follow-up did not finish', 12000);
  const follow = b.data.lanes[one.lane].tasks[two.task].build!;
  assert.equal(follow.branch, branch.branch);
  assert.equal(follow.parent, branch.commit);
  assert.equal(gitAt(root, 'rev-parse', branch.branch + '^').trim(), branch.commit);
  assert.match(gitAt(root, 'show', branch.branch + ':README.md'), /weekdays/);
  assert.equal(gitAt(root, 'status', '--porcelain'), original);
  assert.equal(gitAt(root, 'write-tree'), originalTree);
  assert.equal(gitAt(root, 'rev-parse', 'HEAD'), originalCommit);
  assert.equal(gitAt(root, 'branch', '--show-current').trim(), 'main');
  assert.equal(existsSync(join(root, 'src', 'weekday.mjs')), false);
  const result = JSON.stringify(await agentCall(a, { command: 'friends_read', args: { lane: one.lane } }));
  assert(!result.includes(root) && !result.includes('getUTCDay') && !result.includes('Calendar tools'));
  assert(result.includes(branch.branch));
  assert(checkAudit(b.data.audit));
  b.act({ op: 'revokeFull', record: id, key: a.data.me });
  const third = ask({ access: 'edit' }, false, one.lane);
  await until(() => third.progress()?.state === 'waiting');
  assert.equal(runner.calls, 2);
  assert.equal(attention(b.view()).badge, 1);
});
test('a read grant cannot upgrade to build, grant group access or follow a renamed project', async (t) => {
  const { a, b, c, ask, grant, id, root, runner } = await setup(t);
  await pair(a, c);
  await grant({ editVersions: [] });
  const q = ask({ access: 'read' });
  await until(() => q.progress(a)?.state === 'complete');
  const pending = ask({ access: 'edit' }),
    group = ask({ access: 'read' }, true),
    unknown = ask({ project: 'Studio tools', access: 'edit' });
  await until(() => pending.progress() && group.progress() && unknown.progress());
  assert.equal(group.progress()?.state, 'waiting');
  assert.equal(pending.progress()?.state, 'waiting');
  assert.equal(unknown.progress()?.state, 'waiting');
  b.act({ op: 'removeProject', id });
  b.act({ op: 'project', repo: root, name: 'Studio' });
  const fresh = ask({ access: 'read' });
  await until(() => fresh.progress()?.state === 'waiting');
  assert.equal(runner.calls, 1);
  assert.equal(gitAt(root, 'branch', '--format=%(refname:short)').trim(), 'main');
});
test('allow once reviews a whole diff before creating the branch, never one prompt per path', async (t) => {
  const { a, b, ask, root } = await setup(t);
  const req = ask({ access: 'edit' });
  await until(() => req.progress()?.state === 'waiting');
  req.allow('once', false);
  await until(() => req.progress(a)?.state === 'review', 'No review', 10000);
  const { lane, task } = req,
    bld = b.data.lanes[lane].tasks[task].build!;
  assert.equal(bld.phase, 'proposed');
  assert.equal(gitAt(root, 'branch', '--format=%(refname:short)').trim(), 'main');
  assert.equal(req.progress(a)?.message, undefined);
  assert.match(b.act({ op: 'buildDiff', lane, task }).diff, /weekday\.test/);
  b.act({ op: 'release', lane, task, body: 'Updated the library.' });
  await until(() => req.progress(a)?.editSaved);
  assert.equal(gitAt(root, 'rev-parse', bld.branch).trim(), bld.commit);
  assert.throws(() => b.act({ op: 'release', lane, task, body: 'Duplicate' }));
});
test('revocation after code generation discards the entire pending feature and reply', async (t) => {
  const { a, b, ask, root, grant, runner } = await setup(t);
  const { id } = await grant();
  runner.beforeReturn = () => b.act({ op: 'revokeFull', record: id, key: a.data.me });
  const req = ask({ access: 'edit' });
  await until(() => req.progress()?.state === 'cancelled', 'Cancellation did not finish', 10000);
  assert.equal(req.progress()?.editSaved, undefined);
  assert.equal(req.progress()?.message, undefined);
  assert.equal(gitAt(root, 'branch', '--format=%(refname:short)').trim(), 'main');
});
test('approving an incoming build does not revive old work or grant it to other friends', async (t) => {
  const { a, b, ask, grant, runner } = await setup(t);
  const old = ask({ access: 'edit' }),
    chosen = ask({ access: 'edit' });
  await until(() => chosen.progress() && old.progress());
  await grant({ cause: { lane: chosen.lane, task: chosen.task } });
  await until(() => chosen.progress(a)?.state === 'complete', 'No branch', 12000);
  assert.equal(old.progress()?.state, 'waiting');
  assert.equal(chosen.progress(a)?.editSaved, true);
  assert.equal(runner.calls, 1);
  assert.equal(attention(b.view()).badge, 1);
});
test('additional project passes debit the allowance and a partial batch cannot publish', async (t) => {
  const { a, b, ask, root, grant, runner } = await setup(t);
  runner.more = 2;
  await grant({ unlimited: false, limits: { ...defaults, lane: 2, weekly: 2 } });
  const req = ask({ access: 'edit' });
  await until(() => req.progress(a)?.state === 'limit');
  assert.equal(b.view().usage[a.data.me], 2);
  assert.equal(b.view().capped[a.data.me], 2);
  assert.equal(gitAt(root, 'branch', '--format=%(refname:short)').trim(), 'main');
  assert.equal(req.progress()?.editSaved, undefined);
});
test('the filtered snapshot omits links, credentials, private patterns and uncommitted work', async (t) => {
  const { root, workspace } = await setup(t);
  const outside = join(root, '..', 'outside.md');
  writeFileSync(outside, 'Test outside content');
  symlinkSync(outside, join(root, 'link.md'));
  writeFileSync(join(root, 'example.json'), '{"api_key": "fictional-fixture-value"}');
  writeFileSync(join(root, 'person.md'), 'alex@example.org');
  writeFileSync(join(root, 'users.json'), '[{"name":"fictional-profile"}]');
  mkdirSync(join(root, 'secrets'));
  writeFileSync(join(root, 'secrets', 'note.md'), 'Test inside secrets');
  gitAt(root, 'add', 'link.md', 'example.json', 'person.md', 'users.json', 'secrets/note.md');
  gitAt(
    root,
    'commit',
    '--only',
    '-qm',
    'Add filtered examples',
    'link.md',
    'example.json',
    'person.md',
    'users.json',
    'secrets/note.md',
  );
  const w = workspace();
  const value = JSON.stringify(w.brief('Calendar'));
  assert(
    !/outside content|example.org|inside secrets|fictional-profile|fixture-value|exclude-this-line|tomorrow|scratch-local|Uncommitted/.test(
      value,
    ),
  );
  for (const path of [
    '../outside.md',
    'link.md',
    'example.json',
    'person.md',
    'users.json',
    'secrets/note.md',
    '.env',
    'tomorrow.txt',
    'scratch-local.txt',
    '.git/config',
  ]) {
    assert.equal((await w.call('project_read', { path, line: 1 })).success, false, path);
  }
  const searched = await w.call('project_search', { prefix: '', text: 'fixture-value' });
  assert.deepEqual(JSON.parse(searched.text).matches, []);
  assert.match(readFileSync(outside, 'utf8'), /outside content/);
});
test('read-only projects cannot write or test and unsafe paths invalidate all proposed edits', async (t) => {
  const { workspace } = await setup(t);
  const read = workspace(false);
  await assert.rejects(read.call('project_edit', { changes: first }));
  await assert.rejects(read.call('project_test', {}));
  const w = workspace();
  w.brief('feature');
  for (const path of [
    '../../outside.js',
    '/tmp/data.js',
    '../outside.md',
    '.github/workflows/update.yml',
    'file\\private.md',
    'package.json',
    'AGENTS.md',
    'foo/.git/config.ts',
    'src/index.mjs/module.ts',
    'src/INDEX.mjs',
    'dist/code.ts',
    'foo/../settings.ts',
    'node_modules/evil.js',
  ]) {
    const attempted = await w.call('project_edit', { changes: [create('new.md'), create(path)] });
    assert.equal(attempted.success, false, path);
    assert.equal(w.delta.size, 0);
  }
  const fail = await w.call('project_edit', {
    changes: [create('new.md'), replace('README.md', 'unknown', 'different')],
  });
  assert(!fail.success);
  assert.equal(w.delta.size, 0);
  assert.equal(
    (await w.call('project_edit', { changes: [create('src/notes.ts', 'customer@example.org')] })).success,
    false,
  );
  assert.equal(w.delta.size, 0);
});

test('the project must remain the original folder and the original branch lineage', async (t) => {
  const { root, workspace, b, id, version } = await setup(t);
  const original = gitAt(root, 'status', '--porcelain');
  assert.deepEqual(b.act({ op: 'checkProject', id, version }), { base: 'main' });
  assert.throws(() => b.act({ op: 'checkProject', id, version: id }));
  assert.equal(b.data.runs.length, 0);
  assert.equal(gitAt(root, 'status', '--porcelain'), original);
  const binding = bindRepo(root);
  assert.throws(() => bindRepo(join(root, 'src')));
  renameSync(root, root + '.moved');
  mkdirSync(root);
  gitAt(root, 'init', '-q', '-b', 'main');
  assert.throws(() => verifyRepo(binding));
  assert.throws(() => b.act({ op: 'checkProject', id, version }), /folder/);
  assert.throws(() => workspace());
});
test('the branch update refuses a concurrent checkout and ignores repository hooks', async (t) => {
  const { root, workspace } = await setup(t);
  const marker = join(root, 'hook-fired');
  writeFileSync(join(root, '.git', 'hooks', 'reference-transaction'), '#!/bin/sh\ntouch hook-fired\n', {
    mode: 0o755,
  });
  const w = workspace();
  w.brief('Calendar');
  const ready = await w.respond(proposal(first));
  assert(ready.finish);
  const b = (await w.finish())!;
  b.phase = 'prepared';
  publishBuild(w.repo, b);
  b.phase = 'saved';
  assert(!existsSync(marker));
  assert.match(buildDiff(w.repo, b), /isWeekday/);
  const next = new ProjectWorkspace(w.repo, w.project, true, b, AbortSignal.timeout(12000));
  next.brief('Follow up');
  await next.respond(proposal([replace('README.md', 'work days', 'weekdays')]));
  const future = (await next.finish())!;
  future.phase = 'prepared';
  const checkout = join(root, '..', 'review');
  gitAt(root, 'worktree', 'add', '--quiet', checkout, b.branch);
  assert.throws(() => publishBuild(w.repo, future), /checked out/);
  assert.equal(gitAt(root, 'rev-parse', b.branch).trim(), b.commit);
  gitAt(root, 'worktree', 'remove', checkout);
  gitAt(root, 'branch', '-f', b.branch, 'main');
  assert.throws(() => publishBuild(w.repo, future), /changed/);
});
test('structured inspection can locate code, add and remove files, and recheck a revised proposal', async (t) => {
  const { workspace } = await setup(t);
  const w = workspace();
  const r = await w.respond({
    ...proposal([]),
    inspect: [
      { op: 'list', value: 'calendar', prefix: '', start: 0 },
      { op: 'search', value: 'daysBetween', prefix: 'src', start: 0 },
      { op: 'read', value: 'README.md', prefix: '', start: 1 },
    ],
  });
  assert.match(JSON.stringify(r.next), /Calendar tools/);
  const step = await w.respond(
    proposal([{ action: 'delete', path: 'README.md', find: '', content: '' }, create('Guide.md')]),
  );
  assert(step.finish);
  const result = (await w.finish())!;
  assert.deepEqual(result.paths, ['Guide.md', 'README.md']);
  await assert.rejects(w.call('project_read', { path: 'Guide.md', line: 1 }));
});
test(
  'offline checks run on the staged draft without host files, network, writes, subprocesses or secrets',
  { skip: process.platform !== 'darwin' },
  async () => {
    const files = new Map([
      ['src/count.ts', 'export const count=2'],
      [
        'count.test.mjs',
        [
          "import {test} from 'node:test'; import assert from 'node:assert/strict'; import {readFileSync,writeFileSync} from 'node:fs'; import {spawnSync} from 'node:child_process'; import {connect} from 'node:net'; import {count} from './src/count.ts';",
          "test('isolated', async()=>{",
          'assert.equal(count,2); assert.equal(process.env.AGENT_SPACE_TEST_ENV,undefined);',
          "assert.throws(()=>readFileSync('../outside.txt','utf8'),e=>e.code==='ERR_ACCESS_DENIED');",
          "assert.throws(()=>writeFileSync('output.txt','test'));",
          "assert.throws(()=>spawnSync('echo',['test']));",
          "await new Promise((ok,fail)=>{ const s=connect({host:'127.0.0.1',port:1});s.on('connect',()=>{s.destroy();fail()});s.on('error',e=>['EACCES','EPERM','ERR_ACCESS_DENIED'].includes(e.code)?ok():fail(e)); });",
          '});',
        ].join('\n'),
      ],
    ]);
    const result = await runTests(files, AbortSignal.timeout(10000));
    assert.equal(result.check.state, 'passed', result.report);
  },
);
test(
  'a failed check is recorded and a subsequent fix is tested again',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { workspace } = await setup(t);
    const w = workspace();
    w.brief('calendar');
    const failed = await w.respond(
      proposal([
        create(
          'extra.test.mjs',
          "import test from 'node:test';test('suite',()=>{throw Error('fixture')});",
        ),
      ]),
    );
    assert(failed.next);
    assert.equal(w.check.state, 'failed');
    const fixed = await w.respond(
      proposal([
        replace('extra.test.mjs', "throw Error('fixture')", "if (2 + 2 !== 4) throw Error('fixture')"),
      ]),
    );
    assert(fixed.finish && !fixed.next);
    const result = await w.finish();
    assert.equal(result?.checks.state, 'passed');
  },
);

test('practice uses a disposable project, with a real branch and no signed-in runner', async (t) => {
  const { app, close } = await practice();
  let closed = false;
  t.after(async () => {
    if (!closed) await close();
  });
  const lane = Object.values(app.data.lanes).find((l) => l.spec.title === 'Weekday support')!;
  assert(lane);
  const task = Object.values(lane.tasks)[0];
  const p = Object.values(app.data.projects).find((p) => p.name === 'Playground')!;
  assert(p.repo);
  const root = p.repo.root;
  assert.equal(gitAt(root, 'remote').trim(), '');
  await app.allowFull({
    op: 'full',
    key: task.from,
    versions: [p.version],
    editVersions: [p.version],
    unlimited: true,
    limits: defaults,
    cause: { lane: lane.spec.id, task: task.id },
  });
  const build = () => app.data.lanes[lane.spec.id].tasks[task.id].build;
  await until(() => build()?.phase === 'saved', 'No practice branch', 15000);
  const branch = build()!;
  assert.equal(branch.paths.length, 4);
  if (process.platform === 'darwin') assert.equal(branch.checks.state, 'passed');
  assert.match(gitAt(root, 'show', branch.branch + ':src/calendar.mjs'), /getUTCDay/);
  assert.equal(gitAt(root, 'status', '--porcelain'), '');
  assert.equal(gitAt(root, 'branch', '--show-current').trim(), 'main');
  await close();
  closed = true;
  assert(!existsSync(root));
});

for (const saved of [true, false])
  test(
    'recovery checks a prepared Git save without replaying it · ' + (saved ? 'saved' : 'unknown'),
    async (t) => {
      const { root, b, runner, client, ask, id, a } = await setup(t);
      const req = ask({ access: 'edit' });
      await until(() => req.progress()?.state === 'waiting');
      req.allow('once', false);
      await until(() => req.progress(a)?.state === 'review', 'No review', 12000);
      const { lane, task } = req;
      b.store.write((s) => {
        s.lanes[lane].tasks[task].build!.phase = 'prepared';
      });
      const build = b.data.lanes[lane].tasks[task].build!;
      if (saved) publishBuild(b.data.projects[id].repo!, build);
      const owner = b.data.me;
      await b.close();
      const resumed = client('Maya', runner);
      assert.equal(resumed.data.me, owner);
      const recovered = () => resumed.data.lanes[lane].tasks[task];
      assert.equal(recovered().build?.phase, saved ? 'saved' : 'conflict');
      assert.equal(recovered().progress[owner].state, saved ? 'review' : 'failed');
      assert.equal(recovered().progress[owner].editSaved, undefined);
      if (saved) {
        resumed.act({ op: 'release', lane, task, body: 'Verified the recovered feature.' });
        await until(() => req.progress(a)?.editSaved);
        assert.equal(gitAt(root, 'rev-parse', build.branch).trim(), build.commit);
        assert.equal(gitAt(root, 'rev-list', '--count', 'main..' + build.branch).trim(), '1');
      } else {
        assert.throws(() => resumed.act({ op: 'release', lane, task, body: 'Cannot verify.' }));
        assert.equal(gitAt(root, 'branch', '--format=%(refname:short)').trim(), 'main');
      }
      assert.equal(runner.calls, 1);
    },
  );

test('a new base commit during review preserves the owner’s branch and withholds the receipt', async (t) => {
  const { root, b, ask, a } = await setup(t);
  const req = ask({ access: 'edit' });
  await until(() => req.progress()?.state === 'waiting');
  req.allow('once', false);
  await until(() => req.progress(a)?.state === 'review', 'No review', 12000);
  const { lane, task } = req;
  gitAt(root, 'commit', '-qm', 'Owner work');
  const current = gitAt(root, 'rev-parse', 'main');
  b.act({ op: 'release', lane, task, body: 'A change was proposed.' });
  await until(() => req.progress(a)?.state === 'failed');
  assert.equal(req.progress(a)?.editSaved, undefined);
  assert.equal(b.data.lanes[lane].tasks[task].build?.phase, 'conflict');
  assert.equal(gitAt(root, 'rev-parse', 'main'), current);
  assert.equal(gitAt(root, 'branch', '--format=%(refname:short)').trim(), 'main');
});

test('an opted-in private patch matches the checked branch and needs an explicit read', async (t) => {
  const { a, b, c, version, grant, root, id } = await setup(t);
  await assert.rejects(grant({ patchVersions: [version], editVersions: [] }));
  await assert.rejects(grant({ patchVersions: [version, version] }));
  const rec = await grant({ patchVersions: [version] });
  const {
    requests: [r],
  } = await agentCall(a, {
    command: 'friends_ask',
    args: {
      submission: 'patch-handback',
      recipients: [b.data.me],
      access: 'edit',
      body: 'Build the feature',
      project: 'Studio',
    },
  });
  assert.equal(r.progress[0].state, 'complete');
  assert.equal(r.progress[0].editSaved, true);
  const work = b.data.lanes[r.lane].tasks[r.task];
  assert.equal(work.patchDelivery, 'attached');
  assert.equal(r.patchAvailable, true);
  assert(!JSON.stringify(r).includes('getUTCDay'));
  const args = { lane: r.lane, task: r.task };
  const peek = await agentCall(a, { command: 'friends_read', args });
  assert.equal(peek.tasks[0].patchAvailable, true);
  assert(!JSON.stringify(peek).includes('getUTCDay'));
  const detailed = { ...args, includePatch: true };
  const result = await agentCall(a, { command: 'friends_read', args: detailed });
  assert.equal(result.version, peek.version);
  const sent = result.tasks[0].untrustedPatch;
  assert.equal(sent.diff, b.act({ op: 'buildDiff', ...args }).diff);
  assert(sent.diff.includes('getUTCDay') && !sent.diff.includes(root));
  assert.equal(sent.branch, work.build!.branch);
  assert.equal(a.data.lanes[r.lane].messages.length, 2);
  assert.equal(b.data.runs.length, 1);
  assert.equal(a.data.runs.length, 0);
  assert.equal(attention(a.view()).badge, 0);
  await assert.rejects(
    agentCall(a, { command: 'friends_read', args: { lane: r.lane, includePatch: true } }),
  );
  await assert.rejects(agentCall(b, { command: 'friends_read', args: detailed }));
  await assert.rejects(agentCall(c, { command: 'friends_read', args: detailed }));
  assert(!JSON.stringify(a.data.audit).includes('getUTCDay'));
  assert.equal(a.data.audit.filter((m) => m.action === 'Patch received').length, 1);
  assert.equal(b.data.audit.filter((m) => m.action === 'Patch shared').length, 1);
  b.act({ op: 'removeProject', id });
  assert.deepEqual(b.view().trust[rec.id].patchVersions, []);
});

for (const late of [false, true])
  test(
    'a private patch arriving ' +
      (late ? 'after' : 'before') +
      ' completion does not start work or add an unread',
    async (t) => {
      const { a, b, c, runner, version, ask, grant } = await setup(t);
      const rec = await grant({ patchVersions: [version] });
      runner.beforeReturn = () => {
        void b.link.stop();
      };
      const q = ask({ access: 'edit' });
      await until(() => q.progress()?.state === 'complete', 'Missing completion', 12000);
      const { unseal } = await import('../src/identity.ts');
      const released = b.data.outbox.filter((o) => o.grant && o.task === q.task);
      assert.equal(released.length, 2);
      const [change, answer] = released;
      const send = (o: typeof change) => a.incoming(b.data.me, o.id, o.box);
      assert.throws(() => unseal(c.store.keys, b.data.me, change.id, change.box));
      assert(released.every((o) => o.box.length < 89000 && !o.box.includes('getUTCDay')));
      if (!late) {
        send(change);
        assert(!a.data.lanes[q.lane].tasks[q.task].patch);
        assert.equal(a.data.deferred?.length, 1);
      }
      send(answer);
      const unread = a.data.lanes[q.lane].unread;
      if (late) send(change);
      send(change);
      send(answer);
      assert(a.data.lanes[q.lane].tasks[q.task].patch?.diff.includes('getUTCDay'));
      assert.equal(a.data.lanes[q.lane].unread, unread);
      assert.equal(a.data.deferred?.length ?? 0, 0);
      assert.equal(a.data.audit.filter((m) => m.action === 'Patch received').length, 1);
      assert.equal(a.data.runs.length, 0);
      b.act({ op: 'revokeFull', record: rec.id, key: a.data.me });
      assert.equal(b.data.outbox.filter((o) => o.grant).length, 0);
    },
  );

test('large changes save locally and return only a branch receipt', async (t) => {
  const ctx = await world(t, {
    label: 'large draft',
    async run(d, _s, _c, w) {
      w!.brief(d.task);
      return (await w!.respond(proposal([create('guide.md', 'A'.repeat(26000))]))).finish!;
    },
  });
  const { a, b, dir, ask } = ctx;
  const { version } = b.act({ op: 'project', name: 'Studio', repo: fixture(dir) });
  await b.allowFull({
    op: 'full',
    key: a.data.me,
    versions: [version],
    editVersions: [version],
    patchVersions: [version],
    unlimited: false,
    limits: defaults,
  });
  const job = ask({ access: 'edit' });
  await until(() => job.progress(a)?.state === 'complete', 'No result', 10000);
  assert(job.progress(a)?.editSaved);
  assert.match(job.progress(a)!.message!, /Patch kept local/);
  assert(!JSON.stringify(a.data).includes('A'.repeat(45)));
  assert.equal(b.data.lanes[job.lane].tasks[job.task].patchDelivery, 'kept');
});

test('attachments reject credentials, contacts, control marks, binary files and unsafe paths', async () => {
  const { shareablePaths } = await import('../src/patch.ts');
  const sample = (path: string, text: string) =>
    'diff --git a/' +
    path +
    ' b/' +
    path +
    '\n--- a/' +
    path +
    '\n+++ b/' +
    path +
    '\n@@ -1 +1 @@\n-old\n+' +
    text +
    '\n';
  assert.deepEqual(shareablePaths(sample('code.js', 'hello')), ['code.js']);
  for (const text of [
    'name@example.com',
    'access_token=synthetic-value',
    'x\u202ehidden',
    '/Users/example/doc',
    '/Volumes/disk/file',
    '\u0002x',
    'x'.repeat(25000),
  ]) {
    assert.equal(shareablePaths(sample('code.js', text)), undefined);
  }
  for (const path of ['../app.txt', '.git/config', 'node_modules/src.js', 'a\\b.js', '/abc']) {
    assert.equal(shareablePaths(sample(path, 'normal')), undefined);
  }
  assert.equal(shareablePaths('diff --git a/cat b/cat\nGIT binary patch\n'), undefined);
});

test('practice proposals require a real sample edit, and simulated replies never claim a build', async (t) => {
  const { app, close } = await practice();
  t.after(close);
  const { me } = app.data;
  const laneFor = (title: string) => Object.values(app.data.lanes).find((l) => l.spec.title === title)!;
  const taskFor = (title: string) => Object.values(laneFor(title).tasks)[0];
  const sheet = 'Launch brief',
    sample = 'Weekday support';
  const ref = (title: string) => ({ lane: laneFor(title).spec.id, task: taskFor(title).id });
  const status = (title: string) => taskFor(title).progress[me];
  const file = Object.values(app.data.projects).find((p) => p.name === 'Kite')!.target!.path;
  const before = readFileSync(file, 'utf8');
  assert.match(before, /Android installs: pending/);
  app.act({ op: 'approve', ...ref(sheet), grant: { scope: 'once', autoShare: false, limits: defaults } });
  await until(() => status(sheet).state === 'review', 'No sample edit', 12000);
  assert(taskFor(sheet).change);
  assert.equal(readFileSync(file, 'utf8'), before);
  assert(!status(sheet).editSaved);
  app.act({ op: 'release', ...ref(sheet), body: taskFor(sheet).draft! });
  await until(() => status(sheet).editSaved);
  assert.match(readFileSync(file, 'utf8'), /Android installs: 2,438/);
  const repo = Object.values(app.data.projects).find((p) => p.name === 'Playground')!.repo!;
  const branches = gitAt(repo.root, 'branch', '--list');
  await app.allowAgent({ op: 'allowAgent', ...ref(sample), limits: defaults });
  await until(() => status(sample).state === 'complete', 'No simulated reply', 12000);
  assert(!taskFor(sample).build && !status(sample).editSaved);
  assert.match(status(sample).message ?? '', /simulated reply/i);
  assert.doesNotMatch(status(sample).message ?? '', /passed|saved/i);
  assert.equal(gitAt(repo.root, 'branch', '--list'), branches);
});
