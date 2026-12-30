import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { world } from './helpers.ts';
import { CodexRunner } from '../src/codex.ts';
import { agentServer } from '../src/agent-api.ts';
import { attention } from '../src/attention.ts';
import { validateRelay } from '../src/protocol.ts';
import { requestingAgent } from './requester.ts';

test(
  'a live requester answers a live receiver’s scope question and uses the result without a human in the middle',
  { skip: process.env.AGENT_SPACE_RUN_SENDER !== '1', timeout: 850000 },
  async (t) => {
    const home = process.env.AGENT_SPACE_CODEX_HOME;
    assert(home && process.env.AGENT_SPACE_RUN_CODEX === '1');
    const receiver = new CodexRunner({
      home,
      hostPolicy: process.env.AGENT_SPACE_HOST_POLICY === '1',
      executable: process.env.AGENT_SPACE_CODEX_BIN,
    });
    const { a, b, dir, c } = await world(
      t,
      receiver,
      process.env.AGENT_SPACE_TEST_RELAY ? validateRelay(process.env.AGENT_SPACE_TEST_RELAY) : undefined,
    );
    const profile = join(dir, 'Elijah');
    const stop = await agentServer(() => a, join(profile, 'friends.sock'));
    t.after(stop);
    const source = join(dir, 'store.csv');
    writeFileSync(source, 'store,prior_week,current_week\nAndroid,2400,3000\niOS,2000,2100\n');
    const { version } = b.act({ op: 'project', name: 'Store', source });
    await b.allowFull({
      op: 'full',
      key: a.data.me,
      versions: [version],
      unlimited: false,
      limits: b.data.limits,
    });
    let flashed = false;
    b.events.on('changed', () => {
      if (!b.closed && attention(b.view()).badge) flashed = true;
    });
    const start = Date.now();
    const { response, calls } = await requestingAgent(
      dir,
      profile,
      b.data.me,
      'I need one line for our weekly update. Use the Agent Space plugin to ask Maya’s agent privately with read access on Store. Send this exact brief first without giving the platform yet: "Compare one platform’s current and prior weekly installs. Before calculating, ask my agent which platform to use. After it answers, return only the requested platform, the two figures and percentage growth." If her agent asks, you know I want Android. Tell it that through friends_answer in the same task. Then write my one-line update, including the current number and percent increase, in your own words. No other actions.',
    );
    const lanes = Object.values(a.data.lanes);
    t.diagnostic(
      'Requester tool events ' +
        calls.join(', ') +
        ' · conversations ' +
        lanes.length +
        ' · receiving turns ' +
        b.data.runs.length +
        ' · ' +
        (Date.now() - start) +
        ' ms',
    );
    assert.equal(lanes.length, 1);
    const [lane] = lanes;
    const [task] = Object.values(lane.tasks);
    assert.equal(Object.keys(lane.tasks).length, 1);
    assert.equal(task.progress[b.data.me].state, 'complete');
    assert(lane.messages.some((m) => m.status === 'question'));
    assert(
      lane.messages.some(
        (m) => m.from === a.data.me && m.statusFor === task.id && m.agent && /Android/i.test(m.body),
      ),
    );
    assert.equal(b.data.runs.length, 2);
    assert.equal(new Set(b.data.runs.map((r) => r.grant)).size, 1);
    assert(!flashed && attention(a.view()).badge === 0);
    assert.equal(Object.keys(c.data.lanes).length, 0);
    assert(
      /3[,\s]?000/.test(response) && /25\s*%/.test(response) && /android/i.test(response),
      'Requester did not deliver the expected update.',
    );
    assert(!response.includes(dir));
    t.diagnostic(
      'Original agent reported the correct platform, 3,000 installs and 25% growth. One assignment, one grant, no owner prompt.',
    );
  },
);
