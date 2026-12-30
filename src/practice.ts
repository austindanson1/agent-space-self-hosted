import { randomUUID } from 'node:crypto';
import { ready } from './identity.ts';
import type { DirectAgent } from './direct.ts';
import { playground, practiceFeature } from './playground.ts';
import type { ProjectSession } from './workspace.ts';
import { realpathSync, mkdtempSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { readFile, checkEditPath } from './files.ts';
import { audit } from './store.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { listenRelay } from '../relay/node.ts';
import { Companion } from './companion.ts';
import type { Runner, ModelInput, Proposal } from './model.ts';
import { defaults, type Access } from './protocol.ts';

class PracticeRunner implements Runner {
  label = 'Practice agent';
  direct: DirectAgent = {
    account: async () => 'practice',
    run: async (input, signal, authorize) => {
      authorize('practice');
      const { message } = await this.run(input, signal);
      // The simulated direct runner has no file access. Only the project
      // runner below can return an actual edit and its test result.
      const summary =
        input.access === 'edit' ? 'This simulated reply didn’t change any files or run tests.' : message;
      return {
        message: summary,
        thread: input.previous ?? randomUUID(),
        resumed: !!input.previous,
        needsInput: false,
      };
    },
  };
  async status() {
    return 'Offline practice · no model usage';
  }
  async run(
    input: ModelInput,
    signal: AbortSignal,
    _allow?: (identity: string) => void,
    w?: ProjectSession,
  ): Promise<Proposal> {
    if (input.group && input.task === searchQuestion) {
      const first = input.group.assignments[0];
      return {
        message:
          input.group.position === 1
            ? 'The API returns `image: null`. The title and price are always present.'
            : first.priorReply?.includes('image: null')
              ? 'When `image` is `null`, hide the thumbnail and let the title fill the row. Keep the price aligned on the right.'
              : 'I need the API response before I can check the layout.',
        edit: null,
      };
    }
    await delay(980, undefined, { signal });
    if (w && input.access === 'edit') {
      w.brief(input.task);
      const reply = await w.respond(
        w.terminal
          ? { ...practiceFeature, command: 'node --test', finishOnSuccess: true }
          : practiceFeature,
      );
      if (!reply.finish) throw Error('Practice change unavailable.');
      return reply.finish;
    }
    if (input.access === 'edit' && input.target?.includes('Android installs: pending')) {
      return {
        message:
          'Android installs rose 15% to 2,438 for Dec 14–20 (UTC), up from 2,120. Source: Kite’s weekly Play export.',
        edit: {
          find: 'Android installs: pending',
          replace: 'Android installs: 2,438 (+15% week over week, Dec 14–20 UTC)',
        },
      };
    }
    if (input.access === 'read' && input.source)
      return {
        message:
          'Kite had 2,438 Android installs for Dec 14–20 (UTC). The prior week had 2,120, so installs grew 15%. Source: weekly Play export.',
        edit: null,
      };
    if (/welcome|onboard/i.test(input.task))
      return {
        message:
          'I’d try these two openings.\n\n1. “Welcome to Kite. Start with one small goal.”\n2. “What would you like to do first?”\n\nI’d use the second next to a short list of actions.',
        edit: null,
      };
    if (/\bAPI\b|response format|image field|payload/i.test(input.task))
      return {
        message:
          'Here’s a sample response.\n\n{ "title": "Welcome", "summary": "Your first project", "image": null }\n\nThe client should hide the image slot when the value is null. I’d test both cases before release.',
        edit: null,
      };
    if (
      /schedule|launch date|timeline|\b(?:when|which day|what day|dates?|sign[ -]?off|Thursday|Friday|cut a build)\b/i.test(
        input.task,
      )
    )
      return {
        message:
          'Thursday gives us one day for QA after design signs off on Wednesday. I’d hold Friday for fixes.',
        edit: null,
      };
    return {
      message: 'Try asking “When can we launch?” or “What does the API return?” in practice.',
      edit: null,
    };
  }
}
const searchQuestion = 'How should search results look when a listing has no photo?';
async function waitFor(check: () => unknown) {
  const end = Date.now() + 4000;
  while (!check()) {
    if (Date.now() > end) throw Error('Could not start practice.');
    await delay(10);
  }
}
export async function practice() {
  await ready;
  const dir = mkdtempSync(join(tmpdir(), 'friends-practice-'));
  const relay = await listenRelay(join(dir, 'local.sqlite'), 0);
  const clients: Companion[] = [];
  async function close() {
    await Promise.all(clients.map((c) => c.close()));
    await relay.close();
    rmSync(dir, { recursive: true, force: true });
  }
  function device(name: string) {
    const c = new Companion(join(dir, name), relay.url, name, new PracticeRunner());
    c.demo = true;
    c.act({ op: 'setup', name, relay: relay.url, limits: defaults });
    clients.push(c);
    c.start();
    return c;
  }
  function message(
    c: Companion,
    to: Companion[],
    title: string,
    body: string,
    options?: { lane?: string; access?: Access; targets?: Companion[]; project?: string; steps?: string[] },
  ) {
    const keys = (members: Companion[]) => members.map((v) => v.data.me);
    return c.act({
      op: 'send',
      recipients: keys(to),
      title,
      lane: options?.lane,
      data: options?.access
        ? {
            type: 'request',
            agent: true,
            body,
            project: options.project ?? 'Kite',
            access: options.access,
            targets: keys(options.targets ?? to),
            order: options.steps ? 'sequence' : 'parallel',
            steps: options.steps,
          }
        : { type: 'note', body },
    }) as { lane: string; message: string };
  }
  try {
    const owner = device('Eli'),
      maya = device('Maya Chen'),
      leo = device('Leo Park'),
      noah = device('Noah Brooks'),
      juan = device('Juan Rivera');
    await waitFor(() => clients.every((c) => c.link.state === 'live'));
    for (const friend of clients.slice(1)) {
      const { id, link } = owner.act({ op: 'invite' });
      friend.act({ op: 'claim', link });
      await waitFor(() => owner.data.pending[id]);
      owner.act({ op: 'pair', id, accept: true });
      await waitFor(() => friend.data.contacts[owner.data.me]);
    }
    // TMPDIR can live under a hidden directory. Register only documents we
    // create exclusively in this session, never a path supplied by a client.
    const root = realpathSync(dir);
    const parent = statSync(root, { bigint: true });
    function sample(label: 'Play totals.csv' | 'Launch brief.md', text: string) {
      const path = join(root, label);
      writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
      const file = { path, label, parentDev: String(parent.dev), parentIno: String(parent.ino) };
      if (readFile(file) !== text) throw Error('Could not verify the practice document.');
      return file;
    }
    const source = sample(
      'Play totals.csv',
      'Kite weekly Play export,UTC,Android installs\nDec 7–13,UTC,2120\nDec 14–20,UTC,2438\n',
    );
    const target = sample(
      'Launch brief.md',
      '# Kite · Launch brief\n\n## Week of December 14\nAndroid installs: pending\n\n## Next steps\nFinalize the new welcome flow.\n',
    );
    checkEditPath(target.path);
    owner.store.write((s) => {
      const id = randomUUID();
      s.projects[id] = { id, version: randomUUID(), name: 'Kite', source, target };
      audit(s, s.me, 'Project connected', id, 'Kite');
    });
    function age(lane: string, mins: number, read = true) {
      owner.store.write((s) => {
        const l = s.lanes[lane];
        l.updated = Date.now() - mins * 60000;
        l.messages.forEach((m, i) => (m.at = l.updated - (l.messages.length - 1 - i) * 120000));
        if (read) l.unread = 0;
      });
    }
    const old = message(
      juan,
      [owner],
      'Retrospective notes',
      'I saved the meeting notes. The team agreed to move customer feedback to the top of the brief.',
    );
    await waitFor(() => owner.data.lanes[old.lane]);
    age(old.lane, 1650);
    const done = message(owner, [leo], 'Release checklist', 'What’s left before we cut a build?', {
      access: 'chat',
    });
    await waitFor(() => leo.data.lanes[done.lane]);
    leo.act({
      op: 'reply',
      lane: done.lane,
      task: done.message,
      body: 'The last two checks passed. We’re clear to cut a build after design signs off.',
    });
    await waitFor(() => owner.data.lanes[done.lane].messages.length === 2);
    age(done.lane, 270);
    const away = message(
      owner,
      [juan],
      'Cohort breakdown',
      'Can you check which signup cohort had the highest retention last month?',
      { access: 'chat' },
    );
    await waitFor(() => owner.data.lanes[away.lane].tasks[away.message].progress[juan.data.me].seq);
    age(away.lane, 103);
    // Exercise the same ordered handoff and group release as a real request.
    // These approvals are local to the disposable practice devices.
    const team = message(owner, [maya, leo], 'Search results', searchQuestion, {
      access: 'chat',
      steps: ['Check the API response.', 'Use it to check the iOS layout.'],
    });
    const groupTask = { lane: team.lane, task: team.message };
    for (const peer of [maya, leo]) {
      const task = () => peer.data.lanes[team.lane]?.tasks[team.message];
      await waitFor(() => task() && (peer === maya || task().progress[maya.data.me]?.state === 'complete'));
      await peer.allowAgent({ op: 'allowAgent', ...groupTask, limits: defaults });
      await waitFor(() => task().progress[peer.data.me]?.state === 'review');
      peer.act({ op: 'release', ...groupTask, body: task().draft! });
    }
    await waitFor(() => owner.data.lanes[team.lane].messages.length === 3);
    age(team.lane, 49);
    const example = join(realpathSync(dir), 'Playground');
    let connected = false;
    try {
      if (playground(example)) {
        owner.act({ op: 'project', name: 'Playground', repo: example });
        connected = true;
        // A second, independent checkout lets the sender try a handoff too.
        const remote = join(realpathSync(dir), 'Teammate example');
        if (playground(remote)) {
          const { version } = noah.act({ op: 'project', name: 'Playground', repo: remote });
          await noah.allowFull({
            op: 'full',
            key: owner.data.me,
            versions: [version],
            editVersions: [version],
            patchVersions: [version],
            limits: defaults,
            unlimited: false,
          });
        }
      }
    } catch {
      /* Git is optional in practice. */
    }
    if (connected) {
      const build = message(
        noah,
        [owner],
        'Weekday support',
        'Add isWeekday to the calendar library. Export it, test a weekday and a weekend, and update the guide.',
        { access: 'edit', project: 'Playground' },
      );
      await waitFor(() => owner.data.lanes[build.lane]);
      age(build.lane, 23, false);
    }
    const other = message(
      maya,
      [owner],
      'Onboarding copy',
      'Can you draft a shorter welcome message for first-time users? Two options would help.',
      { access: 'chat', project: 'Kite' },
    );
    await waitFor(() => owner.data.lanes[other.lane]);
    age(other.lane, 17, false);
    const top = message(
      noah,
      [owner],
      'Launch brief',
      'The brief is ready for our weekly update. I’ve added the iOS numbers.',
    );
    const ask = message(
      noah,
      [],
      'Launch brief',
      'Add Android installs and weekly growth to the launch brief.',
      { lane: top.lane, access: 'edit', targets: [owner] },
    );
    await waitFor(() => owner.data.lanes[top.lane]?.tasks[ask.message]);
    age(top.lane, 2, false);
    for (const c of clients.slice(1)) {
      c.events.on('changed', () => {
        if (c.closed) return;
        for (const l of Object.values(c.data.lanes))
          for (const t of Object.values(l.tasks)) {
            if (
              t.progress[c.data.me]?.state !== 'waiting' ||
              t.id === away.message ||
              l.closed ||
              c.data.paused
            )
              continue;
            if (t.request.access === 'chat' && c.data.contacts[t.from] && !c.data.contacts[t.from].blocked)
              c.act({
                op: 'approve',
                lane: l.spec.id,
                task: t.id,
                grant: { scope: 'once', limits: defaults, autoShare: true },
              });
            else
              c.act({
                op: 'reply',
                lane: l.spec.id,
                task: t.id,
                body: 'This practice profile can discuss a launch schedule. Try the incoming launch brief request for a file edit.',
              });
          }
      });
    }
    return { app: owner, close };
  } catch (e) {
    await close();
    throw e;
  }
}
