import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  StdioClientTransport,
  type StdioServerParameters,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import type { View } from '../src/companion.ts';

type Stop = () => Promise<void>;

// Drive only a companion we started, using its inherited pipe. Never look for a
// running desktop app, its profile, or a browser session on the test machine.
export async function packagedOwner(main: string, command: string, env: NodeJS.ProcessEnv, stops: Stop[]) {
  assert(env.AGENT_SPACE_HOME && env.CODEX_HOME, 'Both test profiles are required.');
  const child = spawn(command, [join(main, 'cli.cjs'), 'start', '--native'], {
    env: { ...env, AGENT_SPACE_NATIVE: '1' },
    cwd: main,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.stdin.on('error', () => {});
  const done = once(child, 'close');
  let address: string | undefined,
    stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (child.exitCode === null) child.stdin.end('quit\n');
    const timer = setTimeout(() => child.kill('SIGTERM'), 8000);
    try {
      await done;
    } finally {
      clearTimeout(timer);
    }
    if (address) await assert.rejects(fetch(address + '/health', { signal: AbortSignal.timeout(1500) }));
  };
  stops.push(stop);
  const lines = createInterface({ input: child.stdout });
  const { value } = await lines[Symbol.asyncIterator]().next();
  assert(value, 'Packaged companion failed to start.');
  const { origin, session } = JSON.parse(value);
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin));
  address = origin;
  async function post(path: string, body: object = {}) {
    const reply = await fetch(origin + '/' + path, {
      method: 'POST',
      redirect: 'error',
      body: JSON.stringify(body),
      headers: {
        'content-type': 'application/json',
        origin,
        'x-friends': '1',
        authorization: 'Bearer ' + session,
      },
      signal: AbortSignal.timeout(30000),
    });
    assert(reply.ok, 'Owner action failed: ' + path);
    return reply.json();
  }
  const view = () => post('view') as Promise<View>;
  const first = await view();
  const act = async (action: object) => {
    const review =
      ('direct' in action && action.direct) || 'accountFor' in action
        ? ((await post('connection')) as { review?: string }).review
        : undefined;
    return post('act', { action, device: first.me, review });
  };
  const wait = async (
    test: (data: View) => unknown,
    message = 'Did not observe expected device state.',
  ) => {
    const end = Date.now() + 18000;
    while (Date.now() < end) {
      const current = await view();
      if (test(current)) return current;
      await delay(80);
    }
    throw Error(message);
  };
  return { act, wait, view, stop, key: first.me, initialized: first.initialized };
}

export async function packagedPlugin(config: StdioServerParameters, version: string, stops: Stop[]) {
  const transport = new StdioClientTransport({ ...config, stderr: 'ignore' });
  const client = new Client({ name: 'agent-space-test', version });
  let closed = false;
  async function close() {
    if (!closed) {
      closed = true;
      try {
        await client.close();
      } finally {
        await transport.close();
      }
    }
  }
  stops.push(close);
  await client.connect(transport);
  assert.equal(client.getServerVersion()?.version, version);
  async function call(name: string, args: Record<string, unknown> = {}) {
    const res = await client.callTool({ name, arguments: args });
    assert(!res.isError, 'Tool failed: ' + name);
    const first = (res.content as { type: string; text: string }[])[0];
    assert.equal(first.type, 'text');
    return JSON.parse(first.text);
  }
  return { call, close };
}

export async function stopPackages(stops: Stop[]) {
  const errors: unknown[] = [];
  for (const stop of stops.reverse()) {
    try {
      await stop();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Check packaged test cleanup.');
}
