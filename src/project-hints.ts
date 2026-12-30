import { lstat, opendir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, normalize, parse, sep } from 'node:path';
import type { Project } from './model.ts';
import { sameProject } from './project-name.ts';

// A suggestion is never a cwd or a grant. Use only local folders trusted by
// the receiver in Codex. Never resolve a path supplied by a coworker.
const workspace = /^(code|repos|repositories|projects|dev|developer|workspace|workspaces|src)$/i;
const generic = new Set(
  'please could would using start find where latest project sample repository workspace check local build tests version simulator phone iphone macos application review demo share review private codex folder agent source open first current working that with from this have like will what need their about local repository client ready test help which would want your work software tool package readme data docs personal website'.split(
    ' ',
  ),
);
const clean = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]/gu, '');
const words = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && w.length <= 60 && !generic.has(w));
// A repository name (including owner/name) can be useful. A path supplied
// by a coworker must never be resolved or used to choose a working directory.
const description = (s: string) =>
  s.replace(/(?:^|[\s\x60"'(<])(?:~?[\\/]|\.\.?[\\/]|[A-Za-z]:[\\/])\S+/gu, ' ');
// Prefer the repo part of a qualified name to similarly named checkouts or
// an unrelated checkout named after the organization. Never follow the URL.
function repositories(text: string) {
  const repos = new Map<string, string>();
  for (const [, owner, raw] of text.matchAll(
    /(?:^|[\s\x60"'(<])(?:https:\/\/github\.com\/)?([\w-]+)\/([\w.-]+)(?=$|[\s\x60"'),:;>?!#])/giu,
  )) {
    const name = raw.replace(/\.$/, '').replace(/\.git$/i, '');
    if (name && !name.startsWith('.')) repos.set((owner + '/' + name).toLowerCase(), clean(name));
  }
  return repos;
}
export function mentionsRepository(text: string, repository: string) {
  return repositories(description(text)).has(repository.toLowerCase());
}
// A local link was chosen in Agent Space. Respect an explicit refusal from
// Codex too, including for a checkout inside an untrusted development folder.
export function allowedHint(config: unknown, path: string) {
  if (!config || typeof config !== 'object') return true;
  for (const [folder, settings] of Object.entries(config)) {
    if (!isAbsolute(folder) || settings?.trust_level !== 'untrusted') continue;
    const root = normalize(folder).replace(/[\\/]+$/, '');
    if (path === root || path.startsWith(root + sep)) return false;
  }
  return true;
}

// Only direct sessions can use this convenience. Scoped grant matching
// always uses the exact explicit project field and the original version.
export function linkedCheckout(
  projects: Project[],
  input: { project: string; task: string; clarification?: string },
) {
  const exact = projects.find((p) => sameProject(p.name, input.project));
  if (exact) return exact.repo;
  const clarified = repositories(description(input.clarification ?? ''));
  const original = repositories(description(input.task));
  const refs = clarified.size ? clarified : original;
  if (refs.size > 1) return;
  const named = clean(input.project);
  const slug = [...refs.values()][0];
  if (!slug && !named) return;
  const matches = projects.filter((p) => {
    if (!p.repo) return false;
    const keys = [clean(p.name), clean(basename(p.repo.root))];
    if (slug && !keys.includes(slug)) return false;
    return !named || keys.includes(named);
  });
  return matches.length === 1 ? matches[0].repo : undefined;
}
const markers = [
  '.git',
  'package.json',
  'pyproject.toml',
  'Cargo.toml',
  'go.mod',
  'Package.swift',
  'README.md',
];
async function project(path: string) {
  // Avoid symlinks, stale trusted entries and filesystem roots.
  try {
    if ((await realpath(path)) !== path || !(await lstat(path)).isDirectory()) return false;
    for (const name of markers) {
      if (
        await lstat(join(path, name)).then(
          (x) => !x.isSymbolicLink(),
          () => false,
        )
      )
        return true;
    }
  } catch {}
  return false;
}
export async function findProjects(
  config: unknown,
  input: {
    project: string;
    task: string;
    clarification?: string;
    ownerHint?: string;
    ownerName?: string;
    sender?: string;
  },
  mode: 'exact' | 'ranked' = 'ranked',
) {
  if (!config || typeof config !== 'object') return [];
  const trusted = new Set<string>(),
    blocked = new Set<string>();
  for (const [folder, settings] of Object.entries(config)) {
    if (!isAbsolute(folder) || folder.length > 1024 || typeof settings !== 'object' || !settings) continue;
    const path = normalize(folder).replace(/[\\/]+$/, '');
    if (!path || path === homedir() || path === parse(folder).root || /[\\/]\./.test(path)) continue;
    if (settings.trust_level === 'trusted') trusted.add(path);
    else blocked.add(path);
  }
  // Conversation titles and earlier messages can be about a different project.
  const answer = description(input.clarification ?? '');
  const task = description(input.task);
  const brief = [input.ownerHint, answer, input.project, task].filter(Boolean).join(' ');
  const people = new Set(words([input.ownerName, input.sender].join(' ')));
  const terms = words(brief)
    .filter((w) => !people.has(w))
    .slice(0, 80);
  const corrections = repositories(answer),
    originals = repositories(task),
    corrected = new Set(corrections.values()),
    original = new Set(originals.values()),
    exactAnswer = clean(answer),
    clarified = new Set(answer.split(/[^\p{L}\p{N}_.-]+/u).map(clean)),
    shown = clean(brief),
    hint = clean(input.ownerHint || input.project);
  // Without explicit unrestricted local settings, consider only a single
  // exact identifier in a trusted root. No fuzzy search on a fresh profile.
  const references = corrections.size ? corrections : originals;
  const target = clean(
    input.ownerHint || (corrected.size ? [...corrected][0] : input.project || [...original][0] || ''),
  );
  if (
    mode === 'exact' &&
    (!target ||
      target.length < 3 ||
      references.size > 1 ||
      (!input.ownerHint && !corrected.size && hint && original.size && !original.has(hint)))
  )
    return [];
  // Never substitute a similarly named checkout when the exact match was refused.
  if (
    [...blocked].some((p) => {
      const key = clean(basename(p));
      return key.length > 3 && (key === hint || shown.includes(key));
    })
  )
    return [];
  const partial =
    !!hint ||
    /\b(app|game|project|repo|repository|inspect|test|build|demo|launch|run|simulate|code|tests|simulator|review|fix|feature|check)\b/i.test(
      brief,
    );
  if (!terms.length && !hint && !corrected.size && !original.size) return [];
  // Prefer an exact local selection, then an explicit correction and a
  // qualified repo name. An incidental word cannot displace a named repo.
  function score(name: string) {
    if (name.startsWith('.') || !name || name.length > 120 || /[\x00-\x1f]/.test(name)) return 0;
    const key = clean(name);
    if (key.length < 3 || generic.has(key)) return 0;
    if (mode === 'exact') return key === target ? 1 : 0;
    if (input.ownerHint && key === hint) return 9;
    if (corrected.has(key) || (key.length >= 4 && key === exactAnswer)) return 8;
    if (original.has(key)) return 7;
    if (key.length >= 4 && clarified.has(key)) return 6;
    if (key === hint) return 5;
    if (key.length >= 4 && shown.includes(key)) return 4;
    if (!partial) return 0;
    if (terms.some((w) => key.startsWith(w))) return 3;
    if (words(name).some((w) => terms.includes(w))) return 2;
    return 0;
  }
  const options = new Map<string, number>();
  function consider(path: string) {
    const name = basename(path);
    if (blocked.has(path) || workspace.test(name)) return;
    const rank = score(name);
    if (rank && allowedHint(config, path)) options.set(path, rank);
  }
  for (const path of trusted) consider(path);
  // Only inspect one level of an explicitly trusted development folder.
  // No file contents, transcript data, personal folders or recursive search.
  const parents = [...trusted].filter((p) => workspace.test(basename(p))).slice(0, 8);
  for (const root of parents) {
    try {
      if (!allowedHint(config, root) || (await realpath(root)) !== root) continue;
      let count = 0;
      for await (const entry of await opendir(root)) {
        if (++count > 512) break;
        if (entry.isDirectory() && !entry.name.startsWith('.')) consider(join(root, entry.name));
      }
    } catch {
      /* Stale or unavailable roots have no effect on a run. */
    }
  }
  if (mode === 'exact' && options.size !== 1) return [];
  const ranked = [...options.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)
    .slice(0, 10);
  const valid = await Promise.all(
    ranked.map(async ([path, rank]) => ((await project(path)) ? { path, rank } : undefined)),
  );
  const top = valid.find(Boolean);
  return top ? valid.flatMap((c) => (c?.rank === top.rank ? [c.path] : [])).slice(0, 3) : [];
}
