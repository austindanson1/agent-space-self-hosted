import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// A new distribution must never inherit a different server, identity or grants.
export function userProfile() {
  if (process.env.AGENT_SPACE_HOME) return resolve(process.env.AGENT_SPACE_HOME);
  return process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support', 'Agent Space Self Hosted')
    : join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'agent-space-self-hosted');
}
