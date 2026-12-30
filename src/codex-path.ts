import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// The desktop app may be current even if a much older npm shim wins in a
// terminal. Use the same resolver during setup, for the plugin, and on relaunch.
const openAI =
  'anchor apple generic and identifier "codex" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "2DC432GLL2"';

function checkBundled(executable: string) {
  const ok = (bin: string, args: string[]) =>
    spawnSync(bin, args, { stdio: 'ignore', timeout: 12000 }).status === 0;
  return (
    ok('/usr/bin/codesign', ['--verify', '--strict', '-R=' + openAI, executable]) &&
    ok('/usr/sbin/spctl', ['--assess', '--type', 'execute', executable])
  );
}

export function macCodex(
  roots: string[],
  present = (path: string) => existsSync(path),
  accepted = checkBundled,
) {
  for (const base of roots) {
    for (const relative of [
      'ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
      'Codex.app/Contents/Resources/codex',
    ]) {
      const path = join(base, relative);
      if (!present(path)) continue;
      if (!accepted(path))
        throw Error(
          'Could not verify the bundled Codex CLI. Update the official desktop app and retry. Keep macOS protections on.',
        );
      return path;
    }
  }
}

export function codexPath(
  platform = process.platform,
  override = process.env.AGENT_SPACE_CODEX_BIN,
  home = homedir(),
  search = process.env.PATH || '',
) {
  // Explicit local choices are for managed installations and test profiles only.
  if (override) return override;
  if (platform !== 'darwin') return 'codex';
  const bundled = macCodex(['/Applications', join(home, 'Applications')]);
  if (bundled) return bundled;
  // Only fall back to a standalone CLI when neither desktop app supplies one.
  for (const dir of [
    ...search.split(':'),
    join(home, '.local/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]) {
    if (!dir.startsWith('/')) continue;
    const path = join(dir, 'codex');
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      /* Not installed in this directory. */
    }
  }
  return 'codex';
}
