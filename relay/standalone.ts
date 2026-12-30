// Standalone delivery service. There is deliberately no import from the companion or Codex here.
import { parseArgs } from 'node:util';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { listenRelay } from './node.ts';

async function main() {
  const { values } = parseArgs({
    options: {
      port: { type: 'string' },
      host: { type: 'string' },
      data: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log('relay.cjs [--data ./mailbox] [--host 127.0.0.1] [--port 4761]');
    return;
  }
  const port = Number(values.port ?? 4761),
    host = values.host || '127.0.0.1';
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error();
  process.umask(0o077);
  const dir = resolve(values.data || 'mailbox');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const server = await listenRelay(join(dir, 'mailbox.sqlite'), port, host);
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    await server.close();
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  process.once('SIGHUP', stop);
  console.log('Agent Space relay · ' + server.url);
}
main().catch(() => {
  console.error('Could not start the relay. Check the data folder, host and port.');
  process.exitCode = 1;
});
