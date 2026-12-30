import { boundaryNotice, restrictedTask } from './delegation.ts';
import { randomUUID } from 'node:crypto';
import { shareablePaths } from './patch.ts';
import {
  assert,
  publicText,
  patchLabel,
  terminal,
  WEEK,
  type LaneEvent,
  type Payload,
  type Packet,
  type LaneSpec,
  type Status,
} from './protocol.ts';
import { checkLane, seal, pairingCode, type Keys } from './identity.ts';
import type { State, Lane, Progress, Task } from './model.ts';
import { audit } from './store.ts';

const backlogLimit = 4000;

export function send(
  s: State,
  keys: Keys,
  to: string,
  data: Payload,
  id = randomUUID() as string,
  grant?: string,
) {
  assert(s.outbox.length < backlogLimit, 'Delivery backlog is full. Reconnect before sending.');
  const at = Date.now();
  const box = seal(keys, to, { v: 1, id, at, from: s.me, data });
  s.outbox.push({
    id,
    to,
    at,
    box,
    grant,
    lane: data.kind === 'event' ? data.lane.id : undefined,
    task:
      data.kind === 'event' && (data.data.type === 'status' || data.data.type === 'patch')
        ? data.data.request
        : undefined,
  });
  return id;
}
export function broadcast(s: State, keys: Keys, lane: Lane, data: LaneEvent, grant?: string) {
  const id = randomUUID();
  for (const m of lane.spec.members)
    if (m.key !== s.me && !s.contacts[m.key]?.blocked)
      send(s, keys, m.key, { kind: 'event', lane: lane.spec, data }, id, grant);
  return id;
}
export function recordAnswerOrigin(
  s: State,
  keys: Keys,
  lane: Lane,
  request: string,
  answer: string,
  agent: boolean,
) {
  const message = lane.messages.at(-1);
  assert(
    message?.id === answer && message.from === s.me && message.statusFor === request && !message.status,
    'Missing local answer.',
  );
  message.agent = agent;
  if (agent) audit(s, s.me, 'Codex answered a question', request);
  // A nearly full queue must never crowd out the answer itself.
  if (s.outbox.length + lane.spec.members.length - 1 <= backlogLimit)
    broadcast(s, keys, lane, { type: 'answerOrigin', request, answer, agent });
}
export function newConversation(s: State, spec: LaneSpec): Lane {
  checkLane(spec);
  publicText(spec.title);
  for (const m of spec.members) {
    publicText(m.name);
    assert(!s.contacts[m.key]?.blocked, 'Participant is blocked.');
  }
  return (s.lanes[spec.id] = { spec, messages: [], tasks: {}, updated: Date.now(), unread: 0 });
}
// Only monotonically accepted status events advance a receipt. A reservation
// isn't a Codex turn, and a previous question's turn cannot prove a resume.
function nextProgress(
  p: Progress,
  state: Status,
  seq: number,
  at: number,
  message?: string,
  agent?: true,
  editSaved?: true,
): Progress {
  const receipt = { ...p.receipt, device: p.receipt?.device ?? at };
  if (state === 'waiting') receipt.approval ??= at;
  if (state === 'queued') {
    receipt.queued = at;
    delete receipt.preparing;
    delete receipt.codex;
  }
  if (state === 'working') {
    if (p.state !== 'working') {
      delete receipt.preparing;
      delete receipt.codex;
    }
    if (agent && !message) receipt.codex ??= at;
    else receipt.preparing ??= at;
  }
  return { state, seq, message, received: at, editSaved, delivery: p.delivery, receipt };
}

// Keep old clients compatible. A second, bodyless working status is emitted
// only on the first real turn/started event. Leave room for the actual reply.
export function confirmTurn(s: State, keys: Keys, lane: Lane, task: Task) {
  const p = task.progress[s.me];
  if (
    lane.closed ||
    task.cancelled ||
    p?.state !== 'working' ||
    p.receipt?.codex ||
    s.outbox.length + 2 * (lane.spec.members.length - 1) > backlogLimit
  )
    return;
  progress(s, keys, lane, task, 'working', undefined, true);
  audit(s, s.me, 'Codex confirmed start', task.id);
}

