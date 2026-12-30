import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { listenRelay } from '../relay/node.ts';
import { ready } from '../src/identity.ts';
import { Companion } from '../src/companion.ts';
import type { ModelInput, Proposal, Runner } from '../src/model.ts';
import { defaults } from '../src/protocol.ts';

export async function until(test: () => unknown, msg = 'Condition timed out', timeout = 5000) {
  const end = Date.now() + timeout;
  while (!test()) {
    if (Date.now() > end) throw Error(msg);
    await new Promise((done) => setTimeout(done, 10));
  }
}
export async function pair(a: Companion, b: Companion) {
  const { link, id } = a.act({ op: 'invite' });
  const other = b.act({ op: 'claim', link });
  await until(() => a.data.pending[id], 'Invite did not arrive.');
  assert.equal(a.data.pending[id].code, other.code);
  a.act({ op: 'pair', id, accept: true });
  await until(() => b.data.contacts[a.data.me], 'Friend was not confirmed.');
}
export class Predictable implements Runner {
  label = 'test';
  calls: ModelInput[] = [];
  async run(inp: ModelInput, _signal: AbortSignal): Promise<Proposal> {
    this.calls.push(inp);
    return {
      message: 'Friday works.',
      tokens: 82,
      edit: inp.access === 'edit' ? { find: 'TBD', replace: 'Friday' } : null,
    };
  }
}
export async function world(t: TestContext, runner: Runner = new Predictable(), name?: string) {
  await ready;
  const dir = mkdtempSync(join(tmpdir(), 'friends-qa-'));
  const relay = await listenRelay(join(dir, 'relay.sqlite'), 0);
  const url = name ?? relay.url;
  const clients: Companion[] = [];
  function client(n: string, r: Runner = new Predictable()) {
    const c = new Companion(join(dir, n), url, n, r);
    clients.push(c);
    if (!c.data.initialized) c.act({ op: 'setup', name: n, relay: url, limits: defaults });
    c.start();
    return c;
  }
  t.after(async () => {
    await Promise.all(clients.map((c) => c.close()));
    await relay.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const a = client('Elijah'),
    b = client('Maya', runner),
    c = client('Leo');
  await until(() => clients.every((c) => c.link.state === 'live'), 'No relay connection', 20000);
  await pair(a, b);
  function ask(opts: Record<string, unknown> = {}, group = false, lane?: string) {
    const out = a.act({
      op: 'send',
      lane,
      title: 'Test project',
      recipients: [b.data.me, ...(group ? [c.data.me] : [])],
      data: {
        type: 'request',
        targets: [b.data.me],
        access: 'chat',
        order: 'parallel',
        project: 'Studio',
        body: 'Help with the proposal',
        ...opts,
      },
    });
    return {
      lane: out.lane as string,
      task: out.message as string,
      progress: (who = b, key = b.data.me) => who.data.lanes[out.lane]?.tasks[out.message]?.progress[key],
      allow: (scope = 'once', autoShare = true, who = b) =>
        who.act({
          op: 'approve',
          lane: out.lane,
          task: out.message,
          grant: { scope, autoShare, limits: defaults },
        }).id as string,
    };
  }
  return { a, b, c, dir, client, ask, relay };
}

// macOS truncates Unix socket paths beyond its sockaddr_un limit. Match the
// app's short path even when CI puts temporary profiles deep in the filesystem.
export function fixtureSocket(t: TestContext, dir: string, name = 'friends.sock') {
  const path = join(dir, name);
  if (Buffer.byteLength(path) <= 100) return path;
  const tmp = mkdtempSync('.qa-socket-');
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const alias = join(tmp, 'profile');
  symlinkSync(dir, alias, 'dir');
  return join(alias, name);
}
