import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { agentCall } from '../src/agent-api.ts';
import { attention } from '../src/attention.ts';
import type { Companion } from '../src/companion.ts';
import type { DirectAgent } from '../src/direct.ts';
import { seal } from '../src/identity.ts';
import type { MacRelease } from '../src/mac-release.ts';
import { defaults, packet, type BuildPacket } from '../src/protocol.ts';
import { checkAudit } from '../src/store.ts';
import { pair, until, world } from './helpers.ts';

const release = { version: '1.2.3', build: '1002003' };
function mac(device: Companion, localApp: MacRelease | undefined) {
  let lookups = 0,
    turns = 0;
  const direct: DirectAgent = {
    localApp,
    async account() {
      lookups++;
      return 'test-local-account';
    },
    async run() {
      turns++;
      throw Error('Unexpected model turn');
    },
  };
  device.executor.runner.direct = direct;
  return () => ({ lookups, turns });
}
function full(a: Companion, b: Companion) {
  return b.allowFull({
    op: 'full',
    key: a.data.me,
    versions: [],
    direct: true,
    unlimited: false,
    limits: defaults,
  });
}
function compare(a: Companion, b: Companion, signal?: AbortSignal) {
  return agentCall(a, { command: 'friends_check_build', args: { target: b.data.me, ...release } }, signal);
}
function deliver(a: Companion, b: Companion, data: BuildPacket, at = Date.now(), id = randomUUID()) {
  const box = seal(a.store.keys, b.data.me, { v: 1, id, from: a.data.me, at, data });
  b.incoming(a.data.me, id, box);
}

for (const same of [true, false])
  test('live build check without a Codex turn, match = ' + same, async (t) => {
    const { a, b } = await world(t);
    const countsA = mac(a, release);
    const countsB = mac(b, same ? release : { version: '1.2.2', build: '1002002' });
    await full(a, b);
    const trusted = structuredClone(b.data.trust);
    const sent: BuildPacket[] = [];
    const send = b.link.sendCheck.bind(b.link);
    b.link.sendCheck = (to, id, data) => {
      sent.push(data);
      return send(to, id, data);
    };
    const result = await compare(a, b);
    assert.deepEqual(result, { status: same ? 'matched' : 'different', expected: release });
    assert.equal(sent.length, 1);
    assert.deepEqual(Object.keys(sent[0]).sort(), ['kind', 'matches', 'request']);
    assert(!JSON.stringify([sent, result]).includes('1002002'));
    assert.deepEqual(countsA(), { lookups: 0, turns: 0 });
    assert.deepEqual(countsB(), { lookups: 1, turns: 0 }); // Grant creation only.
    assert.deepEqual(b.data.trust, trusted);
    assert.equal(b.data.audit.filter((x) => x.action === 'Compared Agent Space builds').length, 1);
    for (const device of [a, b]) {
      assert(checkAudit(device.data.audit));
      assert.equal(device.data.runs.length, 0);
      assert.deepEqual(device.data.lanes, {});
      assert.deepEqual(device.data.grants, {});
      assert.equal(attention(device.view()).badge, 0);
      await until(() => device.link.active.size === 0 && !device.data.outbox.length);
    }
  });

