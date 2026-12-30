import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('Mac notification categories and approval routing', { skip: process.platform !== 'darwin' }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'friends-notifications-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'approval-tests');
  execFileSync('xcrun', [
    'swiftc',
    '-parse-as-library',
    '-swift-version',
    '5',
    '-module-cache-path',
    process.env.AGENT_SPACE_SWIFT_CACHE || join(dir, 'cache'),
    'macos/ApprovalNotifications.swift',
    'tests/ApprovalNotificationTests.swift',
    '-o',
    bin,
  ]);
  const result = execFileSync(bin, [], { encoding: 'utf8' });
  assert.match(result, /checks passed/);
  t.diagnostic(result.trim());
});
