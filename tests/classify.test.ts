import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify } from '../core/classify.js';
import { defaults, estimate, hours } from '../core/config.js';
import { taskSchema } from '../core/transfer.js';
import type { Commit, Project } from '../core/types.js';

const project: Project = {
  id: 'project',
  path: '/project',
  commonDir: '/project/.git',
  name: 'Project',
  included: true,
  branches: [],
  discoveredAt: '2026-11-27T12:00:00Z',
};
function change(paths: string[]): Commit {
  return {
    hash: 'a'.repeat(40),
    parents: ['b'.repeat(40)],
    authorDate: project.discoveredAt,
    committerDate: project.discoveredAt,
    subject: 'Add account management',
    body: '',
    fingerprint: 'change',
    tree: 'c'.repeat(40),
    discoveredAt: project.discoveredAt,
    files: paths.map((path) => ({ path, added: 1, deleted: 0 })),
  };
}

test('bulk supporting files and minor categories stay in one main category', () => {
  const paths = [
    ...Array.from({ length: 4 }, (_, i) => `api/account-${i}.ts`),
    'src/Account.tsx',
    ...Array.from({ length: 20 }, (_, i) => `tests/account-${i}.test.ts`),
    ...Array.from({ length: 20 }, (_, i) => `docs/account-${i}.md`),
    '.github/workflows/deploy.yaml',
  ];
  const settings = defaults();
  const tasks = classify(change(paths), project, settings);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].category, 'backend');
  assert.deepEqual(new Set(tasks[0].paths), new Set(paths));
  assert.equal(hours(tasks[0]), estimate(settings.rules.backend).rounded);
});

test('at most two substantial categories divide one project estimate without extra rounding', () => {
  const paths = [
    'api/accounts.ts',
    'api/profile.ts',
    'api/settings.ts',
    'src/Account.tsx',
    'src/Profile.tsx',
    'src/Settings.tsx',
    'package.json',
    'integrations/provider.ts',
    'core/config.ts',
    'tests/account.test.ts',
    'README.md',
    '.github/workflows/deploy.yaml',
  ];
  const settings = defaults();
  const rule = { ...settings.rules.backend, implementation: 3.1 };
  const tasks = classify(change(paths), { ...project, rules: { backend: rule } }, settings);
  assert.deepEqual(
    tasks.map((task) => task.category),
    ['backend', 'small-ui'],
  );
  assert.equal(
    tasks.reduce((n, task) => n + hours(task), 0),
    estimate(rule).rounded,
  );
  for (const field of ['implementation', 'testing', 'deployment', 'rounded'] as const)
    assert.equal(
      tasks.reduce((n, task) => n + task.estimate[field], 0),
      estimate(rule)[field],
    );
  assert.deepEqual(tasks.map(hours), [2.5, 2.5]);
  assert.equal(tasks[0].paths.length + tasks[1].paths.length, paths.length);
  assert.deepEqual(new Set(tasks.flatMap((task) => task.paths)), new Set(paths));
  for (const task of tasks) assert.equal(taskSchema.parse(task).estimate.rounded, 2.5);
  assert.ok(tasks[0].paths.includes('tests/account.test.ts'));
  assert.deepEqual(tasks[1].paths, paths.slice(3, 6));
});

test('ambiguous changes and supporting-only changes prefer a single category', () => {
  for (const paths of [
    ['api/a.ts', 'src/A.tsx', 'package.json', 'integrations/a.ts'],
    ['tests/a.test.ts', 'README.md', '.github/workflows/deploy.yaml'],
  ])
    assert.equal(classify(change(paths), project, defaults()).length, 1);
});

test('large setup imports and UI features keep one category', () => {
  const paths = Array.from({ length: 20 }, (_, i) => `src/Component${i}.tsx`);
  const initial = { ...change(paths), parents: [] };
  assert.deepEqual(
    classify(initial, project, defaults()).map((task) => task.category),
    ['setup'],
  );
  assert.deepEqual(
    classify(change(paths), project, defaults()).map((task) => task.category),
    ['ui-feature'],
  );
  assert.equal(classify({ ...change(paths), parents: ['a', 'b'] }, project, defaults()).length, 0);
});
