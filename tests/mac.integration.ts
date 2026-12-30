// Opt-in, local-only. No model, external relay, owner profile or real friend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bindMac, macTemplate } from '../src/mac-template.ts';
import { bindRepo } from '../src/repository.ts';
import { defaults } from '../src/protocol.ts';
import { pocket } from './mac-fixture.ts';
import { world, until } from './helpers.ts';
import { gitAt } from './repo-fixture.ts';

test(
  'a changed template pauses incoming work and revocation tears down an active guest',
  {
    skip: process.env.AGENT_SPACE_TEST_MAC !== '1',
    timeout: 360000,
  },
  async (t) => {
    const visual = process.env.AGENT_SPACE_TEST_SCREEN === '1';
    let started = false,
      cancelled = false,
      calls = 0,
      folder = '';
    const { dir, a, b, ask } = await world(t, {
      label: 'Local test receiver',
      async run(_, signal, __, workspace) {
        calls++;
        assert(workspace?.mac);
        folder = workspace.mac.agent.folder;
        const result = await workspace.macShell(
          [
            'test "$AGENT_SPACE_PROJECT_MAC" = 1',
            'test -s Pocket.xcodeproj/project.pbxproj',
            'test ! -e .env',
            'test "$(git rev-list --count HEAD)" = 1',
            'test -z "$(git remote)"',
            'test -z "$(git status --porcelain)"',
            'test "$(git log -1 --format=%s)" = "Local project snapshot"',
            'test ! -d "/Volumes/My Shared Files"',
            'test ! -e "$HOME/.codex"',
            'test ! -e "$HOME/Library/Application Support/Agent Space"',
            'if netstat -rn -f inet | grep -q "^default"; then exit 1; fi',
            'if grep -q "Uncommitted work" README.md; then exit 1; fi',
            'echo "Staged only" > temporary.swift',
            'echo "Guest ready"',
          ].join('\n'),
          false,
        );
        assert.equal(result.receipt.exit, 0);
        assert.match(result.output, /Guest ready/);
        if (visual) {
          const boot = await workspace.macShell(
            [
              'device=$(xcrun simctl clone "$(cat "$HOME/.friends-clean-iphone")" "Disposable QA")',
              'xcrun simctl bootstatus "$device" -b > "$HOME/screen-boot.log"',
            ].join('\n'),
            false,
          );
          assert.equal(boot.receipt.exit, 0);
          const png = await workspace.macScreen('booted');
          assert(
            png?.startsWith('data:image/png;base64,') && png.length > 3000,
            'Expected a real simulator screenshot',
          );
          t.diagnostic('Verified screenshot from a private guest device.');
        }
        await workspace.keep(['temporary.swift']);
        const slow = workspace.macShell('test -s temporary.swift && sleep 120', true);
        started = true;
        try {
          await slow;
          assert.fail('Revocation should interrupt an in-flight command.');
        } catch (err) {
          assert(signal.aborted);
          cancelled = true;
          throw err;
        }
      },
    });
    const { root, config } = pocket(dir, b.store.dir);
    const repo = bindRepo(root);
    const { version } = b.act({ op: 'project', name: 'Studio', repo: root });
    const grant = {
      op: 'full',
      key: a.data.me,
      versions: [version],
      editVersions: [version],
      macVersions: [version],
      patchVersions: [version],
      unlimited: true,
      limits: defaults,
    };
    const first = await b.allowFull(grant);
    assert.deepEqual(b.view().linkedMacs, [version]);
    assert.deepEqual(b.view().trust[first.id].staleMacs, []);
    assert(!JSON.stringify(b.view()).includes(config.storage));
    const { template, storage, tart } = config;
    const next = bindMac(b.store.dir, repo, { template, storage, tart });
    assert(next && next.stamp !== config.stamp);
    assert.deepEqual(b.view().trust[first.id].staleMacs, [version]);
    const held = ask({ access: 'edit' });
    await until(() => held.progress()?.state === 'waiting' && held.progress(a)?.state === 'waiting');
    assert.equal(calls, 0);
    assert.equal(b.data.runs.length, 0);
    const approved = await b.allowFull({
      ...grant,
      expected: first.id,
      cause: { lane: held.lane, task: held.task },
    });
    await until(() => started || !!b.data.runs.at(-1)?.end, 'VM start timed out', 245000);
    assert(started && existsSync(folder), 'Guest did not reach the staged edit');
    assert((b.data.lanes[held.lane].tasks[held.task].expires ?? 0) - b.data.runs[0].start === 3600000);
    b.act({ op: 'revokeFull', key: a.data.me, record: approved.id });
    await until(
      () => cancelled && !!b.data.runs[0]?.end && !existsSync(folder),
      'VM cleanup failed',
      85000,
    );
    assert.equal(held.progress()?.state, 'cancelled');
    assert.equal(readFileSync(join(root, 'README.md'), 'utf8'), 'Uncommitted work\n');
    assert(!existsSync(join(root, 'temporary.swift')));
    assert.equal(gitAt(root, 'branch', '--list', 'codex/friends-*').trim(), '');
    assert(!b.data.lanes[held.lane].tasks[held.task].build);
    assert(!a.data.lanes[held.lane].tasks[held.task].patch);
    assert(!JSON.stringify(b.data).includes('data:image/'));
    assert(!JSON.stringify(a.data).includes('data:image/'));
    if (visual) assert(b.data.lanes[held.lane].tasks[held.task].commands?.some((c) => c.mac === 'screen'));
    const another = ask({ access: 'edit' });
    await until(() => another.progress()?.state === 'waiting' && another.progress(a)?.state === 'waiting');
    assert.equal(calls, 1);
    bindMac(b.store.dir, repo);
    assert(!macTemplate(b.store.dir, repo));
    assert.deepEqual(b.view().linkedMacs, []);
  },
);
