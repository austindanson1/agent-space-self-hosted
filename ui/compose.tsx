import { sameProject } from '../src/project-name.ts';
import { exampleRequest } from './example.ts';
import { ContactCheck } from './privacy.tsx';
import { useDraft } from './drafts.ts';
import { useState, useRef } from 'react';
import { ArrowUp, FolderOpen, Check, LockKeyhole, UserRoundPlus, UsersRound } from 'lucide-react';
import {
  Avatar,
  Budget,
  Disclosure,
  Form,
  Sheet,
  first,
  people,
  person,
  shortKey,
  useApp,
  type Dialog,
} from './common.tsx';
import { Resources, initialShare } from './conversation.tsx';
import type { Access } from '../src/protocol.ts';

type ComposeProps = Extract<Dialog, { kind: 'compose' }>;
export function Compose({ to, origin }: ComposeProps) {
  const { d, act, modal, go, notify } = useApp();
  const message = useRef<HTMLTextAreaElement>(null);
  const contacts = Object.values(d.contacts)
    .filter((c) => !c.blocked)
    .sort((a, b) => a.name.localeCompare(b.name));
  const { value, setter, clear, dirty } = useDraft(
    d,
    'new:' + JSON.stringify([to ?? [], origin ?? '']),
    () => ({
      recipients: to ?? (contacts.length === 1 ? [contacts[0].key] : []),
      publicly: !!origin,
      targets: [] as string[],
      focus: {} as Record<string, string>,
      project: '',
      title: '',
      body: '',
      access: 'chat' as Access,
      serial: false,
      messageOnly: false,
      submission: crypto.randomUUID(),
    }),
  );
  const { recipients, publicly, targets, project, title, body, access, serial, messageOnly, submission } =
    value;
  const set = setter('recipients'),
    team = setter('publicly'),
    assign = setter('targets'),
    pick = setter('project'),
    titleSet = setter('title'),
    write = setter('body'),
    mode = setter('access'),
    series = setter('serial'),
    note = setter('messageOnly');
  const example = !dirty && !to && !origin && exampleRequest(d);
  const group = recipients.length > 1 && publicly;
  const focus = value.focus,
    writeFocus = setter('focus');
  const instructions =
    group && targets.length > 1 && !messageOnly ? targets.map((k) => focus[k]?.trim() || '') : [];
  const hasFocus = instructions.some(Boolean);
  const partial = hasFocus && instructions.some((s) => !s);
  const missing = recipients.some((id) => !contacts.some((c) => c.key === id));
  const [options, setOptions] = useState(!!(project || title || access !== 'chat'));
  function toggle(key: string) {
    if (recipients.includes(key)) {
      if (recipients.length <= 2) note(false);
      set(recipients.filter((k) => k !== key));
      assign(targets.filter((k) => k !== key));
    } else set([...recipients, key]);
  }
  function target(key: string) {
    if (targets.includes(key)) assign(targets.filter((k) => k !== key));
    else assign(access === 'edit' ? [key] : [...targets, key]);
  }
  async function send() {
    if (
      partial ||
      missing ||
      !body.trim() ||
      !recipients.length ||
      (group && !messageOnly && !targets.length) ||
      (origin && !group)
    )
      return;
    const audience = group ? targets : recipients;
    const data = messageOnly
      ? { type: 'note', body }
      : {
          type: 'request',
          body,
          project: project.trim(),
          access,
          targets: audience,
          order: group && serial && targets.length > 1 ? 'sequence' : 'parallel',
          steps: hasFocus ? instructions : undefined,
        };
    const separate = !group && recipients.length > 1;
    const result = await act({
      op: separate ? 'separate' : 'send',
      recipients,
      data,
      title: title.trim() || undefined,
      submission,
    });
    clear();
    go(separate ? result[0].lane : result.lane);
    if (separate) notify(recipients.length + ' private requests sent');
  }
  if (!contacts.length)
    return (
      <Sheet title="New message" subtitle="Confirm a friend’s device to start working together.">
        <button className="primary" onClick={() => modal({ kind: 'invite' })}>
          <UserRoundPlus />
          Add a friend
        </button>
      </Sheet>
    );
  return (
    <Sheet
      title={origin ? 'New group' : 'New message'}
      subtitle={
        origin
          ? 'Only the summary you write here will be shared. Earlier messages stay in “' + origin + '”.'
          : undefined
      }
    >
      <Form onSubmit={send}>
        {example && (
          <button
            type="button"
            className="link practice-fill"
            onClick={() => {
              set(example.recipients);
              pick(example.data.project);
              mode(example.data.access);
              write(example.data.body);
              titleSet(example.title);
              setOptions(true);
              requestAnimationFrame(() => message.current?.focus({ preventScroll: true }));
            }}
          >
            Try a feature handoff
          </button>
        )}
        <fieldset>
          <legend>To</legend>
          <div className="chips">
            {contacts.map((c) => (
              <button
                type="button"
                key={c.key}
                className="chip"
                aria-pressed={recipients.includes(c.key)}
                onClick={() => toggle(c.key)}
                title={c.name + ' · ' + shortKey(c.key)}
              >
                <Avatar small name={c.name} />
                {contacts.filter((p) => first(p.name) === first(c.name)).length > 1
                  ? c.name + ' ' + shortKey(c.key)
                  : first(c.name)}
                {recipients.includes(c.key) && <Check />}
              </button>
            ))}
          </div>
        </fieldset>
        {origin && recipients.length < 2 && (
          <p className="hint">Choose at least two friends for a group.</p>
        )}
        {recipients.length > 7 && <p className="hint">Choose up to seven friends.</p>}
        {recipients.length > 1 && (
          <div>
            {!origin && (
              <div className="segmented">
                <button
                  type="button"
                  aria-pressed={!group}
                  onClick={() => {
                    team(false);
                    note(false);
                  }}
                >
                  <LockKeyhole />
                  Separate chats
                </button>
                <button type="button" aria-pressed={group} onClick={() => team(true)}>
                  <UsersRound />
                  Shared group
                </button>
              </div>
            )}
            <p className="hint">
              {group
                ? 'Everyone here can see all messages and replies.'
                : 'Each friend receives a private copy. Replies stay separate.'}
            </p>
          </div>
        )}
        <label>
          {origin ? 'Shared summary' : 'Message'}
          <textarea
            ref={message}
            data-initial="true"
            required
            value={body}
            onChange={(e) => write(e.target.value)}
            maxLength={8000}
            placeholder={
              recipients.length === 1
                ? 'Ask ' + first(person(d, recipients[0])) + '’s agent…'
                : 'What do you need?'
            }
            rows={4}
          />
        </label>
        <ContactCheck
          text={[body, title, project, ...instructions].join(' ')}
          audience={recipients.join(',') + group}
        />
        {group && (
          <label className="check">
            <input type="checkbox" checked={messageOnly} onChange={(e) => note(e.target.checked)} />
            Send a note without starting agents
          </label>
        )}
        {!messageOnly && (
          <>
            {options && (
              <div className="form-row">
                <label>
                  Request
                  <select
                    value={access}
                    onChange={(e) => {
                      mode(e.target.value as Access);
                      if (e.target.value === 'edit') assign(targets.slice(0, 1));
                    }}
                  >
                    <option value="chat">Ask agent</option>
                    <option value="read">Read project</option>
                    <option value="edit">Build or edit</option>
                  </select>
                </label>
                <label>
                  Project
                  <input
                    value={project}
                    onChange={(e) => pick(e.target.value)}
                    maxLength={48}
                    required={access !== 'chat'}
                    placeholder={access === 'chat' ? 'Optional' : 'Their project name'}
                    list="projects"
                  />
                </label>
                <datalist id="projects">
                  {Object.values(d.projects).map((p) => (
                    <option key={p.id} value={p.name} />
                  ))}
                </datalist>
              </div>
            )}
            {options && access !== 'chat' && (
              <p className="hint">For a project your friend has connected in Agent Space.</p>
            )}
            {group && (
              <fieldset>
                <legend>{access === 'edit' ? 'Who edits?' : 'Assign to'}</legend>
                <div className="chips">
                  {recipients.map((k) => (
                    <button
                      type="button"
                      className="chip"
                      key={k}
                      aria-pressed={targets.includes(k)}
                      onClick={() => target(k)}
                    >
                      {targets.includes(k) && <Check />}
                      {person(d, k)}
                    </button>
                  ))}
                </div>
                {targets.length > 1 && (
                  <label className="check">
                    <input type="checkbox" checked={serial} onChange={(e) => series(e.target.checked)} />
                    Work in order · {targets.map((k) => first(person(d, k))).join(' → ')}
                  </label>
                )}
                {targets.length > 1 && (
                  <Disclosure label="Give each agent a role" open={hasFocus}>
                    <div className="roles">
                      {targets.map((k, i) => (
                        <label key={k}>
                          {serial ? i + 1 + '. ' : ''}
                          {person(d, k)}
                          <input
                            maxLength={360}
                            value={focus[k] ?? ''}
                            required={hasFocus}
                            placeholder={i === 0 ? 'Propose the API contract' : 'Check the client changes'}
                            onChange={(e) => writeFocus({ ...focus, [k]: e.target.value })}
                          />
                        </label>
                      ))}
                      {partial && <p className="hint">Add a role for each agent.</p>}
                    </div>
                  </Disclosure>
                )}
              </fieldset>
            )}
          </>
        )}
        {(options || messageOnly) && (
          <label>
            Conversation title
            <input
              aria-label="Conversation title"
              value={title}
              onChange={(e) => titleSet(e.target.value)}
              maxLength={88}
              placeholder="Use the first line"
            />
          </label>
        )}
        {missing && (
          <p className="hint">A recipient is no longer connected. Discard this draft to start again.</p>
        )}
        <div className="actions compose-send">
          {!options && !messageOnly && (
            <button type="button" className="link" onClick={() => setOptions(true)}>
              <FolderOpen />
              More options
            </button>
          )}
          {dirty && body.trim() && (
            <button
              type="button"
              className="quiet discard-new"
              onClick={() => {
                clear();
                modal();
              }}
            >
              Discard
            </button>
          )}
          <button
            className="primary"
            title="Send request (⌘ ↵)"
            disabled={
              partial ||
              missing ||
              !body.trim() ||
              !recipients.length ||
              recipients.length > 7 ||
              (group && !messageOnly && !targets.length) ||
              (!!origin && !group) ||
              (messageOnly && !group)
            }
          >
            {messageOnly
              ? 'Post note'
              : !group && recipients.length > 1
                ? 'Send privately'
                : 'Send request'}
            <ArrowUp />
          </button>
        </div>
      </Form>
    </Sheet>
  );
}
export function GrantSheet({ lane, task, scope }: Extract<Dialog, { kind: 'grant' }>) {
  const { d, act, modal } = useApp();
  const g = d.contacts[task.from];
  const [limits, set] = useState({ ...d.limits, weekly: g?.limit ?? d.limits.weekly });
  const [auto, share] = useState(initialShare(d, task, lane));
  const by = first(person(d, task.from, lane)),
    project = task.request.project;
  const once = scope === 'once';
  const repo = Object.values(d.projects).find((p) => sameProject(p.name, project))?.repo;
  const verb =
    task.request.access === 'chat'
      ? 'ask your agent questions'
      : task.request.access === 'read'
        ? repo
          ? 'ask about this repository'
          : 'ask about this file'
        : repo
          ? 'build features on a local branch'
          : 'request edits to this file';
  const summary = once
    ? 'This approval ends with this task.'
    : scope === 'friend'
      ? by +
        ' can ask your agent questions in private chats until you revoke access. Files, named projects and groups need their own approval.'
      : by +
        ' can ' +
        verb +
        (scope === 'lane' ? ' in this conversation' : ' in ' + project + ' with these same people') +
        ' until you revoke access.';
  return (
    <Sheet
      title={
        once
          ? 'Task details'
          : scope === 'lane'
            ? 'Allow in this conversation?'
            : scope === 'friend'
              ? 'Allow private questions?'
              : 'Always allow for ' + project + '?'
      }
      subtitle={summary}
    >
      <Form
        onSubmit={async () => {
          await act({
            op: 'approve',
            lane: lane.spec.id,
            task: task.id,
            grant: { scope, autoShare: auto, limits },
          });
          modal();
        }}
      >
        <div className="specs">
          <div>
            <span>Requested by</span>
            <strong>
              {g?.name} · {shortKey(task.from)}
            </strong>
          </div>
          <div>
            <span>Replies go to</span>
            <strong>{people(d, lane).join(', ')}</strong>
          </div>
          {project && (
            <div>
              <span>Project</span>
              <strong>{project}</strong>
            </div>
          )}
        </div>
        <Resources t={task} />
        <label className="check">
          <input type="checkbox" checked={auto} onChange={(e) => share(e.target.checked)} />
          Send eligible replies automatically
        </label>
        <p className="hint">
          {!auto
            ? 'Check each result before it leaves this device.'
            : repo
              ? task.request.access === 'edit'
                ? 'Use Full access for automatic branch saves.'
                : 'Your friend may receive information from committed source files.'
              : task.request.access === 'read'
                ? 'This can share information from the entire selected file. Only use a source safe for everyone in this conversation.'
                : task.request.access === 'edit'
                  ? 'Only plain text and Markdown edits without a second source can save automatically. Use Full access to allow code or mixed sources.'
                  : 'Only the conversation and current request are provided as project context.'}{' '}
          Sensitive results can pause for review.
        </p>
        <Budget value={limits} set={set} />
        <p className="hint">
          Up to 3 runs per task. {d.capped[task.from] ?? 0} of {g?.limit} runs used by {by} this week across
          conversations. Unlimited runs count separately.
        </p>
        <div className="actions">
          <button type="button" className="quiet" onClick={() => modal()}>
            Cancel
          </button>
          <button className="primary">
            {once ? 'Allow task' : scope === 'lane' ? 'Allow here' : 'Always allow'}
          </button>
        </div>
      </Form>
    </Sheet>
  );
}
