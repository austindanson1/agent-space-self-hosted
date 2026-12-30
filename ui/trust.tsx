import { sameProject } from '../src/project-name.ts';
import { useState } from 'react';
import { ProjectFields, useFolder } from './project.tsx';
import {
  GitBranch,
  Monitor,
  Smartphone,
  Terminal,
  FolderPlus,
  ChevronRight,
  Check,
  Infinity as Infinite,
  LockKeyhole,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import {
  Sheet,
  RunButton,
  Form,
  first,
  person,
  shortKey,
  useApp,
  type Dialog,
  type Data,
} from './common.tsx';
import { Orbit } from './orbit.tsx';
import { SeparateProfile } from './connection.tsx';

export function TrustControl({ id }: { id: string }) {
  const { d, modal, act, notify } = useApp();
  const rule = Object.values(d.trust).find((r) => r.by === id);
  const projectCount = rule?.versions.length ?? 0;
  return (
    <div className={'trust-control ' + (rule ? 'on' : '')}>
      <button
        className="trust-open"
        type="button"
        onClick={() => modal({ kind: 'full', key: id, fromFriend: true })}
      >
        <span className="power">
          <Zap />
        </span>
        <span className="grow">
          <strong>
            {rule && !rule.direct ? 'Custom access' : 'Full access'}
            {rule ? ' on' : ''}
          </strong>
          <small>
            {rule
              ? (rule.unlimited
                  ? 'Unlimited runs'
                  : Math.min(d.contacts[id].limit, rule.limits.weekly) + ' runs a week') +
                ((rule.accountCount ?? 0) > 1 ? ' · ' + rule.accountCount + ' accounts' : '') +
                (rule.direct
                  ? rule.workFolder
                    ? ' · Builds on'
                    : ' · My Codex'
                  : projectCount
                    ? ' · ' + projectCount + (projectCount === 1 ? ' project' : ' projects')
                    : ' · No files')
              : 'Run private requests automatically'}
          </small>
        </span>
        {!rule && <ChevronRight />}
      </button>
      {rule && (
        <RunButton
          className="quiet end-access"
          run={async () => {
            await act({ op: 'revokeFull', key: id, record: rule.id });
            notify('Automatic access off');
          }}
        >
          Turn off
        </RunButton>
      )}
    </div>
  );
}

type FullDialog = Extract<Dialog, { kind: 'full' }>;

// Editing permissions must not reapply defaults that changed since approval.
// Use the latest saved rule, including any weekly edit made in Friend access.
function accessLimits(d: Data, key: string, previousId?: string) {
  const rule = previousId && d.trust[previousId];
  const weekly = d.contacts[key].limit;
  if (!rule) return { ...d.limits, weekly };
  return {
    ...rule.limits,
    weekly: rule.unlimited ? weekly : Math.min(weekly, rule.limits.weekly),
  };
}
export function FullAccess({ q }: { q: FullDialog }) {
  const { d, act, modal, notify, connection: c } = useApp();
  const [prior] = useState(() => Object.values(d.trust).find((r) => r.by === q.key));
  const [custom, customize] = useState(!!prior && !prior.direct);
  const [unlimited, setUnlimited] = useState(prior?.unlimited ?? false);
  const [workFolder, setWorkFolder] = useState(!!prior?.workFolder);
  const count = prior?.accountCount ?? 1;
  const [keepAccounts, setKeepAccounts] = useState(count > 1);
  const canBuild = c.status?.signedIn && c.status.workspaceAvailable;
  const contact = d.contacts[q.key];
  const current = Object.values(d.trust).find((r) => r.by === q.key);
  const who = first(person(d, q.key));
  const close = () => modal(q.fromFriend ? { kind: 'friend', key: q.key } : undefined);
  if (!d.canUseCodex || custom)
    return <CustomAccess q={q} direct={d.canUseCodex ? () => customize(false) : undefined} />;
  if (
    !contact ||
    contact.blocked ||
    current?.id !== prior?.id ||
    current?.accountCount !== prior?.accountCount ||
    (q.cause && d.lanes[q.cause.lane]?.tasks[q.cause.task]?.progress[d.me]?.state !== 'waiting')
  )
    return (
      <Sheet title="Access changed">
        <p>Reopen this friend to see current access.</p>
      </Sheet>
    );
  const limits = accessLimits(d, q.key, prior?.id);
  return (
    <Sheet title="Full access" close={close}>
      <Form
        className="access-form form"
        onSubmit={async () => {
          await act({
            op: 'full',
            key: q.key,
            direct: true,
            ...(prior?.direct && { keepAccounts, expectedAccountCount: count }),
            workFolder: workFolder || undefined,
            versions: [],
            unlimited,
            limits,
            expected: prior?.id,
            cause: q.cause,
          });
          notify('Full access on for ' + who);
          modal();
        }}
      >
        <div className="trust-head">
          <div className="trust-art">
            <Orbit kind="seal" />
          </div>
          <div>
            <strong>{person(d, q.key)}</strong>
            <small>Verified device · {shortKey(q.key)}</small>
          </div>
        </div>
        <div className="direct-access">
          <h3>
            <Zap />
            {d.demo ? 'Simulate full access' : c.status?.hint ? 'Use ' + c.status.hint : 'Use my Codex'}
          </h3>
          <p className="permission-copy">
            {d.demo ? (
              'Practice uses scripted replies. It won’t edit files or run Codex.'
            ) : (
              <>Codex handles {who}’s private requests and replies automatically.</>
            )}
          </p>
          <p className="permission-copy">
            {d.demo
              ? 'In a real inbox, Codex can use private files, connected apps and the terminal.'
              : 'It can use private files, connected apps and the terminal.'}
          </p>
        </div>
        {prior?.direct && (count > 1 || c.status?.check === 'reviewAccess') && (
          <label className="run-toggle check">
            <Monitor />
            <span className="grow">
              <strong>Keep approved accounts</strong>
              <small>
                {keepAccounts
                  ? 'Share limits across current and saved sign-ins.'
                  : 'Keep only the current sign-in.'}
              </small>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label="Keep approved accounts"
              checked={keepAccounts}
              onChange={(e) => setKeepAccounts(e.target.checked)}
            />
          </label>
        )}
        {(canBuild || workFolder) && (
          <label className="run-toggle check">
            <Terminal />
            <span className="grow">
              <strong>Allow builds</strong>
              <small>
                {!canBuild
                  ? c.busy
                    ? 'Checking Codex…'
                    : 'Workspace writes unavailable. Turn off to save.'
                  : workFolder
                    ? 'Codex can write files in a work folder for all of ' + who + '’s private requests.'
                    : 'Let Codex write files and run tests in a work folder.'}
              </small>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label="Allow builds"
              checked={workFolder}
              onChange={(e) => setWorkFolder(e.target.checked)}
            />
          </label>
        )}
        {c.status?.signedIn && c.status.mode === 'read' && (
          <p className="hint">Codex is read-only. Builds and edits need write access.</p>
        )}
        {c.status && !c.status.signedIn && <p className="hint red">{c.receiverIssue}</p>}
        <label className="run-toggle check">
          <Infinite />
          <span className="grow">
            <strong>Unlimited runs</strong>
            <small>
              {unlimited
                ? 'Can use all your remaining Codex allowance.'
                : limits.weekly + ' per week · ' + limits.lane + ' per conversation'}
            </small>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-label="Unlimited runs"
            checked={unlimited}
            onChange={(e) => setUnlimited(e.target.checked)}
          />
        </label>
        <button type="button" className="optional-files" onClick={() => customize(true)}>
          Custom access
          <ChevronRight />
        </button>
        {prior && <p className="hint">Changes replace current access and stop pending work.</p>}
        {d.paused && <p className="hint">Resume your agent in Settings first.</p>}
        <div className="actions">
          <button type="button" className="quiet" onClick={close}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={d.paused || !!c.busy || (!d.demo && !c.status?.review) || (workFolder && !canBuild)}
          >
            <ShieldCheck />
            {prior?.direct ? 'Save access' : 'Allow ' + who}
          </button>
        </div>
      </Form>
    </Sheet>
  );
}

function CustomAccess({ q, direct }: { q: FullDialog; direct?: () => void }) {
  const { d, modal, act, notify, connection: c } = useApp();
  const id = q.key,
    contact = d.contacts[id],
    who = first(person(d, id));
  const task = q.cause ? d.lanes[q.cause.lane]?.tasks[q.cause.task] : undefined;
  const [prior] = useState(() => Object.values(d.trust).find((r) => r.by === id));
  const projects = Object.values(d.projects);
  const [adding, add] = useState(false);
  const folder = useFolder();
  const [connecting, connect] = useState(false);
  const [error, warn] = useState('');
  const requested =
    task && task.request.access !== 'chat'
      ? projects.find((p) => sameProject(p.name, task.request.project))
      : undefined;
  const [selected, set] = useState(
    () => new Set([...(prior?.versions ?? []), ...(requested ? [requested.version] : [])]),
  );
  const [editable, setEditable] = useState(
    () =>
      new Set([
        ...(prior?.editVersions ?? []),
        ...(requested && task?.request.access === 'edit' ? [requested.version] : []),
      ]),
  );
  function choose(version: string, kind: 'read' | 'edit', enabled: boolean) {
    const next = new Set(selected),
      write = new Set(editable);
    const project = projects.find((p) => p.version === version)!;
    if (enabled) {
      next.add(version);
      if (kind === 'edit') write.add(version);
    } else {
      write.delete(version);
      if (kind === 'read' || !project.source) next.delete(version);
    }
    set(next);
    setEditable(write);
  }
  const [terminals, setTerminals] = useState(() => new Set(prior?.terminalVersions ?? []));
  const [macs, setMacs] = useState(() => new Set(prior?.macVersions ?? []));
  const [phones, setPhones] = useState(() => new Set(prior?.simulatorVersions ?? []));
  const [patches, setPatches] = useState(() => new Set(prior?.patchVersions ?? []));
  const shell = terminals.size > 0;
  const [unlimited, toggle] = useState(prior?.unlimited ?? false);
  const replacing = Object.values(d.grants).some(
    (g) => g.by === id && g.audience.length === 2 && !g.revoked && g.scope !== 'once',
  );
  const close = () => modal(q.fromFriend ? { kind: 'friend', key: id } : undefined);
  const changed =
    Object.values(d.trust).find((r) => r.by === id)?.id !== prior?.id ||
    (q.cause && task?.progress[d.me]?.state !== 'waiting') ||
    Array.from(selected).some((version) => !Object.values(d.projects).some((p) => p.version === version));
  const files = projects.filter((p) => !p.repo);
  const repositories = projects.filter((p) => p.repo);
  const [showFiles, revealFiles] = useState(
    () => !repositories.length || files.some((p) => selected.has(p.version)),
  );
  if (!contact || contact.blocked || changed)
    return (
      <Sheet title="Access changed">
        <p>Reopen this friend to see the latest permissions.</p>
      </Sheet>
    );
  const limits = accessLimits(d, q.key, prior?.id);
  const needsSetup = !d.demo && !!c.status?.personal;
  const saveCode = projects.some(
    (p) => editable.has(p.version) && p.target && !/\.(md|txt)$/i.test(p.target.label),
  );
  const edits = projects.some((p) => editable.has(p.version) && p.target);
  const hasRepo = repositories.some((p) => selected.has(p.version));
  const builds = repositories.some((p) => editable.has(p.version));
  async function attach() {
    if (!folder.title.trim() || !folder.folder.trim() || connecting) return;
    connect(true);
    warn('');
    try {
      const result = await act({ op: 'project', name: folder.title.trim(), repo: folder.folder.trim() });
      set((prev) => new Set([...prev, result.version]));
      setEditable((prev) => new Set([...prev, result.version]));
      add(false);
      folder.choose('');
      folder.rename(undefined);
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Could not connect project.');
    } finally {
      connect(false);
    }
  }
  return (
    <Sheet title="Custom access" close={close}>
      <Form
        className="access-form form"
        onSubmit={async () => {
          if (adding) {
            await attach();
            return;
          }
          if (needsSetup || d.paused || connecting) return;
          await act({
            op: 'full',
            key: id,
            expected: prior?.id,
            versions: [...selected],
            editVersions: [...editable],
            terminalVersions: [...terminals],
            simulatorVersions: [...phones],
            macVersions: [...macs],
            patchVersions: [...patches].filter((v) => editable.has(v)),
            unlimited,
            limits,
            cause: q.cause,
          });
          if (!q.cause) notify('Custom access on for ' + who);
          modal();
        }}
      >
        <div className="trust-head">
          <div className="trust-art">
            <Orbit kind="seal" />
          </div>
          <div>
            <strong>{person(d, id)}</strong>
            <small>Verified device · {shortKey(id)}</small>
          </div>
        </div>
        {direct && (
          <button type="button" className="optional-files" onClick={direct}>
            Use my Codex
            <ChevronRight />
          </button>
        )}
        <p className="permission-copy">
          {q.cause ? 'This and future private requests' : 'Private requests'} run automatically. Turn off
          anytime.
        </p>
        <label className="run-toggle check">
          <Infinite />
          <span className="grow">
            <strong>Unlimited runs</strong>
            <small>
              {unlimited
                ? 'Can use all your remaining Codex allowance.'
                : limits.weekly + ' per week · ' + limits.lane + ' per conversation'}
            </small>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-label="Unlimited runs"
            checked={unlimited}
            onChange={(e) => toggle(e.target.checked)}
          />
        </label>
        {(!d.demo || repositories.length > 0) && (
          <div className="git-access">
            <div className="inline between">
              <strong>Git projects</strong>
              {!d.demo && !adding && (
                <button type="button" className="link" onClick={() => add(true)}>
                  <FolderPlus />
                  {repositories.length ? 'Add project' : 'Connect project'}
                </button>
              )}
            </div>
            {repositories.map((p) => {
              const mode = macs.has(p.version)
                ? 'mac'
                : phones.has(p.version)
                  ? 'iphone'
                  : terminals.has(p.version)
                    ? 'terminal'
                    : editable.has(p.version)
                      ? 'build'
                      : selected.has(p.version)
                        ? 'read'
                        : 'off';
              const minimum = requested?.version === p.version ? task?.request.access : undefined;
              return (
                <div className="project-mode" key={p.version}>
                  <div className="repo-access">
                    {mode === 'mac' ? (
                      <Monitor />
                    ) : mode === 'iphone' ? (
                      <Smartphone />
                    ) : mode === 'terminal' ? (
                      <Terminal />
                    ) : (
                      <GitBranch />
                    )}
                    <span className="grow">
                      <strong>{p.name}</strong>
                      <small title={p.repo!.root}>{p.repo!.base}</small>
                    </span>
                    <select
                      aria-label={p.name + ' access'}
                      value={mode}
                      onChange={(e) => {
                        const next = e.target.value;
                        const list = new Set(terminals);
                        if (next === 'terminal' || next === 'iphone') list.add(p.version);
                        else list.delete(p.version);
                        const nextPhones = new Set(phones);
                        if (next === 'iphone') nextPhones.add(p.version);
                        else nextPhones.delete(p.version);
                        setPhones(nextPhones);
                        const nextMacs = new Set(macs);
                        if (next === 'mac') nextMacs.add(p.version);
                        else nextMacs.delete(p.version);
                        setMacs(nextMacs);
                        setTerminals(list);
                        if (next === 'read' || next === 'off')
                          setPatches((current) => {
                            const changed = new Set(current);
                            changed.delete(p.version);
                            return changed;
                          });
                        if (next === 'off') choose(p.version, 'read', false);
                        else if (
                          next === 'build' ||
                          next === 'terminal' ||
                          next === 'iphone' ||
                          next === 'mac'
                        )
                          choose(p.version, 'edit', true);
                        else {
                          set(new Set([...selected, p.version]));
                          const x = new Set(editable);
                          x.delete(p.version);
                          setEditable(x);
                        }
                      }}
                    >
                      <option disabled={!!minimum} value="off">
                        No access
                      </option>
                      <option value="read" disabled={minimum === 'edit'}>
                        Read only
                      </option>
                      <option value="build">Build features</option>
                      {(d.canUseTerminal || mode === 'terminal') && (
                        <option value="terminal" disabled={!d.canUseTerminal}>
                          Build + terminal
                        </option>
                      )}
                      {(d.canUseIPhone || mode === 'iphone') && (
                        <option value="iphone" disabled={!d.canUseIPhone}>
                          iPhone WebKit
                        </option>
                      )}
                      {(d.linkedMacs.includes(p.version) || mode === 'mac') && (
                        <option value="mac" disabled={!d.linkedMacs.includes(p.version)}>
                          Project Mac
                        </option>
                      )}
                    </select>
                  </div>
                  {mode === 'mac' && prior?.staleMacs?.includes(p.version) && (
                    <p className="error" role="status">
                      {d.linkedMacs.includes(p.version)
                        ? 'Project Mac changed. Confirm access to use the new template.'
                        : 'Project Mac disconnected. Relink it or choose another mode.'}
                    </p>
                  )}
                  {editable.has(p.version) && (
                    <label className="check return-patch">
                      <input
                        type="checkbox"
                        checked={patches.has(p.version)}
                        aria-label={'Share patches for ' + p.name}
                        onChange={(e) => {
                          const next = new Set(patches);
                          if (e.target.checked) next.add(p.version);
                          else next.delete(p.version);
                          setPatches(next);
                        }}
                      />
                      <span>
                        Send {who} the code diff
                        {patches.has(p.version) && <small>Includes nearby lines. Up to 24 KB.</small>}
                      </span>
                    </label>
                  )}
                </div>
              );
            })}
            {adding && (
              <div className="attach-project">
                <ProjectFields git state={folder} />
                {error && (
                  <p className="error" role="alert">
                    {error}
                  </p>
                )}
                <div className="actions">
                  <button
                    type="button"
                    className="quiet"
                    disabled={connecting}
                    onClick={() => {
                      add(false);
                      warn('');
                    }}
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={connecting || !folder.folder.trim() || !folder.title.trim()}
                    onClick={attach}
                  >
                    Connect project
                  </button>
                </div>
              </div>
            )}
            {!adding && builds && (
              <p className="repo-trust">
                {macs.size > 0 && (
                  <>
                    Codex can run commands and see Simulator screens in a fresh offline Mac. Keep its
                    template free of secrets.{' '}
                  </>
                )}
                {phones.size
                  ? 'Builds offline and tests web screens in iPhone Simulator. Saves a local branch.'
                  : shell
                    ? 'Runs commands offline with installed dependencies. Saves to a local branch.'
                    : macs.size
                      ? 'Changes stay on a local branch.'
                      : 'Saves a local branch. No file prompts, pushes or merges.'}
                {unlimited && (macs.size > 0 || phones.size > 0) && ' Up to an hour per request.'}
              </p>
            )}
          </div>
        )}
        {files.length > 0 && !showFiles && (
          <button
            type="button"
            className="optional-files"
            aria-expanded="false"
            onClick={() => revealFiles(true)}
          >
            Share individual files
            <ChevronRight />
          </button>
        )}
        {files.length > 0 && showFiles && (
          <fieldset className="full-files">
            <legend>Individual files</legend>
            {files.map((p) => (
              <div className="file-access" key={p.version} role="group" aria-label={p.name}>
                <strong>{p.name}</strong>
                {p.source && (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={selected.has(p.version)}
                      disabled={p.version === requested?.version || editable.has(p.version)}
                      onChange={(e) => choose(p.version, 'read', e.target.checked)}
                    />
                    <span>Read {p.source.label}</span>
                  </label>
                )}
                {p.target && (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={editable.has(p.version)}
                      disabled={p.version === requested?.version && task?.request.access === 'edit'}
                      onChange={(e) => choose(p.version, 'edit', e.target.checked)}
                    />
                    <span>Read and save {p.target.label}</span>
                  </label>
                )}
              </div>
            ))}
            {saveCode && (
              <p className="hint warn">Edits save directly. Avoid files that run or deploy on save.</p>
            )}
          </fieldset>
        )}
        <div className="scope-note">
          <LockKeyhole />
          <div>
            <p>
              {hasRepo
                ? who +
                  ' may see committed code' +
                  (files.some((p) => selected.has(p.version)) ? ' and the files you select.' : '.')
                : selected.size
                  ? who + ' may see anything in the checked files.'
                  : 'No files shared.'}{' '}
              {shell || macs.size ? '' : 'No app or terminal access. '}Groups and sensitive replies may need
              approval.
            </p>
            {(prior || replacing) && (
              <p>Replaces earlier private permissions and cancels their pending work.</p>
            )}
          </div>
        </div>
        {needsSetup && <SeparateProfile />}
        {d.paused && <p className="hint">Resume your agent in Settings first.</p>}
        <div className="actions">
          <button type="button" className="quiet" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={needsSetup || d.paused || !!c.busy || connecting || adding}>
            {prior ? <Check /> : <ShieldCheck />}
            {macs.size
              ? patches.size
                ? 'Allow Mac & diffs'
                : 'Allow Project Mac'
              : phones.size
                ? patches.size
                  ? 'Allow iPhone & diffs'
                  : 'Allow iPhone builds'
                : patches.size
                  ? shell
                    ? 'Allow terminal & diffs'
                    : 'Allow builds & diffs'
                  : shell
                    ? 'Allow project terminal'
                    : prior
                      ? 'Save access'
                      : unlimited
                        ? 'Allow unlimited runs'
                        : builds
                          ? 'Allow project builds'
                          : edits
                            ? 'Allow automatic edits'
                            : 'Allow custom access'}
          </button>
        </div>
      </Form>
    </Sheet>
  );
}
