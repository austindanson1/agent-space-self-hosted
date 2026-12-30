import { join, resolve } from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, readFileSync, writeFileSync, cpSync, existsSync } from 'node:fs';
import { assert } from './protocol.ts';
import { privateDir } from './identity.ts';
import app from '../package.json' with { type: 'json' };
import { releaseBuild } from './mac-release.ts';
const manifest = '.agents/plugins/marketplace.json';

// Upgrade in place. Two marketplace registrations pointing to the same profile
// would advertise two tools under the same name and could start duplicate work.
export function pluginRoute(profile: string) {
  const file = join(profile, 'marketplace', manifest);
  let slug = 'agent-space';
  if (existsSync(file)) {
    const entry = JSON.parse(readFileSync(file, 'utf8'));
    if (entry.name === 'codex-friends-local') slug = 'codex-friends';
    assert(
      entry.name === slug + '-local' &&
        entry.plugins?.length === 1 &&
        entry.plugins[0]?.name === slug &&
        entry.plugins[0]?.source?.source === 'local' &&
        entry.plugins[0]?.source?.path === './plugins/' + slug,
      'This local marketplace is managed elsewhere. Check it before continuing.',
    );
  }
  const name = slug + '-local';
  return { name, slug, pluginId: slug + '@' + name };
}
export type PluginState = 'installed' | 'missing' | 'disabled' | 'update' | 'other' | 'unavailable';

export function describePlugin(profile: string, list: unknown): PluginState {
  const { slug, pluginId } = pluginRoute(profile);
  const entries = (list as any)?.installed;
  if (!Array.isArray(entries)) return 'unavailable';
  const p = entries.find((r: any) => r?.pluginId === pluginId);
  if (!p || p.installed === false) return 'missing';
  const dir = join(profile, 'marketplace', 'plugins', slug);
  if (p.source?.source !== 'local' || p.source.path !== dir) return 'other';
  if (p.enabled !== true) return 'disabled';
  if (p.version !== app.version) return 'update';
  try {
    const conf = JSON.parse(readFileSync(join(dir, 'mcp.json'), 'utf8')).mcpServers.friends;
    if (
      conf.env.AGENT_SPACE_HOME !== profile ||
      conf.env.AGENT_SPACE_RUNTIME !== process.execPath ||
      !existsSync(join(dir, 'bridge.cjs'))
    )
      return 'update';
    return 'installed';
  } catch {
    return 'update';
  }
}

// Listing all marketplaces can block on remote catalogs. Read only our local entry.
export async function pluginStatus(profile: string): Promise<PluginState> {
  try {
    const { name } = pluginRoute(profile);
    const { stdout } = await promisify(execFile)(
      process.env.AGENT_SPACE_CODEX_BIN || 'codex',
      ['plugin', 'list', '--marketplace', name, '--json'],
      { cwd: profile, timeout: 12000, maxBuffer: 1024 * 1024, encoding: 'utf8' },
    );
    return describePlugin(profile, JSON.parse(stdout));
  } catch {
    return 'unavailable';
  }
}
export function canRefresh(profile: string, list: unknown) {
  if (describePlugin(profile, list) !== 'update') return false;
  const { pluginId } = pluginRoute(profile);
  const version = (list as any).installed.find((r: any) => r.pluginId === pluginId)?.version;
  return (
    typeof version === 'string' &&
    /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version) &&
    Number(releaseBuild(version)) < Number(releaseBuild(app.version))
  );
}

export function install(profile: string, refreshOnly = false) {
  const source = existsSync(join(__dirname, 'marketplace'))
    ? join(__dirname, 'marketplace')
    : resolve(__dirname, '..');
  const dir = join(profile, 'marketplace');
  privateDir(profile);
  privateDir(dir);
  const { name, slug, pluginId } = pluginRoute(profile);
  const cli = process.env.AGENT_SPACE_CODEX_BIN || 'codex';
  const run = (...args: string[]) => {
    const r = spawnSync(cli, ['plugin', ...args, '--json'], {
      encoding: 'utf8',
      cwd: profile,
      timeout: 60000,
      maxBuffer: 8_000_000,
    });
    assert(
      !r.error && r.status === 0,
      'Codex could not complete plugin setup. Check the CLI and existing local marketplaces.',
    );
    return r.stdout;
  };
  const marketplaces = JSON.parse(run('marketplace', 'list')).marketplaces;
  assert(Array.isArray(marketplaces), 'Check Codex marketplace settings.');
  const existing = marketplaces.find((entry: any) => entry.name === name);
  if (refreshOnly && !existing) return;
  if (existing) {
    assert(
      existing.root === dir && existing.marketplaceSource?.sourceType === 'local',
      'A different marketplace already uses this name. Check it before continuing.',
    );
    const current = JSON.parse(run('list', '--marketplace', name));
    if (refreshOnly && !canRefresh(profile, current)) return;
    const status = describePlugin(profile, current);
    assert(
      status !== 'disabled' && status !== 'other' && status !== 'unavailable',
      'Check the installed plugin in Codex first.',
    );
  }
  const plugin = join(dir, 'plugins', slug);
  mkdirSync(join(dir, '.agents', 'plugins'), { recursive: true, mode: 0o700 });
  const catalog = JSON.parse(readFileSync(join(source, manifest), 'utf8'));
  catalog.name = name;
  catalog.plugins[0].name = slug;
  catalog.plugins[0].source.path = './plugins/' + slug;
  writeFileSync(join(dir, manifest), JSON.stringify(catalog, null, 2) + '\n');
  cpSync(join(source, 'plugins', 'agent-space'), plugin, { recursive: true });
  const metadata = join(plugin, 'plugin.json');
  const definition = JSON.parse(readFileSync(metadata, 'utf8'));
  definition.name = slug;
  writeFileSync(metadata, JSON.stringify(definition, null, 2) + '\n');
  assert(existsSync(join(plugin, 'bridge.cjs')), 'Build the plugin before installing.');
  const file = join(plugin, 'mcp.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  config.mcpServers.friends.command = 'sh';
  config.mcpServers.friends.args = ['${PLUGIN_ROOT}/launch.sh'];
  config.mcpServers.friends.env = { AGENT_SPACE_HOME: profile, AGENT_SPACE_RUNTIME: process.execPath };
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
  if (!existing) run('marketplace', 'add', dir);
  run('add', pluginId);
  const list = JSON.parse(run('list', '--marketplace', name));
  assert(
    describePlugin(profile, list) === 'installed',
    'The local plugin is disabled. Check Codex settings.',
  );
  console.log('Agent Space installed. Open a new Codex chat to use the plugin.');
}
