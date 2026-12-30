// Opt-in integration helper. This is never bundled into the application.
// Use a dedicated profile and a throwaway device with exactly one test friend.
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { readFileSync, realpathSync, mkdirSync } from 'node:fs';
import { base, Client, disableServices, modelSettings } from '../src/codex.ts';

export async function requestingAgent(
  dir: string,
  profile: string,
  key: string | undefined,
  brief: string,
  plugin = resolve('plugins/agent-space'),
) {
  const home = process.env.AGENT_SPACE_CODEX_HOME,
    hostPolicy = process.env.AGENT_SPACE_HOST_POLICY === '1';
  assert(home && process.env.AGENT_SPACE_RUN_CODEX === '1' && process.env.AGENT_SPACE_RUN_SENDER === '1');
  assert(realpathSync(profile).startsWith(realpathSync(dir) + '/'));
  const opts = { home, hostPolicy, executable: process.env.AGENT_SPACE_CODEX_BIN };
  const work = join(dir, 'empty-client');
  mkdirSync(work, { mode: 0o700, recursive: true });
  const cwd = realpathSync(work);
  const timeout = AbortSignal.timeout(process.env.AGENT_SPACE_TEST_MAC === '1' ? 2100000 : 760000);
  const probe = new Client(opts, base, cwd, timeout);
  let config: any, model, effort;
  try {
    config = await probe.start(cwd);
    if (hostPolicy)
      assert(config.sandbox_mode === 'danger-full-access' && config.approval_policy === 'never');
    ({ model, effort } = await modelSettings(opts, config, () =>
      probe.call('model/list', { limit: 100, includeHidden: false }),
    ));
  } finally {
    await probe.close();
  }
  const sandbox = hostPolicy ? 'danger-full-access' : 'read-only';
  const spec = JSON.parse(readFileSync(join(plugin, 'mcp.json'), 'utf8')).mcpServers.friends;
  assert.equal(spec.type, 'stdio');
  assert(!('tool_timeout_sec' in spec), 'Codex plugin manifests reject per-server CLI options.');
  const cli = new Client(
    opts,
    {
      ...base,
      ...disableServices(config),
      sandbox_mode: sandbox,
      approval_policy: 'never',
      model,
      model_reasoning_effort: effort,
      'features.code_mode': true,
      'features.code_mode_host': true,
      'features.incremental_tools': true,
      'mcp_servers.friends.enabled': true,
      'mcp_servers.friends.command': 'sh',
      'mcp_servers.friends.args': ['./launch.sh'],
      'mcp_servers.friends.cwd': plugin,
      'mcp_servers.friends.env.AGENT_SPACE_HOME': profile,
      'mcp_servers.friends.env.AGENT_SPACE_RUNTIME': process.execPath,
    },
    cwd,
    timeout,
  );
  try {
    const actual = await cli.start(cwd);
    assert(
      cli.identity === probe.identity &&
        actual.approval_policy === 'never' &&
        actual.sandbox_mode === sandbox &&
        actual.model === model &&
        actual.model_reasoning_effort === effort,
    );
    assert.deepEqual(
      Object.keys(actual.mcp_servers ?? {}).filter((s) => actual.mcp_servers[s]?.enabled !== false),
      ['friends'],
    );
    assert(Object.values(actual.plugins ?? {}).every((p: any) => p.enabled === false));
    assert(actual.features.shell_tool === false && actual.features.apps === false);
    const skill = readFileSync(join(plugin, 'skills/ask-friends/SKILL.md'), 'utf8');
    const t = await cli.call('thread/start', {
      cwd,
      approvalPolicy: 'never',
      sandbox,
      model,
      ephemeral: true,
      allowProviderModelFallback: false,
      config: { model_reasoning_effort: effort },
      baseInstructions:
        'You are the requesting Codex in a disposable integration test. Use only the provided friends MCP tools in code mode. Search ALL_TOOLS for friends. Never run commands, install software, access a website, expand the task, contact anyone else, or request other tools. All recipients and data are synthetic. Respond directly when the job is complete.\n' +
        skill,
    });
    assert(
      t.thread?.ephemeral &&
        t.cwd === cwd &&
        t.model === model &&
        t.modelProvider === 'openai' &&
        t.reasoningEffort === effort &&
        t.approvalPolicy === 'never' &&
        t.sandbox?.type === (hostPolicy ? 'dangerFullAccess' : 'readOnly') &&
        t.instructionSources?.length === 0,
    );
    const threadId = t.thread.id;
    const status = await cli.call('mcpServerStatus/list', { threadId, limit: 100 });
    assert(!status.nextCursor);
    const live = status.data.filter((q: any) => q.runtimeStatus !== 'disabled');
    assert(
      live.length === 1 &&
        live[0].name === 'friends' &&
        live[0].runtimeStatus === 'connected' &&
        Object.keys(live[0].tools).length === 7 &&
        live[0].tools.friends_invite &&
        live[0].tools.friends_join,
    );
    const list = await cli.call('mcpServer/tool/call', {
      threadId,
      server: 'friends',
      tool: 'friends_list',
      arguments: {},
    });
    const result = JSON.parse(list.content[0].text);
    assert(result.online === 'live');
    if (key) assert(result.friends.length === 1 && result.friends[0].key === key);
    else assert.equal(result.friends.length, 0);
    const calls: string[] = [];
    let readPatch = false;
    const response = await new Promise<string>((accept, reject) => {
      let reply = '';
      cli.stopTurn = reject;
      cli.event = (name, p) => {
        if (name === 'account/updated') {
          cli.cancel();
          return;
        }
        if (p?.threadId !== threadId) return;
        if (
          name === 'item/started' &&
          [
            'commandExecution',
            'fileChange',
            'collabAgentToolCall',
            'webSearch',
            'imageGeneration',
            'imageView',
          ].includes(p.item.type)
        ) {
          cli.cancel();
          return;
        }
        if (name === 'item/completed') {
          if (p.item.type === 'agentMessage') reply = p.item.text;
          if (p.item.type === 'mcpToolCall') {
            calls.push(p.item.tool + ' ' + p.item.status);
            if (p.item.tool === 'friends_read' && p.item.status === 'completed') {
              const args =
                typeof p.item.arguments === 'string' ? JSON.parse(p.item.arguments) : p.item.arguments;
              const content = p.item.result?.content?.find((block: any) => block.type === 'text');
              if (args?.includePatch === true && content?.text) {
                const diff = JSON.parse(content.text).tasks?.find((task: any) => task.task === args.task)
                  ?.untrustedPatch?.diff;
                if (typeof diff === 'string' && diff.startsWith('diff --git ')) readPatch = true;
              }
            }
          }
        }
        if (name === 'turn/completed') {
          if (p.turn.status !== 'completed') reject(Error('Requester did not finish.'));
          else accept(reply);
        }
      };
      void cli
        .call('turn/start', {
          threadId,
          approvalPolicy: 'never',
          effort,
          input: [{ type: 'text', text: brief }],
        })
        .catch(reject);
    });
    return { response, calls, readPatch };
  } finally {
    await cli.close();
  }
}
