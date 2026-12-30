import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
const build = resolve(process.env.AGENT_SPACE_BUILD_DIR || 'build');
mkdirSync(build, { recursive: true });
const stage = mkdtempSync(join(build, 'relay-package-'));
try {
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
  const name = 'agent-space-relay-' + version;
  const app = join(stage, name);
  mkdirSync(app);
  for (const [src, target] of [
    ['dist/relay.cjs', 'relay.cjs'],
    ['dist/RELAY-NOTICES.txt', 'NOTICES.txt'],
    ['docs/self-hosting.md', 'README.md'],
    ['LICENSE', 'LICENSE'],
  ])
    copyFileSync(src, join(app, target));
  const archive = name + '.tar.gz';
  const path = join(build, archive);
  // Keep the release machine’s user and group out of distributable headers.
  const bsdtar = execFileSync('tar', ['--version'], { encoding: 'utf8' }).includes('bsdtar');
  const owners = bsdtar
    ? ['--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'root', '--no-xattrs', '--no-acls']
    : ['--owner=0', '--group=0', '--numeric-owner'];
  execFileSync('tar', [...owners, '-czf', path, '-C', stage, name], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  const digest = createHash('sha256').update(readFileSync(path)).digest('hex');
  writeFileSync(path + '.sha256', digest + '  ' + archive + '\n');
  console.log('Standalone delivery service · ' + path);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
