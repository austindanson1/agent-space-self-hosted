import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

function trial(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'local preview '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['bin', 'home', 'tmp', 'scripts']) mkdirSync(join(root, dir));
  for (const file of ['scripts/build.mjs', 'package-lock.json']) writeFileSync(join(root, file), '');
  const tool = (name: string, body: string) =>
    writeFileSync(join(root, 'bin', name), '#!/bin/sh\n' + body + '\n', { mode: 0o700 });
  const run = (name: string) =>
    spawnSync('/bin/sh', [resolve('scripts', name)], {
      cwd: root,
      encoding: 'utf8',
      timeout: 15000,
      env: {
        HOME: join(root, 'home'),
        TMPDIR: join(root, 'tmp'),
        PATH: join(root, 'bin') + ':/usr/bin:/bin:/usr/sbin:/sbin',
      },
    });
  return { root, tool, run };
}

test('a runtime download must pass verification before extraction', (t) => {
  const { root, tool, run } = trial(t);
  tool('uname', 'if [ "$1" = "-s" ]; then echo Darwin; else echo arm64; fi');
  tool('curl', 'while [ "$1" != "-o" ]; do shift || exit 2; done; echo truncated > "$2"');
  tool('tar', 'touch extracted; exit 3');
  const result = run('local-node.sh');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /failed verification/);
  assert.deepEqual(readdirSync(join(root, '.local')), []);
  assert(!readdirSync(root).includes('extracted'));
});

test('local Node setup leaves an existing link and its destination alone', (t) => {
  const { root, tool, run } = trial(t);
  symlinkSync(join(root, 'home'), join(root, '.local'), 'dir');
  tool('curl', 'exit 3');
  const result = run('local-node.sh');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /already exists/);
  assert.deepEqual(readdirSync(join(root, 'home')), []);
});

test('a failed preview install cleans up and never installs into the checkout', (t) => {
  const { root, tool, run } = trial(t);
  tool('node', 'exit 0');
  tool(
    'npm',
    `test "$1 $2" = 'ci --ignore-scripts' || exit 2
test "$PWD" = "$(dirname "$HOME")/src" || exit 4
touch "$HOME/sample"
exit 6`,
  );
  const result = run('try.sh');
  assert.equal(result.status, 6, result.stderr);
  assert.deepEqual(readdirSync(join(root, 'home')), []);
  assert.deepEqual(readdirSync(join(root, 'tmp')), []);
});

test('practice can create its own samples in a hidden temp folder without admitting private files', async (t) => {
  const { practice } = await import('../src/practice.ts');
  const { bindFile, readFile } = await import('../src/files.ts');
  const root = mkdtempSync(join(tmpdir(), '.private-preview-'));
  const before = process.env.TMPDIR;
  t.after(() => rmSync(root, { recursive: true, force: true }));
  try {
    process.env.TMPDIR = root;
    const { app, close } = await practice();
    try {
      const projects = Object.values(app.data.projects);
      const kite = projects.find((p) => p.name === 'Kite')!;
      assert.match(readFile(kite.target!), /Android installs: pending/);
      assert.match(readFile(kite.source!), /weekly Play export/);
      assert(projects.some((p) => p.name === 'Playground' && p.repo));
      assert.throws(() => bindFile(kite.source!.path), /hidden or sensitive/);
      const other = join(root, 'notes.md');
      writeFileSync(other, 'Existing notes');
      assert.throws(
        () => app.act({ op: 'project', name: 'Private', target: other }),
        /hidden or sensitive/,
      );
    } finally {
      await close();
    }
    assert.deepEqual(readdirSync(root), ['notes.md']);
  } finally {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
  }
});
