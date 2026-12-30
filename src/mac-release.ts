import manifest from '../package.json' with { type: 'json' };

export type MacRelease = Readonly<{ version: string; build: string }>;

// Use the same conversion when packaging the Mac app and checking its local report.
export function releaseBuild(version: string) {
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version)) throw Error('Invalid Mac release version.');
  const [major, minor, patch] = version.split('.').map(Number);
  return String(major * 1000000 + minor * 1000 + patch);
}

// Only the local app launches this service. A stale plugin, an update URL or
// a version quoted by the requester cannot supply the running bundle version.
export function runningMacRelease(native: boolean, env: NodeJS.ProcessEnv): MacRelease | undefined {
  if (!native || env.AGENT_SPACE_NATIVE !== '1') return;
  const version = env.AGENT_SPACE_MAC_VERSION;
  const build = env.AGENT_SPACE_MAC_BUILD;
  if (version !== manifest.version || build !== releaseBuild(version)) return;
  return Object.freeze({ version, build });
}