export function progress(
  s: State,
  keys: Keys,
  lane: Lane,
  task: Task,
  state: Status,
  body?: string,
  agent?: true,
) {
  const p = task.progress[s.me];
  assert(p, 'You were not assigned this request.');
  const seq = p.seq + 1;
  if (state !== 'working') task.work = undefined;
  if (terminal(state)) delete task.ownerStep;
  if (state !== 'waiting') delete task.buildApproval;
  if (state !== 'waiting') delete task.accountApproval;
  if (state !== 'review' && state !== 'failed') task.reason = undefined;
  if (body) publicText(body);
  const editSaved =
    agent &&
    state === 'complete' &&
    ((task.change && s.changes[task.change]?.phase === 'applied') || task.build?.phase === 'saved')
      ? true
      : undefined;
  const at = Date.now();
  task.progress[s.me] = nextProgress(p, state, seq, at, body, agent, editSaved);
  if (state !== 'working' || !agent || body) lane.updated = at;
  if (!lane.closed) {
    const id = broadcast(
      s,
      keys,
      lane,
      { type: 'status', request: task.id, state, seq, body, agent, editSaved },
      agent && body ? task.grant : undefined,
    );
    if (body)
      lane.messages.push({
        id,
        from: s.me,
        at: Date.now(),
        statusFor: task.id,
        status: state,
        body,
        agent,
      });
  }
  if (
    state === 'question' ||
    state === 'review' ||
    state === 'failed' ||
    state === 'limit' ||
    state === 'complete' ||
    state === 'undone'
  )
    lane.unread++;
}
export function invalidate(s: State, task: Task) {
  delete task.buildApproval;
  delete task.accountApproval;
  if (task.ownerStep) {
    for (const [lane, binding] of Object.entries(s.localThreads ?? {}))
      if (binding.awaiting === task.id && s.lanes[lane]?.tasks[task.id] === task)
        delete s.localThreads![lane];
    delete task.ownerStep;
    task.reason = undefined;
  }
  task.draft = undefined;
  delete task.blockedReply;
  task.work = undefined;
  if (task.build?.phase === 'proposed') task.build = undefined;
  if (task.change && s.changes[task.change]?.phase === 'proposed') delete s.changes[task.change];
  s.outbox = s.outbox.filter((o) => !(o.task === task.id && o.grant && o.grant === task.grant));
}
export function stopLane(s: State, lane: Lane, by: string) {
  lane.closed = true;
  if (s.localThreads) delete s.localThreads[lane.spec.id];
  lane.updated = Date.now();
  s.outbox = s.outbox.filter((o) => o.lane !== lane.spec.id);
  for (const t of Object.values(lane.tasks)) {
    if (Object.values(t.progress).some((p) => !terminal(p.state))) {
      t.cancelled = true;
      invalidate(s, t);
      for (const p of Object.values(t.progress)) if (!terminal(p.state)) p.state = 'cancelled';
    }
  }
  for (const g of Object.values(s.grants))
    if (g.lane === lane.spec.id && g.scope !== 'project' && g.scope !== 'friend' && !g.revoked)
      g.revoked = Date.now();
  audit(s, by, 'Conversation closed', lane.spec.id);
}

export function blockContact(s: State, who: string, keys?: Keys) {
  const c = s.contacts[who];
  assert(c, 'Unknown friend.');
  c.blocked = true;
  for (const record of Object.values(s.trust ?? {}))
    if (record.by === who && !record.revoked) {
      record.revoked = Date.now();
      audit(s, keys ? s.me : who, 'Full access turned off', record.id, 'Disconnected');
    }
  s.outbox = s.outbox.filter((o) => o.to !== who);
  for (const g of Object.values(s.grants))
    if ((g.by === who || g.audience.includes(who)) && !g.revoked) g.revoked = Date.now();
  for (const lane of Object.values(s.lanes))
    if (!lane.closed && lane.spec.members.some((m) => m.key === who)) {
      stopLane(s, lane, keys ? s.me : who);
      // Only the initiator notifies the remaining people. The removed device gets a disconnect.
      if (keys) broadcast(s, keys, lane, { type: 'close' });
    }
  audit(s, keys ? s.me : who, keys ? 'Friend removed' : 'Friend disconnected', who);
}

