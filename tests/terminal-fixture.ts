import assert from 'node:assert/strict';
import { type Repo, type Build } from '../src/repository.ts';
import { ProjectWorkspace } from '../src/workspace.ts';
import { dependencies } from '../src/terminal.ts';
import { join, resolve } from 'node:path';
import { mkdirSync, writeFileSync, cpSync, symlinkSync, existsSync } from 'node:fs';
import { gitAt } from './repo-fixture.ts';

export const goal =
  'Implement dailyStreak(days: string[]) in the Stats project. Count consecutive distinct UTC dates ending on the newest date. Return 0 for an empty array. Inputs are valid YYYY-MM-DD strings, can repeat and arrive in any order. Export it from the existing public API, keep old behavior, test the edge cases, document one example and run the pnpm build and tests together. Report what you verified.';
export function statsApp(dir: string) {
  const root = join(dir, 'Stats library');
  mkdirSync(join(root, 'src'), { recursive: true });
  const sources: Record<string, string> = {
    'README.md':
      '# Stats\nImport from src/index.ts. Run pnpm run build && pnpm test. Tests exercise compiled JavaScript.\n',
    'src/index.ts': "export {total} from './stats';\n",
    'src/stats.ts': 'export function total(days:string[]){return days.length}\n',
    'stats.test.cjs':
      "const test=require('node:test');\nconst assert=require('node:assert/strict');\nconst {total}=require('./lib/index.js');\ntest('counts repeats',()=>assert.equal(total(['2026-02-01','2026-02-01']),2));\n",
    'package.json': JSON.stringify({
      name: 'stats',
      version: '1.0.0',
      private: true,
      packageManager: 'pnpm@10.22.0',
      scripts: { build: 'tsc -p tsconfig.json', test: 'node --test stats.test.cjs' },
    }),
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        outDir: 'lib',
        rootDir: 'src',
        strict: true,
        types: [],
        target: 'ES2020',
        module: 'commonjs',
        skipLibCheck: true,
      },
      include: ['src'],
    }),
    '.gitignore': 'node_modules/\nlib/\n.env.local\n',
  };
  for (const [file, content] of Object.entries(sources)) writeFileSync(join(root, file), content);
  gitAt(root, 'init', '-q', '-b', 'main');
  gitAt(root, 'add', '.');
  gitAt(root, 'commit', '-qm', 'Stats app');
  mkdirSync(join(root, 'node_modules/.bin'), { recursive: true });
  for (const pkg of ['typescript', '@typescript']) {
    const from = resolve('node_modules', pkg);
    if (existsSync(from)) cpSync(from, join(root, 'node_modules', pkg), { recursive: true });
  }
  symlinkSync('../typescript/bin/tsc', join(root, 'node_modules/.bin/tsc'));
  writeFileSync(join(root, '.env.local'), 'EXAMPLE=untracked-marker\n');
  writeFileSync(join(root, 'README.md'), 'My unfinished note\n');
  writeFileSync(join(root, 'next-week.md'), 'Staged ideas\n');
  gitAt(root, 'add', 'next-week.md');
  return root;
}

export async function verifyStats(repo: Repo, build: Build) {
  const w = new ProjectWorkspace(repo, build.project, true, build, AbortSignal.timeout(35000));
  w.enableTerminal(dependencies(repo), () => {});
  const verify = await w.shell(
    "pnpm run build && pnpm test && node -e \"const {dailyStreak:s,total}=require('./lib/index'),a=require('node:assert/strict');a.equal(s([]),0);a.equal(s(['2024-03-01','2024-02-28','2024-02-29','2024-02-29']),3);a.equal(s(['2026-01-01','2025-12-31','2025-12-29']),2);a.equal(total(['x','x']),2);console.log('independent-ok')\"",
  );
  assert.equal(verify.receipt.exit, 0);
  assert.match(verify.output, /independent-ok/);
}
