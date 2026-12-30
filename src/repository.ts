// The owner's checkout and index never become the execution environment.
// Only committed Git objects enter a build. Paths sent by a model are map keys.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  writeFileSync,
  lstatSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { assert } from './protocol.ts';

export type Repo = {
  root: string;
  git: string;
  common: string;
  identity: string;
  base: string;
  initial: string;
};
export type Check = { state: 'passed' | 'failed' | 'unavailable' | 'untested'; label: string };
export type Build = {
  project: string;
  branch: string;
  previous?: string;
  parent: string;
  commit: string;
  paths: string[];
  at: number;
  checks: Check;
  phase: 'proposed' | 'prepared' | 'saved' | 'conflict';
};
type Base = Pick<Build, 'branch' | 'previous' | 'parent'>;
export type Entry = { mode: string; oid: string; size: number };
const limit = 24 * 1024 * 1024;
const oid = (value: string) => {
  assert(/^(?:[\da-f]{40}|[\da-f]{64})$/.test(value), 'Git could not verify this revision.');
  return value;
};
const options = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.untrackedCache=false',
  '-c',
  'maintenance.auto=false',
  '-c',
  'gc.auto=0',
  '-c',
  'core.splitIndex=false',
  '-c',
  'commit.gpgSign=false',
  '-c',
  'core.attributesFile=/dev/null',
  '-c',
  'protocol.allow=never',
  '-c',
  'core.useReplaceRefs=false',
];
function git(root: string, args: string[], input?: string, index?: string, missing = false) {
  const r = spawnSync('/usr/bin/git', [...options, ...args], {
    cwd: root,
    timeout: 8000,
    maxBuffer: limit,
    input,
    env: {
      HOME: '/var/empty',
      PATH: '/usr/bin:/bin',
      LC_ALL: 'C',
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_NO_LAZY_FETCH: '1',
      GIT_ALLOW_PROTOCOL: '',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_LITERAL_PATHSPECS: '1',
      GIT_ATTR_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Agent Space',
      GIT_AUTHOR_EMAIL: 'friends@localhost',
      GIT_COMMITTER_NAME: 'Agent Space',
      GIT_COMMITTER_EMAIL: 'friends@localhost',
      ...(index ? { GIT_INDEX_FILE: index } : {}),
    },
  });
  if (missing && r.status === 1 && !r.error) return Buffer.alloc(0);
  assert(
    !r.error && r.status === 0,
    'Check Git, the connected folder and the current branch. Nothing was checked out.',
  );
  return r.stdout;
}
function line(root: string, args: string[], missing = false) {
  return git(root, args, undefined, undefined, missing).toString().replace(/\n$/, '');
}
function tip(repo: Repo, branch: string, missing = false) {
  assert(
    /^[A-Za-z0-9][A-Za-z0-9_./-]{0,198}$/.test(branch) && !branch.includes('..'),
    'Choose a simple branch name.',
  );
  const ref = 'refs/heads/' + branch;
  assert(!line(repo.root, ['symbolic-ref', '--quiet', ref], true), 'Use a direct branch.');
  const current = line(repo.root, ['rev-parse', '--quiet', '--verify', ref], missing);
  return !current && missing ? undefined : oid(current);
}

function identify(path: string) {
  assert(
    isAbsolute(path) && !/[\r\n\0]/.test(path) && !lstatSync(path).isSymbolicLink(),
    'Choose a Git project folder.',
  );
  const root = realpathSync(path);
  assert(
    root === resolve(path) &&
      !root.split('/').some((x) => x === '.git' || x === '.codex') &&
      !lstatSync(join(root, '.git')).isSymbolicLink(),
    'Choose the original project folder.',
  );
  const [top, dir, common, ...extra] = line(root, [
    'rev-parse',
    '--path-format=absolute',
    '--show-toplevel',
    '--absolute-git-dir',
    '--git-common-dir',
  ]).split('\n');
  assert(
    top === root &&
      dir &&
      common &&
      !extra.length &&
      realpathSync(dir) === dir &&
      realpathSync(common) === common,
    'Select the root of a Git checkout.',
  );
  assert(
    !existsSync(join(common, 'objects', 'info', 'alternates')),
    'Use a checkout with its own Git objects.',
  );
  const identity = [root, dir, common, join(common, 'objects'), join(common, 'refs')]
    .map((p) => {
      const st = lstatSync(p, { bigint: true });
      assert(st.isDirectory() && realpathSync(p) === p, 'Choose a regular Git checkout.');
      return [st.dev, st.ino].join('/');
    })
    .join(':');
  return { root, git: dir, common, identity };
}

