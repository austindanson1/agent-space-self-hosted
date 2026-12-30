import app from '../package.json' with { type: 'json' };
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pluginRoute, describePlugin, canRefresh } from '../src/install.ts';
import { userProfile } from '../src/paths.ts';

test('self-hosted devices start fresh even if other distributions have identities', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'upgrade-profile-'));
  const env = { ...process.env };
  t.after(() => {
    for (const k of ['HOME', 'XDG_DATA_HOME', 'AGENT_SPACE_HOME']) {
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    }
    rmSync(root, { recursive: true, force: true });
  });
  delete process.env.AGENT_SPACE_HOME;
  process.env.HOME = root;
  process.env.XDG_DATA_HOME = root;
  const mac = process.platform === 'darwin';
  const base = mac ? join(root, 'Library', 'Application Support') : root;
  const current = join(base, mac ? 'Agent Space Self Hosted' : 'agent-space-self-hosted');
  assert.equal(userProfile(), current);
  for (const source of mac ? ['Agent Space', 'Codex Friends'] : ['agent-space', 'codex-friends']) {
    const other = join(base, source);
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'identity.key'), 'fixture');
    assert.equal(userProfile(), current);
  }
  assert.equal(existsSync(current), false);
  process.env.AGENT_SPACE_HOME = current;
  assert.equal(userProfile(), current);
});

test('a plugin upgrade uses exactly one existing local plugin and respects disabled plugins', (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'space-plugin-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const base = join(profile, 'marketplace', '.agents', 'plugins');
  mkdirSync(base, { recursive: true });
  const manifest = join(base, 'marketplace.json');
  assert.equal(pluginRoute(profile).pluginId, 'agent-space@agent-space-local');
  const old = 'codex-friends';
  const row = {
    name: old + '-local',
    plugins: [{ name: old, source: { source: 'local', path: './plugins/' + old } }],
  };
  writeFileSync(manifest, JSON.stringify(row));
  const { pluginId } = pluginRoute(profile);
  assert.equal(pluginId, 'codex-friends@codex-friends-local');
  const entry = {
    pluginId,
    version: '0.7.5',
    source: { source: 'local', path: join(profile, 'marketplace', 'plugins', old) },
    enabled: true,
  };
  assert.equal(describePlugin(profile, { installed: [entry] }), 'update');
  assert(canRefresh(profile, { installed: [entry] }));
  assert(canRefresh(profile, { installed: [{ ...entry, version: '0.8.1' }] }));
  assert(canRefresh(profile, { installed: [{ ...entry, version: '0.8.2' }] }));
  assert(canRefresh(profile, { installed: [{ ...entry, version: '0.8.3' }] }));
  assert(canRefresh(profile, { installed: [{ ...entry, version: '0.8.4' }] }));
  for (const changes of [
    { enabled: false },
    { installed: false },
    { version: app.version },
    { version: '9.0.0' },
    { version: 'unknown' },
    { source: { source: 'local', path: 'another' } },
  ]) {
    assert.equal(canRefresh(profile, { installed: [{ ...entry, ...changes }] }), false);
  }
  assert.equal(canRefresh(profile, { installed: [] }), false);

  assert.equal(describePlugin(profile, { installed: [{ ...entry, enabled: false }] }), 'disabled');
  writeFileSync(manifest, JSON.stringify({ ...row, name: 'independent-catalog' }));
  assert.throws(() => pluginRoute(profile), /managed elsewhere/);
});