export function append(s: State, lane: Lane, from: string, id: string, data: LaneEvent) {
  const at = Date.now();
  assert(!lane.closed, 'Conversation is closed.');
  const all = lane.spec.members.map((m) => m.key);
  assert(all.includes(from) && all.includes(s.me), 'Unknown participant.');
  if (data.type === 'request' || data.type === 'note') {
    const body = publicText(data.body);
    if (data.type === 'request') {
      assert(
        !lane.tasks[id] && new Set(data.targets).size === data.targets.length,
        'Duplicate assignment.',
      );
      assert(
        data.targets.every((k) => all.includes(k) && k !== from),
        'Invalid recipient.',
      );
      assert(data.access === 'chat' || !!data.project, 'Name the project for a file request.');
      assert(data.access !== 'edit' || data.targets.length === 1, 'Choose one agent to edit the file.');
      if (data.project) publicText(data.project);
      if (data.steps) {
        assert(
          all.length > 2 && data.steps.length === data.targets.length,
          'Provide one focus for each assigned group member.',
        );
        for (const focus of data.steps) publicText(focus);
      }
      const t: Task = { id, from, at, receivedRev: s.rev + 1, request: data, progress: {} };
      for (const target of data.targets) t.progress[target] = { seq: 0, state: 'waiting' };
      lane.tasks[id] = t;
      audit(s, from, 'Work requested', id, data.access + ' · ' + data.targets.length + ' assigned');
    }
    lane.messages.push({
      id,
      from,
      at,
      body,
      agent: data.agent,
      request: data.type === 'request' ? id : undefined,
    });
  } else if (data.type === 'status') {
    assert(data.state !== 'question' || data.body, 'A clarification needs a question.');
    const t = lane.tasks[data.request],
      p = t?.progress[from];
    assert(t && p, 'Unknown assignment.');
    assert(
      !data.editSaved || (data.state === 'complete' && t.request.access === 'edit'),
      'Unexpected edit receipt.',
    );
    if (
      p.seq >= data.seq ||
      (t.cancelled &&
        !['stopping', 'cancelled', 'complete', 'undone', 'failed', 'declined'].includes(data.state))
    )
      return;
    if (terminal(p.state) && !(p.state === 'complete' && data.state === 'undone')) return;
    if (data.body) {
      publicText(data.body);
      lane.messages.push({
        id,
        at,
        from,
        body: data.body,
        statusFor: t.id,
        status: data.state,
        agent: data.agent,
      });
    }
    t.progress[from] = nextProgress(p, data.state, data.seq, at, data.body, data.agent, data.editSaved);
    if (terminal(data.state)) audit(s, from, 'Result received', t.id, data.state);
  } else if (data.type === 'patch') {
    const t = lane.tasks[data.request],
      p = t?.progress[from];
    assert(
      all.length === 2 &&
        t?.from === s.me &&
        !t.cancelled &&
        t.request.access === 'edit' &&
        s.contacts[from]?.confirmed &&
        !s.contacts[from].blocked &&
        !t.patch &&
        p?.editSaved &&
        p.state === 'complete' &&
        p.seq === data.seq &&
        p.message
          ?.split('\n')
          .at(-1)
          ?.startsWith('Local branch ' + data.branch + ' · ') &&
        p.message.endsWith(patchLabel) &&
        shareablePaths(data.diff),
      'No matching private change receipt.',
    );
    t.patch = { branch: data.branch, diff: data.diff };
    audit(s, from, 'Patch received', t.id, data.branch);
    // The existing completion already surfaced the result. Never turn
    // an attachment into another message, notification or model turn.
    return;
  } else if (data.type === 'answer') {
    const t = lane.tasks[data.request],
      p = t?.progress[data.target];
    assert(
      t && t.from === from && p?.state === 'question' && p.seq === data.seq && !t.cancelled,
      'This question is no longer waiting.',
    );
    lane.messages.push({ id, at, from, body: publicText(data.body), statusFor: t.id });
    if (data.target === s.me) t.localAnswerId = id;
    p.state = 'queued';
    p.message = undefined;
    if (p.receipt) {
      delete p.receipt.queued;
      delete p.receipt.preparing;
      delete p.receipt.codex;
    }
    audit(s, from, 'Clarification supplied', t.id);
  } else if (data.type === 'answerOrigin') {
    const answer = lane.messages.findLast((m) => m.id === data.answer && m.from === from);
    assert(
      lane.tasks[data.request]?.from === from &&
        answer?.statusFor === data.request &&
        !answer.status &&
        answer.agent === undefined,
      'No matching unattributed answer.',
    );
    answer.agent = data.agent;
    // A label must never queue work, update the inbox order or add an unread.
    return;
  } else if (data.type === 'cancel') {
    const t = lane.tasks[data.request];
    assert(t?.from === from, 'Only the requester can cancel this task.');
    t.cancelled = true;
    invalidate(s, t);
    for (const [key, p] of Object.entries(t.progress))
      if (!terminal(p.state)) {
        p.state =
          key === s.me && p.state !== 'working' && p.state !== 'stopping' ? 'cancelled' : 'stopping';
      }
    audit(s, from, 'Work cancelled', t.id);
  } else if (data.type === 'close') {
    stopLane(s, lane, from);
  }
  // Transport receipts and another agent's progress update the task in place.
  // A reply or meaningful outcome can resurface a conversation. A heartbeat never can.
  const visible =
    data.type !== 'status' ||
    !!data.body ||
    (terminal(data.state) && lane.tasks[data.request]?.from === s.me);
  if (visible) {
    lane.updated = at;
    if (from !== s.me) {
      lane.unread++;
      lane.archived = false;
    }
  }
}

