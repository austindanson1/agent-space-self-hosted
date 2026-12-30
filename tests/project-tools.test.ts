import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { ProjectWorkspace } from '../src/workspace.ts';
import { canUseTerminal, commandCheck, runTerminal } from '../src/terminal.ts';
import { canUseIPhone, readScreenResult, selectRuntime, steps } from '../src/iphone.ts';
import { guestPng, guestDevice } from '../src/project-mac.ts';
import { ProjectTools } from '../src/project-tools.ts';
import { bindRepo } from '../src/repository.ts';
import { fixture, gitAt } from './repo-fixture.ts';
import { pair, until, world } from './helpers.ts';
import { macTemplate, pin } from '../src/mac-template.ts';
import { agentCall } from '../src/agent-api.ts';
import { defaults } from '../src/protocol.ts';

const click = { op: 'tap', selector: 'button', value: '' };
const hello = { op: 'text', selector: 'p', value: 'Hello' };
test('the simulator requires observable outcomes and one well-formed receipt bound to its own run', () => {
  assert(steps.safeParse([click, hello]).success);
  for (const bad of [
    [click],
    [{ ...hello, value: '' }],
    [{ ...click, op: 'script' }, hello],
    [{ ...hello, onclick: 'fn()' }],
    [{ ...click, value: 'extra' }, hello],
    Array(33).fill(hello),
    [{ ...hello, value: 'person@example.com' }],
  ])
    assert(!steps.safeParse(bad).success);
  const read = (out: string) => readScreenResult(out, 'abc', 2, 'iPhone');
  const ok = 'AGENT_SPACE_SCREEN_abc 2 passed';
  assert.equal(read('status\n' + ok + '\nother info').completed, 2);
  assert.equal(read('AGENT_SPACE_SCREEN_abc 1 hidden').reason, 'iPhone step 2 failed (hidden)');
  for (const bad of [
    'AGENT_SPACE_SCREEN_xyz 2 passed',
    'AGENT_SPACE_SCREEN_abc 1 passed',
    'AGENT_SPACE_SCREEN_abc 3 hidden',
    'AGENT_SPACE_SCREEN_abc 2 unknown',
    'AGENT_SPACE_SCREEN_abc 0 diagnostic',
    ok + '\n' + ok,
    'prefix ' + ok,
  ])
    assert.throws(() => read(bad));
  const base = { command: 'build', duration: 42 };
  const failed = { ...base, exit: 1, screen: read('AGENT_SPACE_SCREEN_abc 1 missing') };
  assert.equal(commandCheck([failed, { ...base, exit: 0 }]).state, 'failed');
  assert.equal(commandCheck([failed, { ...base, exit: 0, screen: read(ok) }]).state, 'passed');
});
test('only valid iOS runtime and phone pairs can become simctl arguments', () => {
  const r = {
    version: '26.2',
    identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-2',
    platform: 'iOS',
    isAvailable: true,
    supportedDeviceTypes: [{ identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17' }],
  };
  assert.equal(selectRuntime({ runtimes: [r] })?.label, 'iPhone 17 / iOS 26.2');
  for (const bad of [
    { isAvailable: false },
    { identifier: '--foo' },
    { version: '16.1' },
    { platform: 'tvOS' },
    { supportedDeviceTypes: [{ identifier: 'another device' }] },
  ])
    assert(!selectRuntime({ runtimes: [{ ...r, ...bad }] }));
});
test('only the receiving owner can select an execution environment, with no implicit migration', async (t) => {
  const selected: boolean[] = [];
  const { a, b, c, dir, ask } = await world(t, {
    label: 'Receiver',
    async run(_, __, ___, w) {
      selected.push(!!w?.simulator);
      return { edit: null, message: 'Done.' };
    },
  });
  const root = fixture(dir);
  const { id, version } = b.act({ op: 'project', name: 'Studio', repo: root });
  const grant = {
    op: 'full',
    key: a.data.me,
    versions: [version],
    editVersions: [version],
    unlimited: true,
    limits: defaults,
  };
  await assert.rejects(b.allowFull({ ...grant, macVersions: [version] }));
  await assert.rejects(b.allowFull({ ...grant, simulatorVersions: [version] }));
  assert(!macTemplate(b.store.dir, bindRepo(root)));
  assert(!b.view().linkedMacs.length);
  assert.throws(() =>
    pin({ template: '../other', tart: 'a', storage: 'b', generation: 'not-a-generation', stamp: 'test' }),
  );
  for (const key of [
    'checks',
    'template',
    'storage',
    'simulatorVersions',
    'macVersions',
    'project_mac',
    'tart',
    'command',
  ]) {
    await assert.rejects(
      agentCall(a, {
        command: 'friends_ask',
        args: { body: 'Check', recipients: [b.data.me], submission: 'local-only', [key]: 'x' },
      }),
    );
  }
  if (!canUseTerminal()) return;
  const terminal = { ...grant, terminalVersions: [version] };
  const prev = await b.allowFull(terminal);
  const first = ask({ access: 'edit' });
  await until(() => first.progress()?.state === 'complete');
  assert.deepEqual(selected, [false]);
  assert(!Object.values(b.view().trust)[0].simulatorVersions?.length);
  if (!canUseIPhone()) return;
  const next = { ...terminal, expected: prev.id, simulatorVersions: [version] };
  await assert.rejects(b.allowFull({ ...next, simulatorVersions: [version, version] }));
  await assert.rejects(b.allowFull({ ...next, macVersions: [version] }));
  await b.allowFull(next);
  for (const access of ['edit', 'read', 'chat']) {
    const r = ask({ access });
    await until(() => r.progress()?.state === 'complete');
  }
  assert.deepEqual(selected, [false, true, false, false]);
  await pair(a, c);
  const group = ask({ access: 'edit' }, true);
  await until(() => group.progress(b)?.state === 'waiting');
  assert.deepEqual(selected, [false, true, false, false]);
  b.act({ op: 'removeProject', id });
  assert(!Object.values(b.view().trust)[0].simulatorVersions?.length);
});
test(
  'tool callbacks are single-use, ordered and bound to the authorized turn, thread and exact function',
  { skip: !canUseIPhone() },
  async (t) => {
    const { dir } = await world(t);
    const signal = new AbortController();
    const w = new ProjectWorkspace(bindRepo(fixture(dir)), 'app', true, undefined, signal.signal);
    assert.throws(() => w.enableSimulator());
    w.enableTerminal('', () => {});
    assert.throws(() => new ProjectTools(w, signal.signal));
    await assert.rejects(w.shell('true', steps.parse([hello])));
    w.enableSimulator();
    const runtime = new ProjectTools(w, signal.signal);
    const names = runtime.definitions().map((d) => d.name);
    assert.deepEqual(names.sort(), [
      'project_edit',
      'project_iphone',
      'project_list',
      'project_read',
      'project_search',
      'project_shell',
    ]);
    const input = {
      threadId: 't',
      turnId: 'x',
      namespace: null,
      tool: 'project_read',
      callId: 'i',
      arguments: { path: 'README.md', line: 1 },
    };
    const run = (extra: object = {}) => runtime.accept('t', 'x', 'item/tool/call', { ...input, ...extra });
    for (const bad of [
      { namespace: 'other' },
      { tool: 'project_mac' },
      { tool: '__proto__' },
      { threadId: 'old' },
      { turnId: 'stale' },
      { tool: 'shell' },
      { callId: '' },
    ]) {
      assert.throws(() => run(bad));
    }
    assert.throws(() => runtime.accept('t', 'x', 'item/commandExecution/requestApproval', input));
    const read = run();
    const edit = run({
      callId: 'j',
      tool: 'project_edit',
      arguments: {
        changes: [{ action: 'replace', path: 'README.md', find: 'Calendar tools', content: 'Edited' }],
      },
    });
    assert.throws(() => run());
    assert((await read).success && (await edit).success);
    assert.match(w.delta.get('README.md')!, /Edited/);
    const bad = await run({
      callId: 'k',
      tool: 'project_iphone',
      arguments: { command: 'echo bad', checks: [click] },
    });
    assert.equal(bad.success, false);
    assert.equal(w.jobs.length, 0);
    signal.abort();
    assert.throws(() => run({ callId: 'l' }));
  },
);
test(
  'iPhone artifacts travel only through the isolated job stdout with no host path reads',
  { skip: !canUseTerminal() },
  async (t) => {
    const { dir } = await world(t);
    const path = join(dir, 'outside');
    writeFileSync(path, 'unrelated host data');
    const signal = AbortSignal.timeout(15000);
    const pages: Buffer[] = [];
    const run = (cmd: string) =>
      runTerminal(
        cmd,
        {},
        async (write) => write('input.html', '<h1>ok</h1>', false),
        signal,
        4000,
        (p) => pages.push(p),
      );
    const ok = await run('echo building && cp input.html friends-screen.html');
    assert.equal(ok.receipt.exit, 0);
    assert.match(ok.output, /building/);
    assert(!ok.output.includes('<h1>'));
    assert.equal(pages[0].toString(), '<h1>ok</h1>');
    const bad = await run('ln -s "' + path + '" friends-screen.html');
    assert.notEqual(bad.receipt.exit, 0);
    assert.equal(readFileSync(path, 'utf8'), 'unrelated host data');
    assert.equal(pages.length, 1);
  },
);

test('only explicit, eligible captures survive a private Mac and every edit invalidates its checks', async (t) => {
  const { dir } = await world(t);
  const repo = bindRepo(fixture(dir));
  const controller = new AbortController();
  const signal = controller.signal;
  const config = {
    template: 'demo',
    tart: join(dir, 'none'),
    storage: dir,
    generation: 'stub',
    stamp: 'stub',
  };
  const readOnly = new ProjectWorkspace(repo, 'app', false, undefined, signal);
  assert.throws(() => readOnly.enableMac(config, () => {}));
  const w = new ProjectWorkspace(repo, 'app', true, undefined, signal);
  w.enableMac(config, () => {});
  assert.throws(() => w.enableTerminal('', () => {}));
  const project = new ProjectTools(w, signal);
  assert.deepEqual(
    project
      .definitions()
      .map((x) => x.name)
      .sort(),
    ['project_keep', 'project_mac', 'project_screen'],
  );
  let serial = 0;
  const send = (tool: string, args: unknown) =>
    project.accept('a', 'b', 'item/tool/call', {
      threadId: 'a',
      turnId: 'b',
      namespace: null,
      tool,
      callId: String(++serial),
      arguments: args,
    });
  assert.throws(() => send('project_shell', { command: 'ls' }));
  assert.throws(() => send('project_edit', {}));
  const files = new Map<string, string>([
    ['New.swift', 'initial'],
    ['out.swift', 'name@example.com'],
    ['src/index.mjs', 'new module'],
  ]);
  const reads: string[] = [];
  w.mac!.agent.read = async (p) => {
    reads.push(p);
    return files.get(p) ?? null;
  };
  let closed = false;
  w.mac!.agent.close = async () => {
    closed = true;
  };
  w.mac!.agent.shell = async (command, check) => ({
    receipt: { command, exit: command === 'bad' ? 1 : 0, mac: check ? 'check' : 'shell', duration: 5 },
    output: '',
  });
  let screens = 0;
  w.mac!.agent.screen = async (device) => {
    assert.equal(device, 'booted');
    screens++;
    return 'data:image/png;base64,AA==';
  };
  for (const device of [
    'host',
    '../image',
    '--help',
    'booted; ls',
    'file:///abc',
    '/Users/example',
    'booted\n',
  ])
    assert(!(await send('project_screen', { device })).success);
  assert(!(await send('project_screen', { device: 'booted', path: 'host.png' })).success);
  assert.equal(screens, 0);
  const pic = await send('project_screen', { device: 'booted' });
  assert.deepEqual(pic.contentItems, [{ type: 'inputImage', imageUrl: 'data:image/png;base64,AA==' }]);
  assert.equal(w.jobs.length, 0);
  const keep = (...paths: string[]) => send('project_keep', { paths });
  const run = (command: string, check = true) => send('project_mac', { command, check });
  assert(!(await run('bad\0string')).success);
  assert(!(await send('project_mac', { command: 'ls', check: false, host: true })).success);
  for (const file of [
    '../bad.swift',
    '.env',
    '.github/workflows/test.yml',
    'package.json',
    'a/../b.swift',
    'AGENTS.md',
    'x.sh',
    'new.xcodeproj/project.pbxproj',
  ])
    assert(!(await keep(file)).success);
  assert.equal(reads.length, 0);
  assert(!(await keep('New.swift', 'out.swift')).success);
  assert.equal(w.delta.size, 0);
  assert(!(await keep('New.swift', 'new.swift')).success);
  assert((await keep('New.swift', 'src/index.mjs', 'src/calendar.mjs')).success);
  assert.equal(w.delta.get('src/calendar.mjs'), null);
  assert.equal(w.delta.get('New.swift'), 'initial');
  assert(!(await run('bad')).success);
  await run('inspect', false);
  assert.equal(w.check.state, 'failed');
  files.set('New.swift', 'updated');
  assert((await keep('New.swift')).success);
  assert.equal(w.jobs.length, 0);
  assert.equal(w.check.state, 'untested');
  assert((await run('good')).success);
  assert.equal(w.check.state, 'passed');
  assert((await keep('New.swift')).success);
  assert.equal(w.check.state, 'passed');
  files.set('New.swift', 'changed since test');
  await assert.rejects(w.closeMac(true), /changed after capture/);
  assert(closed);
  controller.abort();
  assert.throws(() => run('good'));
});

test('the screen operation accepts only inline, size-bounded PNGs from a guest simulator', () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2foAAAAASUVORK5CYII=',
    'base64',
  );
  assert.equal(guestPng(png), 'data:image/png;base64,' + png.toString('base64'));
  assert(guestDevice.test('FF123456-A234-11D5-8ABC-000000123456'));
  for (const input of [
    Buffer.from('https://guest.invalid/'),
    png.subarray(0, -1),
    Buffer.concat([png, Buffer.from('text')]),
    Buffer.alloc(1900001),
  ])
    assert(!guestPng(input));
  const huge = Buffer.from(png);
  huge.writeUInt32BE(12345, 16);
  assert(!guestPng(huge));
  assert.equal(
    commandCheck([{ command: 'guest screen', exit: 0, mac: 'screen', duration: 50 }]).state,
    'untested',
  );
});

