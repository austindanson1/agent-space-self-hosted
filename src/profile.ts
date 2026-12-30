import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { CodexRunner } from './codex.ts';
import { privateDir } from './identity.ts';
import { assert } from './protocol.ts';

const marker = 'use-separate-profile';
export function runnerHome(profile: string) {
  if (existsSync(join(profile, marker))) return join(profile, 'runner');
  return process.env.AGENT_SPACE_CODEX_HOME || undefined;
}
export function localInstructions(home?: string) {
  const dir = home || process.env.CODEX_HOME || join(homedir(), '.codex');
  return ['AGENTS.md', 'AGENTS.override.md'].some((name) => existsSync(join(dir, name)));
}

// Use Codex's own login flow. Agent Space never reads, copies or handles a token.
// No login changes take effect until both owner and workspace match.
export async function separateProfile(
  profile: string,
  runner: CodexRunner,
  signal: AbortSignal,
  openBrowser: boolean,
) {
  const home = join(profile, 'runner');
  const { executable, hostPolicy } = runner.options;
  const owner = await new CodexRunner({ executable }).account();
  privateDir(profile);
  privateDir(home);
  assert(!localInstructions(home), 'Remove local instructions from the separate profile first.');
  const config = join(home, 'config.toml');
  if (!existsSync(config)) {
    assert(!hostPolicy, 'Configure your dedicated host policy before linking this profile.');
    writeFileSync(config, 'sandbox_mode = "read-only"\napproval_policy = "never"\n', {
      mode: 0o600,
      flag: 'wx',
    });
  }
  const isolated = new CodexRunner({ ...runner.options, home });
  let current: string | undefined;
  try {
    current = await isolated.account();
  } catch (e) {
    if (!openBrowser || !(e instanceof Error && e.message.includes('Sign in to the Codex CLI'))) throw e;
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const child = spawn(executable || 'codex', ['login'], {
        cwd: home,
        stdio: 'ignore',
        env: { ...process.env, CODEX_HOME: home },
        timeout: 180000,
        signal,
      });
      child.once('error', () => reject(Error('Codex login could not start. Check the CLI.')));
      child.once('close', (code) =>
        code === 0 ? resolve() : reject(Error('Sign-in didn’t finish. Try again.')),
      );
    });
    current = await isolated.account();
  }
  signal.throwIfAborted();
  assert(
    current === owner && current === (await new CodexRunner({ executable }).account()),
    'Use the same ChatGPT account and workspace in both sign-ins.',
  );
  signal.throwIfAborted();
  if (!existsSync(join(profile, marker)))
    writeFileSync(join(profile, marker), '1\n', { flag: 'wx', mode: 0o600 });
  runner.options.home = home;
}
