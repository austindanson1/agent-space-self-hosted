import { useState, useEffect } from 'react';
import {
  FolderOpen,
  GitBranch,
  Terminal,
  Copy,
  CheckCircle2,
  ChevronDown,
  FileCode2,
  CircleDashed,
} from 'lucide-react';
import { useApp, IconBtn, RunButton } from './common.tsx';
import type { Task } from '../src/model.ts';

export function PathChoice({
  label,
  path,
  set,
}: {
  label: string;
  path: string;
  set: (s: string) => void;
}) {
  const { d } = useApp();
  const [choosing, pick] = useState(false);
  const folder = label === 'Git folder';
  useEffect(() => {
    function receive(e: Event) {
      const { op, field, value } = (e as CustomEvent).detail;
      if (op === 'selected' && field === label) {
        pick(false);
        if (value) set(value);
      }
    }
    window.addEventListener('friends', receive);
    return () => window.removeEventListener('friends', receive);
  }, [label, set]);
  return (
    <label>
      {label}
      <span className="input-wrap">
        <input
          placeholder={folder ? '/path/to/project' : '/path/to/project/file'}
          maxLength={1024}
          value={path}
          onChange={(e) => set(e.target.value)}
        />
        {d.native && (
          <IconBtn
            label={'Choose ' + label.toLowerCase()}
            disabled={choosing}
            onClick={() => {
              pick(true);
              (window as any).webkit.messageHandlers.friends.postMessage({ op: 'choose', field: label });
            }}
          >
            <FolderOpen />
          </IconBtn>
        )}
      </span>
    </label>
  );
}
export function useFolder(name = '') {
  const [folder, choose] = useState('');
  const [custom, rename] = useState<string | undefined>(name || undefined);
  const title =
    custom ??
    folder
      .trim()
      .replace(/\/+$/, '')
      .split('/')
      .at(-1)
      ?.replace(/[^\p{L}\p{N} _.'()-]/gu, '')
      .slice(0, 48) ??
    '';
  return { folder, choose, title, rename };
}
export function ProjectFields({ git, state }: { git: boolean; state: ReturnType<typeof useFolder> }) {
  const { folder, choose, title, rename } = state;
  return (
    <>
      {git && <PathChoice label="Git folder" path={folder} set={choose} />}
      <label>
        Project name
        <input
          required
          maxLength={48}
          value={title}
          placeholder="Kite"
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      {git && (
        <div className="repo-explain">
          <GitBranch />
          <div>
            <strong>Work on a separate branch</strong>
            <p>Uses committed source from the branch you connect. Your working files stay untouched.</p>
          </div>
        </div>
      )}
    </>
  );
}
export function Commands({ t }: { t: Task }) {
  if (!t.commands?.length) return null;
  return (
    <details className="project-commands">
      <summary>
        <Terminal />
        <span>{t.commands.length === 1 ? '1 command' : t.commands.length + ' commands'}</span>
        <ChevronDown />
      </summary>
      <ol>
        {t.commands.map((c, i) => (
          <li key={i}>
            {c.mac && (
              <small>
                Project Mac · {c.mac === 'check' ? 'Check' : c.mac === 'screen' ? 'Screen' : 'Shell'}
              </small>
            )}
            <code>{c.command}</code>
            <span className={c.exit === 0 && !c.reason ? 'passed' : 'failed'}>
              {c.reason ??
                (c.screen
                  ? c.screen.device + ' · ' + c.screen.completed + '/' + c.screen.total + ' passed'
                  : c.exit === null
                    ? 'Stopped'
                    : 'Exit ' + c.exit)}{' '}
              · {(c.duration / 1000).toFixed(1)}s
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}

export function BranchCard({ t, lane }: { t: Task; lane: string }) {
  const { act, d, notify } = useApp();
  const [diff, set] = useState<string>();
  const [show, expand] = useState(false);
  const b = t.build;
  if (!b) return null;
  const saved = b.phase === 'saved';
  const checked = b.checks.state === 'passed';
  const canOpen = !!d.projects[b.project]?.repo && ['proposed', 'saved'].includes(b.phase);
  const heading = saved ? 'Branch saved' : b.phase === 'proposed' ? 'Proposed branch' : 'Check branch';
  return (
    <section className="branch-card" aria-label={heading}>
      <div className="branch-line">
        <span className="git-icon">
          <GitBranch />
        </span>
        <div className="grow">
          <strong>
            {t.request.project} · {heading}
          </strong>
          <code>{b.branch}</code>
        </div>
        {saved && (
          <IconBtn
            label="Copy branch name"
            onClick={async () => {
              try {
                if (d.native)
                  (window as any).webkit.messageHandlers.friends.postMessage({
                    op: 'copy',
                    value: b.branch,
                  });
                else await navigator.clipboard.writeText(b.branch);
                notify('Branch name copied');
              } catch {
                notify('Select and copy the branch name.');
              }
            }}
          >
            <Copy />
          </IconBtn>
        )}
      </div>
      <div className="branch-info">
        <span className={'check-state ' + b.checks.state}>
          {checked ? <CheckCircle2 /> : <CircleDashed />}
          {b.checks.label}
        </span>
        <RunButton
          className="link"
          run={async () => {
            if (!show && diff === undefined && canOpen) {
              const result = await act({ op: 'buildDiff', lane, task: t.id });
              set(result.diff);
            }
            expand(!show);
          }}
        >
          <FileCode2 />
          {show ? 'Hide changes' : b.paths.length + (b.paths.length === 1 ? ' file' : ' files')}
          <ChevronDown className={show ? 'expanded' : ''} />
        </RunButton>
      </div>
      {t.patchDelivery && (
        <div className="diff-shared">
          {t.patchDelivery === 'attached' ? 'Diff shared' : 'Diff kept local'}
        </div>
      )}
      <Commands t={t} />
      {show && (
        <div className="branch-diff">
          {diff !== undefined && canOpen ? (
            <PatchText diff={diff} />
          ) : (
            b.paths.map((p) => <code key={p}>{p}</code>)
          )}
        </div>
      )}
    </section>
  );
}

function PatchText({ diff }: { diff: string }) {
  return (
    <pre>
      {diff.split('\n').map((line, i) => (
        <span
          key={i}
          className={
            line.startsWith('+')
              ? 'addition'
              : line.startsWith('-')
                ? 'removal'
                : line.startsWith('diff --git')
                  ? 'patch-file'
                  : line.startsWith('@@')
                    ? 'range'
                    : ''
          }
        >
          {line + '\n'}
        </span>
      ))}
    </pre>
  );
}
export function ReceivedPatch({ patch }: { patch: NonNullable<Task['patch']> }) {
  const lines = patch.diff.split('\n');
  const count = (prefix: string) =>
    lines.filter((l) => l.startsWith(prefix) && !l.startsWith(prefix.repeat(3) + ' ')).length;
  return (
    <details
      className="branch-card shared-diff"
      open={document.documentElement.dataset.capture === 'handoff' || undefined}
    >
      <summary>
        <FileCode2 /> Code changes <span className="added">+{count('+')}</span>
        <span className="deleted">−{count('-')}</span>
        <ChevronDown />
      </summary>
      <div className="branch-diff" role="region" tabIndex={0} aria-label="Received code diff">
        <PatchText diff={patch.diff} />
      </div>
    </details>
  );
}
