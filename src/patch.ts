// Shared changes are inert text. There is no write, apply or execute operation
// in this module or in the requesting agent's bridge.
import { looksPrivate } from './protocol.ts';
import { needsSharingReview } from './disclosure.ts';
import { parsePatch } from 'diff';

export function shareablePaths(diff: string): string[] | undefined {
  if (
    !diff.startsWith('diff --git a/') ||
    !diff.endsWith('\n') ||
    Buffer.byteLength(diff) > 24000 ||
    Buffer.byteLength(JSON.stringify(JSON.stringify(diff))) > 40000 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069\u200b-\u200f\ufeff]/u.test(
      diff,
    ) ||
    /^(?:Binary files |GIT binary patch|rename |copy |(?:new|old|deleted).*mode (?!10064[45]|100755))/m.test(
      diff,
    ) ||
    /\/(?:Users|Volumes|home)\//.test(diff) ||
    looksPrivate(diff) ||
    needsSharingReview(diff)
  )
    return;
  try {
    const patches = parsePatch(diff);
    if (!patches.length || patches.length > 80 || patches.length !== diff.split(/^diff --git /m).length - 1)
      return;
    const paths = new Set<string>();
    for (const change of patches) {
      const from = change.oldFileName;
      const to = change.newFileName;
      if (
        !from ||
        !to ||
        !change.hunks.length ||
        (from !== '/dev/null' && !from.startsWith('a/')) ||
        (to !== '/dev/null' && !to.startsWith('b/'))
      )
        return;
      const path = (from === '/dev/null' ? to : from).slice(2);
      if (
        (to !== '/dev/null' && to.slice(2) !== path) ||
        paths.has(path) ||
        path.length > 380 ||
        !path
          .split('/')
          .every(
            (p) =>
              p && !p.startsWith('.') && p.trim() === p && p !== 'node_modules' && !/[\\:\p{C}]/u.test(p),
          )
      )
        return;
      if (!diff.includes('diff --git a/' + path + ' b/' + path + '\n')) return;
      paths.add(path);
    }
    return [...paths];
  } catch {
    return;
  }
}
