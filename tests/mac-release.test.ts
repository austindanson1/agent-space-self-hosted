import { test } from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../package.json' with { type: 'json' };
import { releaseBuild, runningMacRelease } from '../src/mac-release.ts';
import { agentCall } from '../src/agent-api.ts';
import { LocalCodex } from '../src/direct.ts';
import { Predictable, world } from './helpers.ts';

const release = { version: manifest.version, build: releaseBuild(manifest.version) };
const native = {
  AGENT_SPACE_NATIVE: '1',
  AGENT_SPACE_MAC_VERSION: release.version,
  AGENT_SPACE_MAC_BUILD: release.build,
};

test('the running native service recognizes only its matching Mac bundle report', () => {
  assert.equal(releaseBuild('0.8.2'), '8002');
  assert.equal(releaseBuild('1.20.3'), '1020003');
  for (const version of ['0.8', '0.8.2-beta', '0.8.1000', '0.8.2.1'])
    assert.throws(() => releaseBuild(version));
  assert.deepEqual(runningMacRelease(true, native), release);
  assert.equal(runningMacRelease(false, native), undefined);
  for (const env of [
    {},
    { ...native, AGENT_SPACE_NATIVE: '0' },
    { ...native, AGENT_SPACE_MAC_BUILD: undefined },
    { ...native, AGENT_SPACE_MAC_VERSION: undefined },
    { ...native, AGENT_SPACE_MAC_BUILD: '0' + release.build },
    { ...native, AGENT_SPACE_MAC_VERSION: release.version + '\nforced message' },
    { ...native, AGENT_SPACE_MAC_VERSION: '0.1.0', AGENT_SPACE_MAC_BUILD: '1000' },
  ])
    assert.equal(runningMacRelease(true, env), undefined);
});

test('the local app build stays on the reporting side of a paired conversation', async (t) => {
  const direct = new LocalCodex({ localApp: runningMacRelease(true, native) });
  const { a, b } = await world(t, Object.assign(new Predictable(), { direct }));
  const list = { command: 'friends_list', args: {} } as const;
  const here = await agentCall(b, list);
  const there = await agentCall(a, list);
  assert.deepEqual(here.localApp, release);
  assert.equal(there.localApp, undefined);
  assert.deepEqual(there.friends, [{ name: b.data.name, key: b.data.me }]);
  assert.doesNotMatch(JSON.stringify([there, a.view(), b.view(), a.data, b.data]), /localApp|AGENT_SPACE_MAC_/);
  assert.equal(a.data.runs.length + b.data.runs.length, 0);
});
