import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkRelay } from '../src/relay-check.ts';
import { validateRelay } from '../src/protocol.ts';
import { initialSetup } from '../src/agent-api.ts';
import { inviteURL, parseInvite } from '../src/identity.ts';
import { joinPrompt, makePrompt, inputInvite } from '../src/invite.ts';
import { ready } from '../src/identity.ts';
import { Companion } from '../src/companion.ts';
import { defaults } from '../src/protocol.ts';
import { interfaceServer } from '../src/http.ts';
import { listenRelay } from '../relay/node.ts';
import { Predictable, world } from './helpers.ts';

test('the installer needs a team address before creating profiles or registering a plugin', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'no-server-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const profile = join(home, 'local');
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    CODEX_HOME: join(home, 'codex'),
    AGENT_SPACE_HOME: profile,
  };
  const result = spawnSync(process.execPath, ['scripts/setup.mjs', '--name', 'Example', '--portable'], {
    env,
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Provide --relay/);
  assert(!existsSync(profile) && !existsSync(env.CODEX_HOME));
});

test('a team relay uses only the chosen host and a root address', () => {
  assert.equal(validateRelay('https://example.org'), 'wss://example.org/');
  assert.equal(validateRelay('http://127.0.0.1:4761'), 'ws://127.0.0.1:4761/');
  for (const value of [
    '',
    'ws://example.org',
    'wss://user@localhost',
    'https://example.org/token',
    'wss://example.org/?name=x',
    'wss://example.org/#x',
    'https://example.org/secret/..',
    'wss:example.org',
    'wss://@example.org',
    'https://example.org/./',
  ]) {
    assert.throws(() => validateRelay(value));
  }
});

test('check only the selected relay health, with no credentials or redirect', async (t) => {
  const calls: string[] = [];
  let redirect = false;
  let body = JSON.stringify({ ok: true, protocol: 1 });
  const server = createServer((req, res) => {
    calls.push(
      [req.method, req.url, req.headers.authorization ?? '-', req.headers.cookie ?? '-'].join(' '),
    );
    if (redirect) res.writeHead(302, { Location: '/other' });
    res.end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  });
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  const url = 'ws://127.0.0.1:' + addr.port + '/';
  assert.equal(await checkRelay(url), url);
  redirect = true;
  await assert.rejects(checkRelay(url), /Could not verify/);
  redirect = false;
  for (body of ['{"ok":true,"protocol":2}', 'a'.repeat(2048), 'not the relay']) {
    await assert.rejects(checkRelay(url), /Could not verify/);
  }
  assert.deepEqual(calls, Array(5).fill('GET /health - -'));
});

test('a different team’s invite cannot change the server or connect an existing inbox', async (t) => {
  const { a, c } = await world(t);
  const { prompt } = await makePrompt(a, { submission: 'example-join' });
  const wrong = inviteURL({ ...parseInvite(inputInvite(prompt)), relay: 'wss://other.example.org/' });
  const before = JSON.stringify(c.data);
  await assert.rejects(() => joinPrompt(c, { invite: wrong }), /another relay/);
  assert(before === JSON.stringify(c.data));
  assert.throws(() => initialSetup(c, { name: 'Example', relay: 'wss://other.example.org/' }));
  assert(before === JSON.stringify(c.data));
});

test('first launch can correct an unavailable relay, while local settings still work offline', async (t) => {
  await ready;
  const dir = mkdtempSync(join(tmpdir(), 'team-setup-'));
  const app = new Companion(join(dir, 'profile'), '', '', new Predictable());
  const server = await interfaceServer(app, { port: 0, assets: dir });
  t.after(async () => {
    await server.close();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  async function setup(relay: string, name: string) {
    return fetch(server.origin + '/act', {
      method: 'POST',
      headers: {
        origin: server.origin,
        'content-type': 'application/json',
        'x-friends': '1',
        authorization: 'Bearer ' + server.session,
      },
      body: JSON.stringify({ device: app.data.me, action: { op: 'setup', name, relay, limits: defaults } }),
    });
  }
  // Our local inbox is healthy but isn't a relay.
  const wrong = await setup(server.origin, 'Maya');
  assert.equal(wrong.status, 400);
  assert.match((await wrong.json()).error, /Could not verify/);
  assert(!app.data.initialized && !app.data.name && !app.data.relay);
  const serverRelay = await listenRelay(join(dir, 'mail.sqlite'), 0);
  try {
    assert.equal((await setup(serverRelay.url, 'Maya')).status, 200);
    assert.equal(app.data.relay, serverRelay.url);
    assert(app.data.initialized);
  } finally {
    await serverRelay.close();
  }
  assert.equal((await setup(serverRelay.url, 'Maya A')).status, 200);
  assert.equal(app.data.name, 'Maya A');
});
