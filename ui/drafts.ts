import { useMemo, useSyncExternalStore } from 'react';
import type { Data } from './common.tsx';

// Each window keeps its own scratch text. Never persist it to a device,
// include it in an agent's context, or offer it to another audience.
type Draft = { body: string; submission?: string };
const drafts = new Map<string, Draft>();
const subs = new Map<string, Set<() => void>>();
function change(key: string, value?: Draft) {
  if (value) drafts.set(key, value);
  else drafts.delete(key);
  if (typeof document !== 'undefined')
    document.documentElement.toggleAttribute(
      'data-has-drafts',
      [...drafts.values()].some((d) => !!d.body.trim()),
    );
  for (const render of subs.get(key) ?? []) render();
}
function listen(key: string, render: () => void) {
  if (!subs.has(key)) subs.set(key, new Set());
  subs.get(key)!.add(render);
  return () => {
    const list = subs.get(key);
    list?.delete(render);
    if (!list?.size) subs.delete(key);
  };
}
export function useDraft<T extends Draft>(d: Data, slot: string, create: () => T) {
  const key = d.me + ':' + slot;
  const initial = useMemo(create, [key]);
  const value = useSyncExternalStore(
    (fn) => listen(key, fn),
    () => (drafts.get(key) as T) ?? initial,
  );
  function setter<K extends keyof T>(field: K) {
    return (next: T[K]) => change(key, { ...(drafts.get(key) ?? initial), [field]: next });
  }
  function clear() {
    // If the user continued typing while a submission was in flight, a
    // finished send may clear only the submitted version, never their new work.
    const latest = drafts.get(key);
    if (latest && latest !== value) {
      if (latest.submission && latest.submission === value.submission)
        change(key, { ...latest, submission: crypto.randomUUID() });
      return;
    }
    change(key);
    if (initial.submission) initial.submission = crypto.randomUUID();
  }
  return { value, setter, clear, dirty: drafts.has(key) };
}
export function useHasDraft(d: Data, lane: string) {
  const key = d.me + ':' + lane;
  return useSyncExternalStore(
    (fn) => listen(key, fn),
    () => !!drafts.get(key)?.body.trim(),
  );
}
export function discardResolved(d: Data) {
  for (const key of drafts.keys()) {
    const [me, lane, task, kind, who, seq] = key.split(':');
    if (me !== d.me || lane === 'new') continue;
    const l = d.lanes[lane];
    if (!l || l.closed) {
      change(key);
      continue;
    }
    if (!task) continue;
    const p = l.tasks[task]?.progress[who];
    if (
      !p ||
      p.seq !== Number(seq) ||
      !['waiting', 'review', 'question'].includes(p.state) ||
      (kind === 'review' && p.state !== 'review')
    )
      change(key);
  }
}
export function useReply(
  d: Data,
  lane: string,
  task: string,
  kind: 'manual' | 'review' | 'answer' | 'private',
  initial = '',
  who = d.me,
) {
  const seq = d.lanes[lane].tasks[task].progress[who].seq;
  const { value, setter, clear, dirty } = useDraft(d, [lane, task, kind, who, seq].join(':'), () => ({
    body: initial,
  }));
  return { body: value.body, set: setter('body'), clear, dirty };
}
