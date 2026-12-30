import { codexPath } from './codex-path.ts';
import { connectPlugin, finishSetup, readInvitation } from './onboard.ts';
import { requestLocal } from './agent-wire.ts';
import { join, resolve } from 'node:path';
import { userProfile } from './paths.ts';
import { bindMac } from './mac-template.ts';
import { bindRepo } from './repository.ts';
import { install, pluginStatus } from './install.ts';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { privateDir, ready } from './identity.ts';
import { Companion } from './companion.ts';
import { watchAvailability } from './native-availability.ts';
import { NativeApprovals } from './native-approvals.ts';
import { LocalCodex } from './direct.ts';
import { runningMacRelease } from './mac-release.ts';
import { CodexRunner } from './codex.ts';
import { listenRelay } from '../relay/node.ts';
import { practice } from './practice.ts';
import { interfaceServer } from './http.ts';
import { agentServer, safeError } from './agent-api.ts';
import { runMcp } from './mcp.ts';
import { assert } from './protocol.ts';
import { runnerHome, localInstructions, separateProfile } from './profile.ts';

const help =
  'Agent Space\n\n' +
  '  start     Open the local inbox in a browser. Confirm access in this terminal.\n' +
  '  demo      Use temporary practice profiles with no model calls.\n' +
  '  mcp       Connect Codex via stdio to the running companion.\n' +
  '  setup     Connect an open app, install the plugin and optionally join. --name <first name> [--invite-stdin] [--portable]\n' +
  '  invite    Prepare a private prompt. --submission <unique id> (print only for the intended recipient).\n' +
  '  join      Request pairing using a prompt on standard input. No access granted.\n' +
  '  install   Install the companion plugin in the local Codex CLI.\n' +
  '  isolate   Link a separate Codex profile for custom access.\n' +
  '  project-mac <project path> <template> <Tart storage> <Tart executable>  Link a clean, stopped local VM.\n' +
  '  unlink-mac <project path>  Remove its machine binding.\n' +
  '  doctor    Check the local Codex CLI and ChatGPT sign-in.\n' +
  '  relay     Self-host an encrypted mailbox (127.0.0.1:4761).\n\n' +
  'Options: --home <profile> --port <port> --relay <wss://host/> --host <relay-bind-address>\n' +
  'See README.md for authentication, model isolation, relay TLS and deployment.';
