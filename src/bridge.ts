// This is the entire executable entry point inside the plugin. No file editor or admin interface.
import { runMcp } from './mcp.ts';
import { userProfile } from './paths.ts';
async function main() {
  const dir = userProfile();
  try {
    process.chdir(dir);
  } catch {
    // A plugin can start earlier than the companion. Never use an arbitrary working directory.
    throw Error('Open the companion before starting this plugin.');
  }
  await runMcp();
}
main().catch(() => {
  console.error('Open Agent Space and reconnect the plugin.');
  process.exitCode = 1;
});