test('Swift parameter access and app icon filenames are distinct from sensitive literals and contacts', async (t) => {
  const { dir } = await world(t);
  const root = fixture(dir);
  const icon = 'App/Assets.xcassets/AppIcon.appiconset';
  mkdirSync(join(root, icon), { recursive: true });
  const guard =
    'guard let accessToken = call.getString("accessToken"), !accessToken.isEmpty else {\n return\n}';
  writeFileSync(join(root, 'A.swift'), guard);
  writeFileSync(join(root, 'B.swift'), guard + '\noptions.apiKey = "sample-placeholder"\n');
  writeFileSync(join(root, 'C.swift'), 'guard let accessToken = "sensitive-placeholder" else { return }');
  writeFileSync(join(root, icon, 'Contents.json'), '{"images":[{"filename":"AppIcon-512@2x.png"}]}');
  writeFileSync(join(root, 'other.json'), '{"filename":"AppIcon-512@2x.png"}');
  const paths = ['A.swift', 'B.swift', 'C.swift', 'other.json', 'App'];
  gitAt(root, 'add', '--', ...paths);
  gitAt(root, 'commit', '--only', '-qm', 'Test native inputs', '--', ...paths);
  const w = new ProjectWorkspace(bindRepo(root), 'app', true, undefined, new AbortController().signal);
  const read = async (path: string) => (await w.call('project_read', { path, line: 1 })).success;
  assert(await read('A.swift'));
  assert(await read(icon + '/Contents.json'));
  for (const bad of ['B.swift', 'C.swift', 'other.json']) assert(!(await read(bad)));
});