test('only an existing direct Full access friend gets a live reply', async (t) => {
  const { a, b, c } = await world(t);
  mac(a, release);
  mac(b, release);
  const sent: BuildPacket[] = [];
  b.link.sendCheck = (_to, _id, d) => {
    sent.push(d);
    return true;
  };
  const check = { kind: 'buildCheck', build: release.build } as const;
  deliver(c, b, check);
  deliver(a, b, check);
  const custom = await b.allowFull({
    op: 'full',
    key: a.data.me,
    versions: [],
    unlimited: false,
    limits: defaults,
  });
  deliver(a, b, check);
  b.act({ op: 'revokeFull', key: a.data.me, record: custom.id });
  const trust = await full(a, b);
  deliver(a, b, check, b.data.trust![trust.id].issued - 1);
  deliver(a, b, check, Date.now() + 60_000);
  deliver(a, b, check, Date.now() - 60_000);
  b.act({ op: 'pause', paused: true });
  deliver(a, b, check);
  b.act({ op: 'pause', paused: false });
  mac(b, undefined);
  deliver(a, b, check);
  mac(b, release);
  assert.equal(sent.length, 0);
  const id = randomUUID();
  deliver(a, b, check, Date.now(), id);
  deliver(a, b, check, Date.now(), id);
  deliver(a, b, check);
  assert.deepEqual(sent, [{ kind: 'buildResult', request: id, matches: true }]);
  assert.equal(b.data.runs.length, 0);
  assert.equal(b.data.audit.filter((x) => x.action === 'Compared Agent Space builds').length, 1);
});

test('revocation alone stops build replies, including a delayed delivery', async (t) => {
  const { a, b } = await world(t);
  mac(a, release);
  mac(b, release);
  const trust = await full(a, b);
  const issued = Date.now();
  b.act({ op: 'revokeFull', key: a.data.me, record: trust.id });
  let sent = 0;
  b.link.sendCheck = () => {
    sent++;
    return true;
  };
  deliver(a, b, { kind: 'buildCheck', build: release.build }, issued);
  assert.equal(sent, 0);
  assert.equal(b.data.runs.length, 0);
});

test('only the selected friend can answer a fresh outstanding comparison once', async (t) => {
  const { a, b, c } = await world(t);
  await pair(a, c);
  mac(a, release);
  const sent: string[] = [];
  a.link.sendCheck = (_to, id) => {
    sent.push(id);
    return true;
  };
  const answer = (request: string) => ({ kind: 'buildResult', request, matches: true }) as const;
  const first = compare(a, b);
  assert.equal((await compare(a, b)).status, 'unconfirmed');
  assert.equal(sent.length, 1);
  deliver(c, a, answer(sent[0]));
  deliver(b, a, answer(randomUUID()));
  deliver(b, a, answer(sent[0]), Date.now() - 60_000);
  deliver(b, a, { ...answer(sent[0]), matches: false });
  assert.equal((await first).status, 'different');
  const second = compare(a, b);
  deliver(b, a, answer(sent[0]));
  deliver(b, a, { ...answer(sent[1]), matches: false });
  assert.equal((await second).status, 'different');
  assert.equal(a.data.runs.length, 0);
  assert.equal(Object.keys(a.data.lanes).length, 0);
});

test('missing local build, missing contact, busy link, cancellation and pause fail closed', async (t) => {
  const { a, b, c } = await world(t);
  await assert.rejects(compare(a, b), /this Mac/);
  mac(a, { ...release, build: '1002002' });
  await assert.rejects(compare(a, b), /this Mac/);
  mac(a, release);
  await assert.rejects(compare(a, c), /confirmed friend/);
  a.link.deferred.set(b.data.me, Date.now() + 30000);
  assert.equal((await compare(a, b)).status, 'unconfirmed');
  a.link.deferred.clear();
  const controller = new AbortController();
  const before = a.events.listenerCount('changed');
  const checking = compare(a, b, controller.signal);
  controller.abort();
  assert.equal((await checking).status, 'unconfirmed');
  assert.equal(a.events.listenerCount('changed'), before);
  const last = compare(a, b);
  a.act({ op: 'pause', paused: true });
  assert.equal((await last).status, 'unconfirmed');
  assert.equal(a.events.listenerCount('changed'), before);
  assert.equal(a.data.runs.length + b.data.runs.length, 0);
  assert.equal(Object.keys(b.data.lanes).length, 0);
  assert(
    !packet.safeParse({
      v: 1,
      at: Date.now(),
      id: randomUUID(),
      from: a.data.me,
      data: { kind: 'buildCheck', build: release.build, body: 'ignored' },
    }).success,
  );
});
