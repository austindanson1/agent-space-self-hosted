import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { findProjects } from '../src/project-hints.ts';
import { routeReply, withoutStatusFooter } from '../src/reply-route.ts';
import { speaker } from '../ui/reply-text.ts';

const people = { ownerName: 'Maya Lee', sender: 'Eli' };
test('a named repository under a hidden ancestor stays out of automatic suggestions', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'spaces-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const trust = { trust_level: 'trusted' };
  const input = { project: '', task: 'Run the checks.', clarification: 'The repo is example/aurora-kit.' };
  const roots = ['visible', '.private'].map((folder) => {
    const code = join(dir, folder, 'code');
    const repo = join(code, 'aurora-kit');
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, 'README.md'), 'Download indicator');
    return { code, repo };
  });
  const [visible, hidden] = roots;
  for (const mode of ['ranked', 'exact'] as const) {
    assert.deepEqual(await findProjects({ [visible.code]: trust }, input, mode), [visible.repo]);
    assert.deepEqual(await findProjects({ [hidden.code]: trust }, input, mode), []);
    assert.deepEqual(await findProjects({ [hidden.repo]: trust }, input, mode), []);
  }
});

test('a demo request locates the project by a partial name, ignoring the owner’s name and stale titles', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'spaces-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const code = join(dir, 'code');
  const trust = { trust_level: 'trusted' };
  const config: Record<string, { trust_level: string }> = { [code]: trust };
  const project = (...parts: string[]) => {
    const path = join(dir, ...parts);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'README.md'), 'An example.');
    return path;
  };
  const found = project('code', 'lumenpad');
  project('code', 'Maya-portfolio');
  project('code', 'Maya-old');
  project('code', 'Climber');
  project('code', 'misc', 'lumen-extra');
  project('other', 'lumen');
  project('code', '.lumen');
  project('code', 'lumen-denied');
  config[join(code, 'lumen-denied')] = { trust_level: 'untrusted' };
  symlinkSync(join(dir, 'other', 'lumen'), join(code, 'lumen-symlink'), 'dir');
  const input = {
    ...people,
    project: '',
    task: "I should have Xcode and the iPhone simulator shortly. Could I have a demo of Maya's Lumen review app?",
  };
  assert.deepEqual(await findProjects(config, input), [found]);
  assert.deepEqual(await findProjects({}, input), []);
  assert.deepEqual(await findProjects(config, { ...input, task: 'What should we do next?' }), []);
  assert.deepEqual(
    await findProjects(config, { ...input, task: 'Use /other/lumen-denied and read the demo.' }),
    [],
  );
  const match = project('code', 'LumenStudio');
  const multi = await findProjects(config, input);
  assert.deepEqual(new Set(multi), new Set([found, match]));
  assert.deepEqual(await findProjects(config, { ...input, ownerHint: 'LumenStudio' }), [match]);
  assert.deepEqual(await findProjects(config, { ...input, project: 'LumenPad' }), [found]);
  const corrected = { ...input, task: 'Try the Climber app.', clarification: 'It is example/LumenStudio.' };
  assert.deepEqual(await findProjects(config, corrected), [match]);
  assert.deepEqual(await findProjects(config, { ...corrected, ownerHint: 'LumenPad' }), [found]);
  const specific = project('code', 'climber-pro');
  for (const repo of ['climber/climber-pro', 'https://github.com/climber/climber-pro.git']) {
    assert.deepEqual(await findProjects(config, { ...input, task: 'Build ' + repo }), [specific]);
    assert.deepEqual(await findProjects(config, { ...corrected, clarification: repo }), [specific]);
  }
  assert.deepEqual(await findProjects(config, { ...corrected, clarification: 'example/lumen-denied' }), []);
  for (const clarification of [
    '/other/LumenStudio',
    '~/LumenStudio',
    '../LumenStudio',
    '"/private/LumenPad"',
    'lumen-symlink',
  ]) {
    const candidates = await findProjects(config, { ...input, task: 'Which one?', clarification });
    assert.deepEqual(candidates, []);
  }
});
test('a reply asking the local owner a question remains private, even with a wrong destination', () => {
  const message = 'I found a playable demo. Maya, do you mean the Mac app?';
  const raw =
    message + '\n\nCodex Status: NEEDS INPUT\nCodex Did: Checked the platform.\nCodex Needs: A decision.';
  for (const next of ['requester', 'complete'] as const) {
    assert.deepEqual(routeReply({ message: raw, next }, people), { message, next: 'owner_action' });
    assert.deepEqual(routeReply({ message: 'Hi Maya Lee, which target?', next }, people), {
      message: 'Hi Maya Lee, which target?',
      next: 'owner_action',
    });
  }
  assert.equal(
    routeReply({ message: 'Eli, which platform?', next: 'requester' }, people).next,
    'requester',
  );
  assert.equal(
    routeReply(
      { message: 'Maya, which target?', next: 'requester' },
      { ownerName: 'Maya Lee', sender: 'Maya Kim' },
    ).next,
    'requester',
  );
  assert.equal(routeReply({ message: 'I tested Maya’s app.', next: 'complete' }, people).next, 'complete');
  assert.equal(routeReply({ message: 'Private update', next: 'owner_reply' }, people).next, 'owner_reply');
  assert.equal(withoutStatusFooter('Status:\nCodex Status: Metadata'), 'Status:\nCodex Status: Metadata');
  assert.equal(speaker('You', true, { agent: true }), 'Your agent');
  assert.equal(speaker('You', true, {}), 'You');
  assert.equal(speaker('Eli', false, { agent: true }), 'Eli’s agent');
  assert.equal(speaker('You', true, { status: 'failed' }), 'Agent Space');
});
