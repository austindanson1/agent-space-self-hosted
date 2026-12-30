import type { State, Task, Lane } from './model.ts';

type Device = Pick<State, 'me'> & { replying?: string[] };
export const askingAgent = (d: Device, l: Lane, t: Task, who: string) =>
  t.from === d.me &&
  t.progress[who]?.state === 'question' &&
  d.replying?.includes([l.spec.id, t.id, who, t.progress[who].seq].join(':'));

export const taskNeeds = (d: Device, t: Task, l: Lane) =>
  !t.cancelled &&
  (['waiting', 'review'].includes(t.progress[d.me]?.state) ||
    (t.from === d.me &&
      Object.entries(t.progress).some(([who, p]) => p.state === 'question' && !askingAgent(d, l, t, who))));

export const needs = (d: Device, l: Lane) =>
  !l.closed && Object.values(l.tasks).some((t) => taskNeeds(d, t, l));

// Count decisions, not activity. Several requests in one conversation are one interruption.
// An observer can read a busy group later without being called back to the app.
type Surface = Device &
  Pick<State, 'lanes' | 'paused' | 'badges'> & {
    demo: boolean;
    pending: { side: string; expires: number }[];
  };
export function attention(d: Surface, now = Date.now()) {
  const reviews = Object.values(d.lanes).filter((l) => !l.archived && needs(d, l)).length;
  const invites = d.pending.filter((p) => p.side === 'incoming' && p.expires > now).length;
  const count = reviews + invites;
  return { reviews, invites, count, badge: d.badges === false || d.paused || d.demo ? 0 : count };
}
