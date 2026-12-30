import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexPath, macCodex } from '../src/codex-path.ts';

test('Mac selection checks bundled OpenAI executables before an older shell installation', () => {
  const seen: string[] = [];
  const candidate = macCodex(
    ['/Applications', '/user/Applications'],
    (p) => p.endsWith('/MacOS/codex'),
    (p) => {
      seen.push(p);
      return true;
    },
  );
  assert.equal(
    candidate,
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
  );
  assert.deepEqual(seen, [candidate]);
  assert.equal(
    macCodex(
      ['/Applications', '/user/Applications'],
      (p) => p.startsWith('/user/') && p.endsWith('/Resources/codex'),
      () => true,
    ),
    '/user/Applications/Codex.app/Contents/Resources/codex',
  );
  assert.equal(
    macCodex(
      ['/Applications'],
      () => false,
      () => assert.fail('no executable'),
    ),
    undefined,
  );
  assert.equal(codexPath('linux', ''), 'codex');
  assert.equal(codexPath('darwin', '/explicit/test-fixture'), '/explicit/test-fixture');
});

test('A failed bundled CLI assessment stops selection before any alternate executable runs', () => {
  const checked: string[] = [];
  assert.throws(
    () =>
      macCodex(
        ['/Applications', '/user/Applications'],
        () => true,
        (p) => {
          checked.push(p);
          return false;
        },
      ),
    /Keep macOS protections on/,
  );
  assert.equal(checked.length, 1);
});

test(
  'Finder and shell both resolve the installed signed CLI without executing a PATH shim',
  {
    skip:
      process.platform !== 'darwin' ||
      !existsSync(
        '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
      ),
  },
  (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'friends-lookup-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    writeFileSync(join(folder, 'codex'), '#!/bin/sh\nexit 99\n', { mode: 0o700 });
    const expected =
      '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
    assert.equal(codexPath('darwin', '', folder, folder + ':/usr/local/bin'), expected);
    assert.equal(codexPath('darwin', '', folder, '/usr/bin:/bin'), expected);
  },
);
