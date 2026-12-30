// Local owner configuration. A peer can never name an executable, disk,
// template, project path, environment, device ID, account, or command.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  realpathSync,
  writeFileSync,
  readFileSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { hash, privateDir } from './identity.ts';
import { assert } from './protocol.ts';
import { verifyRepo, type Repo } from './repository.ts';

const file = z
  .string()
  .min(2)
  .max(1024)
  .refine((p) => isAbsolute(p) && !/[\p{C}]/u.test(p));
const schema = z.strictObject({
  tart: file,
  storage: file,
  template: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,60}$/),
  generation: z.string().uuid(),
  stamp: z.string().regex(/^[a-f\d]{64}$/),
});
export type MacTemplate = z.infer<typeof schema>;
function settings(dir: string, repo: Repo) {
  return join(dir, 'mac-' + hash(JSON.stringify([repo.identity, repo.base])) + '.json');
}
export function pin(template: MacTemplate) {
  const config = schema.parse(template);
  const vm = join(config.storage, 'vms', config.template);
  const stamp = [
    config.tart,
    config.storage,
    vm,
    join(vm, 'config.json'),
    join(vm, 'disk.img'),
    join(vm, 'nvram.bin'),
  ].map((p, i) => {
    const st = lstatSync(p, { bigint: true });
    assert(
      realpathSync(p) === p && (i === 1 || i === 2 ? st.isDirectory() : st.isFile()),
      'Check the template and Tart paths.',
    );
    return i === 1 || i === 2
      ? [String(st.dev), String(st.ino)]
      : [String(st.dev), String(st.ino), String(st.size), String(st.mtimeNs)];
  });
  return hash(JSON.stringify([config.tart, config.storage, config.template, config.generation, stamp]));
}
export function macTemplate(dir: string, repo: Repo) {
  try {
    if (process.platform !== 'darwin' || process.arch !== 'arm64') return;
    const path = settings(dir, repo),
      st = lstatSync(path);
    if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid!() || st.mode & 0o077 || st.size > 8192)
      return;
    const config = schema.parse(JSON.parse(readFileSync(path, 'utf8')));
    if (pin(config) === config.stamp) return config;
  } catch {
    /* Stale, partial or missing configuration never grants a fallback. */
  }
}
export function bindMac(
  dir: string,
  repo: Repo,
  raw?: { template: string; tart: string; storage: string },
) {
  privateDir(dir);
  verifyRepo(repo);
  const path = settings(dir, repo);
  if (!raw) {
    if (existsSync(path)) unlinkSync(path);
    return;
  }
  assert(process.platform === 'darwin' && process.arch === 'arm64', 'Project Mac requires Apple silicon.');
  const config = schema.parse({
    ...raw,
    tart: realpathSync(raw.tart),
    storage: realpathSync(raw.storage),
    generation: randomUUID(),
    stamp: '0'.repeat(64),
  });
  config.stamp = pin(config);
  verifyTart(config);
  const current = JSON.parse(
    execFileSync(config.tart, ['get', config.template, '--format', 'json'], {
      encoding: 'utf8',
      timeout: 12000,
      env: {
        TART_HOME: config.storage,
        HOME: config.storage,
        TMPDIR: config.storage,
        TART_NO_AUTO_PRUNE: '1',
        TART_NO_TELEMETRY: '1',
        PATH: '/usr/bin:/bin',
      },
    }),
  );
  assert(
    current.State === 'stopped' && current.Running === false && current.OS === 'darwin',
    'Choose a stopped macOS template.',
  );
  const tmp = path + '.' + randomUUID();
  writeFileSync(tmp, JSON.stringify(config), { flag: 'wx', mode: 0o600 });
  renameSync(tmp, path);
  return config;
}
export function verifyTart(config: MacTemplate) {
  assert(pin(config) === config.stamp, 'The Project Mac template changed.');
  try {
    // Only accept the signed upstream CLI. This is checked on the trusted
    // host before launching it, independently of anything said by the guest.
    execFileSync(
      '/usr/bin/codesign',
      [
        '--verify',
        '--strict',
        '-R=anchor apple generic and identifier "com.github.cirruslabs.tart" and certificate leaf[subject.OU] = "9M2P8L4D89"',
        config.tart,
      ],
      { stdio: 'ignore', timeout: 10000 },
    );
  } catch {
    throw Error('Use the signed Tart distribution.');
  }
}