// A peer can receive a group answer before the creator's original request.
export function missingParent(s: State, p: Packet) {
  const d = p.data;
  if (d.kind !== 'event') return false;
  const l = s.lanes[d.lane.id],
    ev = d.data;
  if (!l) {
    if (p.from === d.lane.members[0].key && ['request', 'note'].includes(ev.type)) return false;
    const creator = s.contacts[d.lane.members[0].key];
    if (
      !creator ||
      creator.blocked ||
      s.contacts[p.from]?.blocked ||
      p.at < Date.now() - WEEK ||
      p.at > Date.now() + 300000
    )
      return false;
    checkLane(d.lane);
    const keys = d.lane.members.map((m) => m.key);
    return keys.includes(p.from) && keys.includes(s.me);
  }
  if (l.closed || l.spec.signature !== d.lane.signature || !l.spec.members.some((m) => m.key === p.from))
    return false;
  if (!('request' in ev)) return false;
  const t = l.tasks[ev.request];
  if (!t) return true;
  if (ev.type === 'answerOrigin')
    return (
      t.from === p.from &&
      !t.cancelled &&
      !s.received[p.from + ':' + ev.answer] &&
      !l.messages.some((m) => m.id === ev.answer && m.from === p.from)
    );
  if (ev.type === 'patch') {
    const current = t.progress[p.from];
    return (
      !!current &&
      !terminal(current.state) &&
      current.seq < ev.seq &&
      !t.cancelled &&
      t.from === s.me &&
      t.request.access === 'edit' &&
      l.spec.members.length === 2
    );
  }
  return (
    ev.type === 'answer' &&
    t.from === p.from &&
    !!t.progress[ev.target] &&
    t.progress[ev.target].seq < ev.seq
  );
}

// Signature, recipient and packet identity are checked before this state transition.
export function receive(
  s: State,
  keys: Keys,
  p: Packet,
  assign?: (s: State, k: Keys, l: Lane, t: Task) => boolean,
) {
  const { from, id, data: d } = p,
    now = Date.now();
  const receipt = from + ':' + id;
  assert(
    !s.received[receipt] && from !== s.me && p.at >= now - WEEK && p.at <= now + 300_000,
    'Expired or duplicate delivery.',
  );
  if (s.contacts[from]?.blocked) throw Error('Blocked participant');
  if (d.kind === 'hello') {
    const invite = s.invitations[d.nonce];
    assert(invite && invite.expires > now && !s.contacts[from], 'Unavailable invite.');
    publicText(d.name);
    delete s.invitations[d.nonce];
    s.pending[d.nonce] = {
      id: d.nonce,
      invite,
      side: 'incoming',
      other: { key: from, name: d.name },
      code: pairingCode(s.me, from, d.nonce),
    };
    audit(s, from, 'Invitation claimed', id);
  } else if (d.kind === 'accept' || d.kind === 'deny') {
    const pair = s.pending[d.nonce];
    assert(
      pair &&
        pair.other.key === from &&
        pair.invite.expires > now &&
        (pair.side === 'outgoing' || d.kind === 'deny'),
      'Invitation expired.',
    );
    if (d.kind === 'accept') {
      s.contacts[from] = { ...pair.other, confirmed: now, blocked: false, limit: s.limits.weekly };
      audit(s, s.me, 'Friend confirmed', from);
    } else audit(s, from, pair.side === 'incoming' ? 'Pairing cancelled' : 'Invitation declined', s.me);
    delete s.pending[d.nonce];
  } else if (d.kind === 'buildCheck' || d.kind === 'buildResult') {
    throw Error('Build checks must use the live companion.');
  } else if (d.kind === 'disconnect') {
    blockContact(s, from);
  } else {
    let lane = s.lanes[d.lane.id];
    if (!lane) {
      // Only the person who signed the membership can introduce the lane.
      assert(
        from === d.lane.members[0].key && !!s.contacts[from] && ['request', 'note'].includes(d.data.type),
        'Unrecognized invitation.',
      );
      lane = newConversation(s, d.lane);
    }
    assert(lane.spec.signature === d.lane.signature, 'Conversation membership mismatch.');
    append(s, lane, from, id, d.data);
    if (d.data.type === 'cancel') {
      const t = lane.tasks[d.data.request];
      const state = t.progress[s.me]?.state;
      if (state === 'stopping' || state === 'cancelled') progress(s, keys, lane, t, state);
    }
    if (d.data.type === 'request' && d.data.targets.includes(s.me)) {
      const task = lane.tasks[id];
      if (!s.contacts[from])
        progress(s, keys, lane, task, 'blocked', 'Connect directly before assigning me work.');
      else if (restrictedTask(lane, task)) progress(s, keys, lane, task, 'blocked', boundaryNotice);
      else if (!assign?.(s, keys, lane, task)) progress(s, keys, lane, task, 'waiting');
    }
  }
  rememberDelivery(s, receipt, now);
}
export function rememberDelivery(s: State, receipt: string, now: number) {
  s.received[receipt] = now;
  if (s.rev % 64 === 0)
    for (const k in s.received) if (now - s.received[k] > WEEK + 300_000) delete s.received[k];
}
