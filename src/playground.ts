import { spawnSync } from 'node:child_process';
import { initializeSample } from './repository.ts';

export const exampleFiles = {
  'README.md':
    '# Calendar playground\n\nA small UTC calendar library. Import from src/index.mjs.\n\n## daysBetween\n\nUse daysBetween("2026-12-01", "2026-12-03") to get the elapsed days, here 2. Both inputs use YYYY-MM-DD.\n\nRun tests with node --test.\n',
  'src/index.mjs': "export { daysBetween } from './calendar.mjs';\n",
  'src/calendar.mjs':
    'export function daysBetween(start, end) {\n  return Math.round((Date.parse(end) - Date.parse(start)) / 86400000);\n}\n',
  'calendar.test.mjs':
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { daysBetween } from './src/index.mjs';\n\ntest('elapsed days', () => {\n  assert.equal(daysBetween('2026-12-01', '2026-12-03'), 2);\n});\n",
};

export function playground(root: string) {
  if (
    process.platform === 'darwin' &&
    spawnSync('/usr/bin/xcode-select', ['-p'], { stdio: 'ignore', timeout: 2000 }).status !== 0
  )
    return false;
  initializeSample(root, exampleFiles);
  return true;
}

// Scripted practice only. The Git changes and isolated test are real.
export const practiceFeature = {
  message:
    'Added isWeekday to the calendar API, covered Saturday and Monday in UTC, and updated the guide.',
  needsInput: false,
  inspect: [],
  changes: [
    {
      action: 'replace',
      path: 'src/calendar.mjs',
      find: '}\n',
      content:
        '}\n\nexport function isWeekday(isoDate) {\n  const day = new Date(isoDate).getUTCDay();\n  return day >= 1 && day <= 5;\n}\n',
    },
    {
      action: 'replace',
      path: 'src/index.mjs',
      find: '{ daysBetween }',
      content: '{ daysBetween, isWeekday }',
    },
    {
      action: 'create',
      path: 'weekday.test.mjs',
      find: '',
      content:
        "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { isWeekday } from './src/index.mjs';\n\ntest('weekdays use UTC', () => {\n  assert.equal(isWeekday('2026-12-19'), false);\n  assert.equal(isWeekday('2026-12-21'), true);\n});\n",
    },
    {
      action: 'replace',
      path: 'README.md',
      find: 'Run tests with',
      content:
        '## isWeekday\n\nUse isWeekday("2026-12-19") to check a UTC date. Saturday returns false.\n\nRun tests with',
    },
  ],
};
