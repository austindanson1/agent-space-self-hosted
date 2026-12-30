import { build } from 'esbuild';
import { notices } from './notices.mjs';
import { mkdir, copyFile, chmod, readFile } from 'node:fs/promises';
await mkdir('dist/public', { recursive: true });
const offlineMac = await readFile('macos/OfflineMac.c', 'utf8');
const screen = await readFile('macos/ProjectScreen.swift', 'utf8');
const [plugin, cli, ui, relay] = await Promise.all([
  build({
    metafile: true,
    entryPoints: ['src/bridge.ts'],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    outfile: 'plugins/agent-space/bridge.cjs',
    legalComments: 'eof',
  }),
  build({
    metafile: true,
    entryPoints: ['src/cli.ts'],
    define: {
      AGENT_SPACE_SCREEN_SOURCE: JSON.stringify(screen),
      AGENT_SPACE_OFFLINE_SOURCE: JSON.stringify(offlineMac),
      'import.meta.url': 'undefined',
    },
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'cjs',
    outfile: 'dist/cli.cjs',
    banner: { js: '#!/usr/bin/env node' },
    packages: 'bundle',
    external: ['bufferutil', 'utf-8-validate'],
    legalComments: 'eof',
  }),
  build({
    metafile: true,
    entryPoints: ['ui/app.tsx'],
    bundle: true,
    platform: 'browser',
    target: ['safari17', 'chrome120'],
    format: 'esm',
    external: ['/inter.woff2'],
    outfile: 'dist/public/app.js',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    minify: true,
    legalComments: 'eof',
  }),
  build({
    metafile: true,
    entryPoints: ['relay/standalone.ts'],
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'cjs',
    outfile: 'dist/relay.cjs',
    banner: { js: '#!/usr/bin/env node' },
    external: ['bufferutil', 'utf-8-validate'],
    legalComments: 'eof',
  }),
  copyFile(
    'node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
    'dist/public/inter.woff2',
  ),
  ...['index.html', 'icon.svg'].map((f) => copyFile('ui/' + f, 'dist/public/' + f)),
]);
await chmod('dist/cli.cjs', 0o755);
await chmod('dist/relay.cjs', 0o755);
await notices(plugin, 'plugins/agent-space/NOTICES.txt');
await notices(relay, 'dist/RELAY-NOTICES.txt');
await notices(
  { metafile: { outputs: { ...ui.metafile.outputs, ...cli.metafile.outputs } } },
  'dist/NOTICES.txt',
  ['node_modules/@fontsource-variable/inter'],
);
