import { test } from 'node:test';
import assert from 'node:assert/strict';
import { watchAvailability } from '../src/native-availability.ts';
import { attention } from '../src/attention.ts';
import { Predictable, until, world } from './helpers.ts';

test('the native receiver tracks decisions without an inbox or private fields', async (t) => {
  const { b, ask } = await world(t);
  const frames: { status: string; badge: number }[] = [];
  const stop = watchAvailability(b, (s) => {
    const data = JSON.parse(s);
    assert.deepEqual(Object.keys(data).sort(), ['badge', 'status']);
    frames.push(data);
  });
  assert.deepEqual(frames, [{ status: 'live', badge: 0 }]);
  b.events.emit('changed');
  assert.equal(frames.length, 1);
  const first = ask();
  await until(() => first.progress()?.state === 'waiting' && frames.at(-1)?.badge === 1);
  const second = ask({}, false, first.lane);
  await until(() => second.progress()?.state === 'waiting');
  assert.equal(frames.length, 2);
  assert.equal(frames.at(-1)?.badge, attention(b.view()).badge);
  b.act({ op: 'pause', paused: true });
  await until(() => frames.at(-1)?.status === 'paused');
  assert.equal(frames.at(-1)?.badge, 0);
  const count = frames.length;
  stop();
  b.act({ op: 'pause', paused: false });
  assert.equal(frames.length, count);
});

test('resume replaces a stale connection without restarting work or changing pause', async (t) => {
  const runner = new Predictable();
  const { a, b, ask } = await world(t, runner);
  const frames: string[] = [];
  const stop = watchAvailability(b, (s) => frames.push(JSON.parse(s).status));
  const first = ask();
  await until(() => first.progress()?.state === 'waiting');
  first.allow();
  b.link.resume();
  await until(() => first.progress(a)?.state === 'complete' && b.link.state === 'live');
  assert.deepEqual(frames.slice(-2), ['connecting', 'live']);
  assert.equal(runner.calls.length, 1);
  b.act({ op: 'pause', paused: true });
  const second = ask();
  b.link.resume();
  await until(() => b.link.state === 'live' && second.progress()?.state === 'waiting');
  assert.equal(frames.at(-1), 'paused');
  assert.equal(runner.calls.length, 1);
  assert.equal(b.data.paused, true);
  stop();
  await b.link.stop();
  b.link.resume();
  assert.equal(b.link.state, 'offline');
  assert.equal(b.link.socket, undefined);
});

test('a sleeping receiver keeps the relay busy backoff', async (t) => {
  const { b } = await world(t);
  const socket = b.link.socket;
  b.link.state = 'busy';
  b.link.resume();
  assert.equal(b.link.socket, socket);
  assert.equal(b.link.state, 'busy');
});