async function confirm() {
  if (!process.stdin.isTTY) return false;
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const a = await terminal.question(
      'Did you open the local Agent Space window just now? Type yes to let it manage this profile. ',
      { signal: AbortSignal.timeout(45000) },
    );
    return a.trim() === 'yes';
  } catch {
    return false;
  } finally {
    terminal.close();
  }
}
type Shutdown = () => Promise<void>;
function serve(close: Shutdown, native = false, approvals?: NativeApprovals, app?: Companion) {
  let stopped = false;
  let stopWatching: (() => void) | undefined;
  async function stop() {
    if (stopped) return;
    stopped = true;
    stopWatching?.();
    approvals?.close();
    if (native) process.stdin.pause();
    try {
      await close();
    } catch {
      process.exitCode = 1;
    }
  }
  // npm and the terminal may both forward the same interrupt. Keep the
  // idempotent stop handler installed until the listeners and files close.
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('SIGHUP', stop);
  if (native) {
    const commands = createInterface({ input: process.stdin });
    commands.once('close', stop);
    commands.on('line', (line) => {
      if (stopped) return;
      if (line === 'quit') void stop();
      else if (line === 'watch-approvals') approvals?.start();
      else if (line === 'watch-availability' && app && !app.demo)
        stopWatching ??= watchAvailability(app, (frame) => process.stdout.write(frame + '\n'));
      else if (line === 'resume-connection' && app && !app.demo) app.link.resume();
      else if (/^allow-once [a-f0-9]{64}$/.test(line)) void approvals?.allowOnce(line.slice(11));
    });
  }
}
async function main() {
  const { positionals, values: v } = parseArgs({
    options: {
      home: { type: 'string' },
      name: { type: 'string' },
      submission: { type: 'string' },
      portable: { type: 'boolean' },
      'invite-stdin': { type: 'boolean' },
      'invite-fd3': { type: 'boolean' },
      port: { type: 'string' },
      host: { type: 'string' },
      relay: { type: 'string' },
      native: { type: 'boolean' },
      'existing-only': { type: 'boolean' },
      'host-policy': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
  });
  const command = positionals[0];
  if (v.help || !command) {
    console.log(help);
    return;
  }
  if (['setup', 'invite', 'join'].includes(command))
    assert(positionals.length === 1, 'Keep the invitation out of command arguments. Use standard input.');
  const profile = resolve(v.home ?? userProfile());
  const port = Number(v.port ?? (command === 'relay' ? 4761 : 0));
  assert(Number.isInteger(port) && port >= 0 && port <= 65535, 'Choose a valid port.');
  process.umask(0o077);
  if (command === 'project-mac' || command === 'unlink-mac') {
    assert(
      positionals.length === (command === 'project-mac' ? 5 : 2),
      'Check project-mac arguments with --help.',
    );
    const [, root, template, storage, tart] = positionals;
    const config = bindMac(
      profile,
      bindRepo(resolve(root)),
      command === 'project-mac' ? { template, storage: resolve(storage), tart: resolve(tart) } : undefined,
    );
    console.log(
      config
        ? 'Linked the private Mac. Select Project Mac for a friend to allow work.'
        : 'Machine unlinked. Review existing permissions in Agent Space.',
    );
    return;
  }
  if (['doctor', 'start', 'setup', 'install', 'refresh-plugin', 'isolate', 'codex-path'].includes(command))
    process.env.AGENT_SPACE_CODEX_BIN = codexPath();
  if (command === 'codex-path') {
    console.log(process.env.AGENT_SPACE_CODEX_BIN);
    return;
  }
  if (command === 'refresh-plugin') {
    assert(v.native && process.env.AGENT_SPACE_NATIVE === '1', 'Use the Mac app.');
    if (existsSync(join(profile, 'identity.key')) && (await pluginStatus(profile)) === 'update')
      install(profile, true);
    return;
  }
  if (command === 'install') {
    install(profile);
    return;
  }
  if (command === 'invite' || command === 'join') {
    assert(existsSync(profile), 'Open Agent Space first.');
    process.chdir(profile);
    const result =
      command === 'invite'
        ? await requestLocal('friends_invite', { submission: v.submission })
        : await requestLocal('friends_join', { invite: readInvitation(0) });
    console.log(JSON.stringify(result));
    return;
  }
  if (command === 'mcp') {
    assert(existsSync(profile), 'Open Agent Space first.');
    process.chdir(profile);
    await runMcp();
    return;
  }
  if (command === 'relay') {
    const dir = join(profile, 'relay');
    privateDir(dir);
    const server = await listenRelay(join(dir, 'mailbox.sqlite'), port, v.host || '127.0.0.1');
    console.log('Listening on ' + server.url);
    serve(server.close);
    return;
  }
  const runner = new CodexRunner({
    hostPolicy: !!v['host-policy'] || process.env.AGENT_SPACE_HOST_POLICY === '1',
    executable: process.env.AGENT_SPACE_CODEX_BIN,
    home: runnerHome(profile),
    model: process.env.AGENT_SPACE_MODEL,
    effort: process.env.AGENT_SPACE_EFFORT,
  });
  runner.direct = new LocalCodex({
    localApp: runningMacRelease(
      command === 'start' && !!v.native && process.platform === 'darwin',
      process.env,
    ),
    hostPolicy: !!v['host-policy'] || process.env.AGENT_SPACE_HOST_POLICY === '1',
    executable: process.env.AGENT_SPACE_CODEX_BIN,
    cwd: process.env.AGENT_SPACE_START_DIR,
    profile,
  });
  if (command === 'isolate') {
    await separateProfile(profile, runner, AbortSignal.timeout(210000), !v['existing-only']);
    console.log('Separate profile linked. Restart Agent Space to use it.');
    return;
  }
  if (command === 'doctor') {
    await runner.direct.account();
    console.log(
      'Signed in with ChatGPT · Direct messages use your Codex' +
        (runner.separate ? ' · Custom access uses a separate profile' : ''),
    );
    return;
  }
  let invitation: string | undefined;
  if (command === 'setup') {
    assert(!v.native && !(v['invite-fd3'] && v['invite-stdin']), 'Choose a single source for your invite.');
    invitation = v['invite-stdin'] ? readInvitation(0) : v['invite-fd3'] ? readInvitation(3) : undefined;
    privateDir(profile);
    process.chdir(profile);
    await runner.direct.account();
    await connectPlugin(profile);
    if (!v.portable) {
      console.log(JSON.stringify(await finishSetup(v.name, invitation)));
      return;
    }
  }
  assert(
    command === 'setup' || command === 'start' || command === 'demo',
    'Use --help for available commands.',
  );
  const demo = command === 'demo';
  if (v.native)
    assert(!process.stdout.isTTY && process.env.AGENT_SPACE_NATIVE === '1', 'Launch the desktop app.');
  await ready;
  let app: Companion | undefined, closeDevice: Shutdown | undefined, closeAgent: Shutdown | undefined;
  try {
    if (!demo || v.home) {
      privateDir(profile);
      process.chdir(profile);
      closeAgent = await agentServer(() => app);
    }
    if (demo) {
      const sandbox = await practice();
      app = sandbox.app;
      closeDevice = sandbox.close;
    } else {
      app = new Companion(profile, v.relay ?? process.env.AGENT_SPACE_RELAY ?? '', '', runner);
      closeDevice = () => app!.close();
      app.start();
    }
    if (command === 'setup') console.log(JSON.stringify(await finishSetup(v.name, invitation)));
    const approvals =
      v.native && !demo
        ? new NativeApprovals(app, (frame) => process.stdout.write(JSON.stringify(frame) + '\n'))
        : undefined;
    const web = await interfaceServer(app, {
      port,
      assets: join(__dirname, 'public'),
      login: confirm,
      plugin: () => pluginStatus(profile),
      localInstructions: () => localInstructions(runner.options.home),
      isolate: (signal) => separateProfile(profile, runner, signal, true),
      standaloneDemo: demo,
      native: v.native,
      practiceMode: (active) => approvals?.setPractice(active),
    });
    serve(
      async () => {
        await web.close();
        await closeAgent?.();
        await closeDevice?.();
      },
      v.native,
      approvals,
      app,
    );
    if (v.native) {
      // An inherited pipe, owned by the app, is the only native bootstrap channel.
      process.stdout.write(JSON.stringify({ origin: web.origin, session: web.session }) + '\n');
    } else {
      console.log((demo ? 'Practice' : 'Agent Space') + '  ' + web.origin + '/');
      if (!demo) console.log('Open this address on this device, then confirm access here.');
    }
  } catch (e) {
    await closeAgent?.();
    await closeDevice?.();
    throw e;
  }
}
void main().catch((e) => {
  console.error('Agent Space: ' + safeError(e));
  process.exitCode = 1;
});
