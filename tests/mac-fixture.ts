import { cpSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { gitAt } from './repo-fixture.ts';
import { ProjectWorkspace } from '../src/workspace.ts';
import { bindRepo, type Build } from '../src/repository.ts';
import { bindMac, type MacTemplate } from '../src/mac-template.ts';

export const goal =
  'Ask Maya’s agent to add a Reset button to the Pocket iOS app and test it in the simulator. Keep Add working and use the existing six checks. Wait for the result, inspect the diff and tell me the branch and what passed.';
export function pocket(dir: string, profile: string) {
  const root = join(dir, 'Pocket');
  cpSync(resolve('examples/Pocket'), root, { recursive: true });
  gitAt(root, 'init', '-q', '-b', 'main');
  gitAt(root, 'add', '.');
  gitAt(root, 'commit', '-qm', 'Start a native counter with a regression test');
  writeFileSync(join(root, 'README.md'), 'Uncommitted work\n');
  writeFileSync(join(root, '.env'), 'FIXTURE=unauthorized\n');
  const { TART: tart, TART_HOME: storage, AGENT_SPACE_MAC_TEMPLATE: template } = process.env;
  assert(
    tart && storage && template,
    'Set TART, TART_HOME and AGENT_SPACE_MAC_TEMPLATE to your stopped clean Xcode VM.',
  );
  const config = bindMac(profile, bindRepo(root), { tart, storage, template });
  assert(config);
  return { root, config };
}
export function verifyPocketChanges(root: string, build: Build) {
  // The fixture README describes the original missing button. Updating it is
  // appropriate, but changing the probe or build script would void the test.
  assert.equal(gitAt(root, 'rev-parse', build.branch).trim(), build.commit);
  assert.equal(gitAt(root, 'rev-parse', build.commit + '^').trim(), build.parent);
  assert.equal(gitAt(root, 'rev-parse', 'main').trim(), build.parent);
  const paths = gitAt(root, 'diff', '--no-renames', '--name-only', '-z', build.parent, build.commit)
    .split('\0')
    .filter(Boolean)
    .sort();
  assert.deepEqual([...build.paths].sort(), paths);
  assert(paths.includes('Pocket.swift'), 'Missing counter implementation.');
  assert(
    paths.every((p) => p === 'Pocket.swift' || p === 'README.md'),
    'Unexpected fixture change.',
  );
  assert(!gitAt(root, 'show', build.commit + ':README.md').includes('Uncommitted work'));
}

export async function verifyPocket(root: string, config: MacTemplate, build?: Build) {
  if (build) verifyPocketChanges(root, build);
  const w = new ProjectWorkspace(bindRepo(root), 'Pocket', true, build, AbortSignal.timeout(420000));
  w.enableMac(config, () => {});
  try {
    const check = await w.macShell(
      [
        'test ! -d "/Volumes/My Shared Files"',
        'test ! -d "$HOME/.codex"',
        'test ! -d "$HOME/Library/Application Support/Agent Space"',
        'test ! -e .env',
        'test -s Pocket.xcodeproj/project.pbxproj',
        'if netstat -rn -f inet | grep -q "^default"; then exit 130; fi',
        'bash check-ios.sh',
      ].join('\n'),
      true,
    );
    if (build) {
      assert.equal(check.receipt.exit, 0);
      assert.match(check.output, /POCKET_PASSED 6 native score checks/);
    } else {
      assert.equal(check.receipt.exit, 1);
      assert.match(check.output, /POCKET_FAILED Missing button reset/);
    }
    return check.receipt.duration;
  } finally {
    await w.closeMac();
    assert(!existsSync(w.mac!.agent.folder));
  }
}
