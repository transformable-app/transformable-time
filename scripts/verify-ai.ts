import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, id } from '../core/store.js';
import { defaults, estimate } from '../core/config.js';
import { models, propose } from '../core/ai.js';
const directory = await mkdtemp(join(tmpdir(), 'transformable-time-ai-'));
const store = new Store(join(directory, 'ledger.sqlite'));
const now = new Date().toISOString();
try {
  const settings = defaults();
  settings.ai.enabled = true;
  settings.roots = [];
  store.saveSettings(settings);
  const available = await models(settings);
  const model =
    process.argv[2] ||
    available.find((m) => m.includes('qwen3.8') && !m.includes('coder')) ||
    available.find((m) => !m.includes('embedding'));
  if (!model) throw new Error('No chat model available.');
  store.saveSettings({ ...settings, ai: { ...settings.ai, model } });
  const project = {
    id: id(),
    path: '/temporary/sample',
    commonDir: '/temporary/sample/.git',
    name: 'Sample dashboard',
    included: true,
    branches: [],
    discoveredAt: now,
  };
  store.saveProject(project);
  const hash = 'a'.repeat(40);
  store.saveCommit(project.id, {
    hash,
    parents: ['b'.repeat(40)],
    authorDate: now,
    committerDate: now,
    subject: 'Show filtered task count in dashboard',
    body: '',
    files: [
      { path: 'src/Dashboard.tsx', added: 12, deleted: 3 },
      { path: 'tests/dashboard.test.ts', added: 20, deleted: 0 },
    ],
    fingerprint: 'sample',
    tree: 'c'.repeat(40),
    discoveredAt: now,
  });
  const task = {
    id: id(),
    projectId: project.id,
    summary: 'Update dashboard',
    category: 'small-ui' as const,
    dates: [now],
    commits: [hash],
    paths: ['src/Dashboard.tsx', 'tests/dashboard.test.ts'],
    estimate: estimate(settings.rules['small-ui']),
    status: 'review' as const,
    excluded: false,
    createdAt: now,
  };
  store.saveTask(task);
  const start = Date.now();
  const result = await propose(store, store.views()[0]);
  console.log(
    JSON.stringify(
      {
        model,
        seconds: (Date.now() - start) / 1000,
        proposal: result,
        preservedTask: store.task(task.id).summary,
        directory,
      },
      null,
      2,
    ),
  );
} finally {
  store.close();
}
