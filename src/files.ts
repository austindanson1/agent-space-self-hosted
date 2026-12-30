import {
  openSync,
  fchmodSync,
  fstatSync,
  readFileSync,
  writeFileSync,
  closeSync,
  realpathSync,
  lstatSync,
  statSync,
  constants,
  fsyncSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, join, isAbsolute, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assert, looksPrivate } from './protocol.ts';
import type { Source, Proposal } from './model.ts';

const max = 64 * 1024;
function parent(path: string) {
  const dir = dirname(path);
  const stat = statSync(dir, { bigint: true });
  assert(realpathSync(dir) === dir && stat.isDirectory(), 'The project folder moved.');
  return { parentDev: String(stat.dev), parentIno: String(stat.ino) };
}
function validate(src: Source) {
  const p = parent(src.path);
  assert(p.parentDev === src.parentDev && p.parentIno === src.parentIno, 'The approved folder changed.');
}
// These files can direct future tools or start code automatically. Even an
// explicit project selection is not permission to rewrite local policy.
export function checkEditPath(file: string) {
  assert(
    !/^(?:agents(?:\.override)?\.md|claude\.md|gemini\.md|skill\.md|package\.json|package-lock\.json|deno\.json|pyproject\.toml|cargo\.toml|build\.rs|setup\.py|(?:.*\.)?config\.(?:[cm]?js|ts))$/i.test(
      basename(file),
    ) && !/(?:^|[\\/])(?:LaunchAgents|LaunchDaemons|Startup|hooks)(?:[\\/]|$)/i.test(file),
    'Choose a project document or source file outside startup and tool settings.',
  );
}
export function bindFile(path: string): Source {
  assert(isAbsolute(path) && !path.includes('\0'), 'Choose a file by its absolute path.');
  const original = resolve(path);
  assert(!lstatSync(original).isSymbolicLink(), 'Choose the original file, not a link.');
  const file = realpathSync(original);
  assert(
    !file
      .split(/[\\/]/)
      .some(
        (s) =>
          s.startsWith('.') ||
          /^(?:node_modules|credentials|keychains?|secrets?|Agent Space|Agent Space Self Hosted|agent-space-self-hosted|agent-space-local|Codex Friends|codex-friends-local|\.ssh|\.git)$/i.test(
            s,
          ),
      ),
    'Choose a regular project file outside hidden or sensitive folders.',
  );
  assert(
    !/(?:auth|secret|token|passwor[d]|credential|keychain|\.pem|\.p12|\.key|\.env)/i.test(basename(file)),
    'Choose a non-sensitive project file.',
  );
  assert(
    /\.(txt|mdx?|rst|csv|tsv|json|ya?ml|toml|js|jsx|ts|tsx|mjs|css|html|swift|rs|go|java|py|rb|kt|c|cc|cpp|h|cs|sql|vue|svelte)$/i.test(
      file,
    ),
    'Choose a supported text, document or source code file.',
  );
  const res = { path: file, label: basename(file), ...parent(file) };
  readFile(res);
  return res;
}
function opened(src: Source) {
  validate(src);
  const fd = openSync(src.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    assert(
      stat.isFile() && stat.nlink === 1 && stat.size <= max,
      'Choose a single regular file of at most 64 KiB.',
    );
    const raw = readFileSync(fd);
    assert(raw.length <= max && !raw.includes(0), 'Unsupported project file.');
    const content = raw.toString('utf8');
    assert(Buffer.from(content).equals(raw), 'Choose a UTF-8 file.');
    assert(
      !looksPrivate(content),
      'This file might hold sensitive data. Provide a sanitized project file.',
    );
    return { content, stat };
  } finally {
    closeSync(fd);
  }
}
export function readFile(src: Source) {
  return opened(src).content;
}
export function revise(body: string, edit: NonNullable<Proposal['edit']>) {
  assert(
    typeof edit.find === 'string' && typeof edit.replace === 'string' && edit.find.length > 0,
    'The agent needs a specific passage to edit.',
  );
  const first = body.indexOf(edit.find);
  assert(
    first >= 0 && body.indexOf(edit.find, first + 1) === -1,
    'The selected passage was missing or ambiguous. No edit was made.',
  );
  const next = body.slice(0, first) + edit.replace + body.slice(first + edit.find.length);
  assert(
    body !== next &&
      next.trim() &&
      Buffer.byteLength(next) <= max &&
      Buffer.byteLength(edit.replace) <= 24576 &&
      !next.includes('\0') &&
      !looksPrivate(next),
    'Unsafe, empty or oversized edit. No change was made.',
  );
  return next;
}
export function applyFile(src: Source, old: string, next: string) {
  const { stat, content } = opened(src);
  assert(content === old, 'The file changed. Your newer work was preserved.');
  assert(stat.mode & 0o200, 'The file is read-only.');
  if (process.getuid) assert(stat.uid === process.getuid(), 'The file has another owner.');
  const tmp = join(dirname(src.path), '.friends-' + randomUUID());
  const fd = openSync(tmp, 'wx', 0o600);
  let moved = false;
  try {
    try {
      writeFileSync(fd, next, 'utf8');
      fchmodSync(fd, stat.mode & 0o777);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const current = opened(src);
    assert(
      current.content === old && current.stat.ino === stat.ino && current.stat.dev === stat.dev,
      'The file changed. Your newer work was preserved.',
    );
    renameSync(tmp, src.path);
    moved = true;
    assert(readFile(src) === next, 'The saved change needs verification.');
  } finally {
    if (!moved)
      try {
        unlinkSync(tmp);
      } catch {}
  }
}
