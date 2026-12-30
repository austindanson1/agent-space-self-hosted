import { readSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { requestLocal, socketName } from './agent-wire.ts';
import { install, pluginStatus } from './install.ts';
import { assert } from './protocol.ts';
import { inputInvite } from './invite.ts';

export function readInvitation(fd: number) {
  const buffer = Buffer.alloc(2300);
  let n = 0;
  while (n < buffer.length) {
    const read = readSync(fd, buffer, n, buffer.length - n, null);
    if (!read) break;
    n += read;
  }
  assert(n < buffer.length, 'Paste one complete invitation.');
  return inputInvite(buffer.subarray(0, n).toString('utf8'));
}
export async function connectPlugin(profile: string) {
  const state = await pluginStatus(profile);
  if (state === 'installed') return;
  assert(state !== 'disabled', 'The local plugin is disabled. Only its owner may enable it.');
  assert(state !== 'other', 'A different plugin installation exists. Check its location first.');
  install(profile);
}
// A previous crash can leave a socket on disk. Only retry while waiting for
// the local service, before any invitation is submitted.
export async function awaitStartup(name: string | undefined, path = socketName, timeout = 30000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      return (await requestLocal('initial_setup', { name }, path)) as { ready: boolean; online: string };
    } catch (err) {
      if (
        !(err instanceof Error) ||
        !/^(Open Agent Space on this device|Companion is starting\.)/.test(err.message)
      )
        throw err;
      assert(Date.now() < deadline, 'Open Agent Space and retry setup.');
      await delay(160);
    }
  }
}
export async function finishSetup(name?: string, invite?: string) {
  const state = await awaitStartup(name);
  const end = Date.now() + 25000;
  assert(state.ready, 'Finish setup in the companion first.');
  while (state.online !== 'live' && Date.now() < end) {
    await delay(200);
    state.online = ((await requestLocal('initial_setup', {})) as { online: string }).online;
  }
  assert(state.online === 'live', 'Agent Space is installed but offline. Check your connection and retry.');
  const result = invite ? await requestLocal('friends_join', { invite }) : undefined;
  // Include only the new pair, never the rest of the owner's directory.
  return {
    companion: 'live',
    plugin: 'installed',
    pairing: result ?? { status: 'no_invite' },
    accessGranted: false,
  };
}