export function bindRepo(path: string): Repo {
  try {
    const r = identify(path);
    const ref = line(r.root, ['symbolic-ref', '--quiet', 'HEAD']);
    assert(ref.startsWith('refs/heads/'), 'Checkout a branch first.');
    const repo = { ...r, base: ref.slice(11), initial: '' };
    repo.initial = tip(repo, repo.base)!;
    return repo;
  } catch {
    throw Error(
      'Choose a local Git project root on a named branch with at least one commit. Check that Git is installed.',
    );
  }
}
export function verifyRepo(repo: Repo) {
  const actual = identify(repo.root);
  assert(
    actual.identity === repo.identity && actual.git === repo.git && actual.common === repo.common,
    'The connected project changed. Reconnect it first.',
  );
}
const ancestor = (repo: Repo, a: string, b: string) =>
  a === b || line(repo.root, ['merge-base', oid(a), oid(b)]) === a;
export function startBuild(repo: Repo, prior?: Build): Base {
  verifyRepo(repo);
  const base = tip(repo, repo.base)!;
  assert(
    ancestor(repo, repo.initial, base),
    'The base branch was replaced. Review the project connection.',
  );
  if (prior && prior.phase === 'saved' && !ancestor(repo, prior.commit, base)) {
    assert(
      tip(repo, prior.branch) === prior.commit,
      'The working branch changed. Start a fresh conversation.',
    );
    return { branch: prior.branch, parent: prior.commit, previous: prior.commit };
  }
  return { branch: 'codex/friends-' + randomUUID().slice(0, 8), parent: base };
}
export function inventory(repo: Repo, commit: string) {
  const out = new Map<string, Entry>();
  const rows = git(repo.root, ['ls-tree', '-rlz', '--full-tree', oid(commit)])
    .toString('utf8')
    .split('\0');
  assert(rows.length <= 125001, 'Connect a smaller project.');
  for (const row of rows) {
    if (!row) continue;
    const i = row.indexOf('\t'),
      [mode, kind, id, n] = row.slice(0, i).trim().split(/ +/);
    assert(i > 0 && !!kind, 'Unexpected Git tree.');
    const path = row.slice(i + 1);
    out.set(path, { mode, oid: oid(id), size: kind === 'blob' ? Number(n) : Infinity });
  }
  return out;
}
// Batch by object id, never by filesystem path. Git attributes and smudge
// filters aren't involved. Check the response header and framing for each blob.
export function blobs(repo: Repo, entries: Entry[]) {
  assert(entries.reduce((n, e) => n + e.size + 100, 0) < limit, 'Read a smaller set of files.');
  if (!entries.length) return [];
  const data = git(repo.root, ['cat-file', '--batch'], entries.map((e) => oid(e.oid) + '\n').join(''));
  let at = 0;
  return entries.map((e) => {
    const end = data.indexOf(10, at);
    assert(
      end > at && data.toString('ascii', at, end) === e.oid + ' blob ' + e.size,
      'The Git object changed.',
    );
    at = end + 1 + e.size;
    assert(data[at] === 10, 'Truncated Git object.');
    return data.subarray(end + 1, at++);
  });
}
export function prepareBuild(
  repo: Repo,
  base: Base,
  project: string,
  entries: Map<string, Entry>,
  delta: Map<string, string | null>,
  checks: Check,
): Build {
  verifyRepo(repo);
  const dir = mkdtempSync(join(tmpdir(), 'friends-index-'));
  try {
    const index = join(dir, 'index');
    git(repo.root, ['read-tree', oid(base.parent)], undefined, index);
    const lines = [];
    for (const [path, text] of delta) {
      const mode = text === null ? '0' : (entries.get(path)?.mode ?? '100644');
      assert(!path.includes('\0') && ['0', '100644', '100755'].includes(mode), 'Unexpected file mode.');
      const id =
        text === null
          ? '0'.repeat(base.parent.length)
          : oid(git(repo.root, ['hash-object', '-w', '--stdin'], text).toString().trim());
      lines.push(mode + ' ' + id + '\t' + path + '\0');
    }
    git(repo.root, ['update-index', '--add', '-z', '--index-info'], lines.join(''), index);
    const tree = oid(git(repo.root, ['write-tree'], undefined, index).toString().trim());
    const commit = oid(
      git(
        repo.root,
        ['commit-tree', tree, '-p', base.parent],
        'Implement requested changes in ' + delta.size + ' file' + (delta.size === 1 ? '' : 's') + '\n',
      )
        .toString()
        .trim(),
    );
    const paths = git(repo.root, [
      'diff-tree',
      '--no-commit-id',
      '--name-only',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      '-r',
      '-z',
      base.parent,
      commit,
    ])
      .toString()
      .split('\0')
      .filter(Boolean);
    assert(
      paths.length === delta.size && paths.every((p) => delta.has(p)),
      'The prepared files changed unexpectedly.',
    );
    return { ...base, project, commit, paths, at: Date.now(), checks, phase: 'proposed' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
export function buildDiff(repo: Repo, b: Build) {
  verifyRepo(repo);
  const raw = git(repo.root, [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--no-color',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--unified=3',
    '--no-relative',
    oid(b.parent),
    oid(b.commit),
    '--',
  ]).toString();
  return raw.length > 180_000 ? raw.slice(0, 180_000) + '\n… Open the branch for the complete diff.' : raw;
}
export function verifyPublished(repo: Repo, b: Build) {
  verifyRepo(repo);
  return tip(repo, b.branch, true) === b.commit;
}
export function publishBuild(repo: Repo, b: Build) {
  verifyRepo(repo);
  assert(
    /^codex\/friends-[a-f0-9]{8}$/.test(b.branch) && b.branch !== repo.base && b.phase === 'prepared',
    'Invalid work branch.',
  );
  const ref = 'refs/heads/' + b.branch;
  const current = tip(repo, b.branch, true);
  assert(
    current === b.previous && (!current || current === b.parent),
    'Work branch changed. Start a fresh conversation.',
  );
  const worktrees = git(repo.root, ['worktree', 'list', '--porcelain', '-z']).toString().split('\0');
  assert(
    !worktrees.includes('branch ' + ref),
    'The work branch is checked out. Start a fresh conversation.',
  );
  const command = current
    ? 'update ' + ref + ' ' + oid(b.commit) + ' ' + oid(current)
    : 'create ' + ref + ' ' + oid(b.commit);
  // Both branches must still match when publishing. No checkout, push or merge.
  const verify = b.previous ? '' : 'verify refs/heads/' + repo.base + ' ' + oid(b.parent) + '\n';
  git(repo.root, ['update-ref', '--no-deref', '--stdin'], verify + command + '\n');
  assert(verifyPublished(repo, b), 'The Git branch could not be verified.');
}

// For the bundled, disposable tutorial. Never initialize an existing directory.
export function initializeSample(root: string, files: Record<string, string>) {
  mkdirSync(root, { mode: 0o700 });
  git(root, ['init', '--template=', '-q', '--initial-branch=main']);
  for (const [name, content] of Object.entries(files)) {
    assert(/^(?:src\/)?[a-zA-Z.]+$/.test(name) && !name.startsWith('.'), 'Invalid sample path.');
    mkdirSync(dirname(join(root, name)), { mode: 0o700, recursive: true });
    writeFileSync(join(root, name), content, { flag: 'wx', mode: 0o600 });
  }
  git(root, ['add', '--', ...Object.keys(files)]);
  git(root, ['commit', '-q', '-m', 'Create calendar helpers for the Agent Space playground']);
}
