import { sameProject } from '../src/project-name.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Data } from './common.tsx';
// The app transfers a random capability over a local pipe, then clears it from navigation.
const hash = new URLSearchParams(location.hash.slice(1));
let session = hash.get('window') || sessionStorage.getItem('friends') || '';
if (location.hash) history.replaceState(null, '', '/');
function headers() {
  return { 'Content-Type': 'application/json', 'X-Friends': '1', Authorization: 'Bearer ' + session };
}
export async function api(path: string, body: unknown = {}) {
  const r = await fetch('/' + path, { method: 'POST', headers: headers(), body: JSON.stringify(body) });
  const value = await r.json();
  if (!r.ok) {
    if (r.status === 401) {
      session = '';
      sessionStorage.removeItem('friends');
    }
    throw Error(value.error || 'Check your connection.');
  }
  return value;
}
export function useDevice() {
  const [data, set] = useState<Data>();
  const [problem, error] = useState('');
  const [attempt, attempted] = useState(0);
  const [waiting, wait] = useState(false);
  const counter = useRef(0);
  const refresh = useCallback(async () => {
    const n = ++counter.current;
    const d = await api('view');
    if (counter.current === n) {
      set(d);
      error('');
    }
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    let timer: number | undefined;
    async function start() {
      try {
        if (!session) {
          wait(true);
          session = (await api('login')).session;
        }
        sessionStorage.setItem('friends', session);
        wait(false);
        await refresh();
        const s = await fetch('/stream', {
          method: 'POST',
          headers: headers(),
          body: '{}',
          signal: abort.signal,
        });
        if (!s.ok || !s.body) throw Error('Could not subscribe to updates.');
        const reader = s.body.getReader();
        while (!abort.signal.aborted) {
          const { done } = await reader.read();
          if (done) throw Error('Reconnecting…');
          await refresh();
        }
      } catch (e: any) {
        if (abort.signal.aborted) return;
        wait(false);
        error(e.message || 'Reconnecting…');
        if (session) timer = window.setTimeout(() => attempted((n) => n + 1), 2200);
      }
    }
    void start();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [attempt, refresh]);
  const act = useCallback(
    async ({ review, ...action }: Record<string, unknown>) => {
      const task =
        action.op === 'approve' ? data?.lanes[String(action.lane)]?.tasks[String(action.task)] : undefined;
      const binding = task
        ? (Object.values(data?.projects ?? {}).find((p) => sameProject(p.name, task.request.project))
            ?.version ?? '')
        : undefined;
      const v = await api('act', { device: data?.me, binding, action, review });
      await refresh();
      return v;
    },
    [data, refresh],
  );
  return { data, problem, waiting, act, refresh, retry: () => attempted((n) => n + 1) };
}
