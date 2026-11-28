import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Store, id } from '../core/store.js';
import { Service } from '../core/service.js';
import { defaults, estimate, hours, settingsSchema } from '../core/config.js';
import { dayStart, windowStart, latestOccurrence } from '../core/dates.js';
import { scan, withScanLock } from '../core/scan.js';
import { discover, ignoredPath, readCommit } from '../core/git.js';
import { classify } from '../core/classify.js';
import { importLegacy, importBackup, csv, html } from '../core/transfer.js';
import { propose, models, evidenceFor } from '../core/ai.js';
import type { Project, Task, Report } from '../core/types.js';
const exec = promisify(execFile);
test('appearance defaults to light for older settings and persists across database reopen', async () => {
  const { theme, ...legacy } = defaults();
  assert.equal(theme, 'light');
  assert.equal(settingsSchema.parse(legacy).theme, 'light');
  assert.throws(() => settingsSchema.parse({ ...legacy, theme: 'invalid' }));
  const directory = await mkdtemp(join(tmpdir(), 'transformable-time-theme-'));
  const path = join(directory, 'ledger.sqlite');
  let store = new Store(path);
  try {
    store.setSetting('config', legacy);
    assert.equal(store.settings().theme, 'light');
    store.saveSettings({ ...store.settings(), theme: 'dark' });
    store.close();
    store = new Store(path);
    assert.equal(store.settings().theme, 'dark');
    store.saveSettings({ ...store.settings(), theme: 'light' });
    assert.equal(store.settings().theme, 'light');
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
async function git(path: string, ...args: string[]) {
  return (await exec('git', ['-C', path, ...args], { encoding: 'utf8' })).stdout.trim();
}
const ago = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'transformable-time-test-'));
  const roots = join(dir, 'projects');
  await mkdir(roots);
  const store = new Store(join(dir, 'data', 'ledger.sqlite'));
  store.saveSettings({
    ...defaults(),
    roots: [roots],
    schedule: { ...defaults().schedule, enabled: false },
  });
  const service = new Service(store);
  return {
    dir,
    roots,
    store,
    service,
    async repo(name = 'demo') {
      const path = join(roots, name);
      await mkdir(path, { recursive: true });
      await git(path, 'init', '-b', 'main');
      await git(path, 'config', 'user.name', 'Test Developer');
      await git(path, 'config', 'user.email', 'test@example.invalid');
      return path;
    },
    async close() {
      store.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
async function commit(
  path: string,
  files: Record<string, string>,
  message = 'Add useful behavior',
  date = ago(1),
  authorDate = date,
  author?: { name: string; email: string },
) {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(path, name)), { recursive: true });
    await writeFile(join(path, name), content);
  }
  await git(path, 'add', '.');
  await exec('git', ['-C', path, 'commit', '-m', message], {
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: authorDate,
      GIT_COMMITTER_DATE: date,
      ...(author ? { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email } : {}),
    },
  });
  return git(path, 'rev-parse', 'HEAD');
}
test('calendar month subtraction clamps month ends and respects local midnight', () => {
  assert.equal(windowStart('2026-05-31T20:00:00Z', 'America/New_York'), '2026-02-28T05:00:00Z');
  assert.equal(windowStart('2026-11-27T18:00:00Z', 'America/New_York'), '2026-08-27T04:00:00Z');
  assert.equal(dayStart('2026-03-08', 'America/New_York'), '2026-03-08T05:00:00Z');
  assert.equal(windowStart('2026-05-31T20:00:00Z', 'America/New_York', 6), '2025-11-30T05:00:00Z');
  assert.equal(windowStart('2026-03-31T20:00:00Z', 'America/New_York', 1), '2026-02-28T05:00:00Z');
});
test('history range defaults for old settings, validates whole months, and persists in backups', async () => {
  const { historyMonths, ...legacy } = defaults();
  assert.equal(historyMonths, 3);
  assert.equal(settingsSchema.parse(legacy).historyMonths, 3);
  for (const value of [0, -1, 1.5, 121, '6'])
    assert.throws(() => settingsSchema.parse({ ...legacy, historyMonths: value }));
  const f = await fixture();
  try {
    f.service.saveSettings({ ...f.store.settings(), historyMonths: 12 });
    assert.equal(f.store.settings().historyMonths, 12);
    assert.equal(f.store.backup().settings.historyMonths, 12);
  } finally {
    await f.close();
  }
});
test('schedule handles spring/fall daylight saving and catches up only the latest weekday', () => {
  const s = defaults();
  assert.equal(latestOccurrence('2026-03-09T10:01:00Z', s)?.instant, '2026-03-09T10:00:00Z');
  assert.equal(latestOccurrence('2026-11-02T11:01:00Z', s)?.instant, '2026-11-02T11:00:00Z');
  assert.equal(latestOccurrence('2026-11-08T20:00:00Z', s)?.instant, '2026-11-06T11:00:00Z');
  s.schedule.hour = 2;
  s.schedule.minute = 30;
  s.schedule.weekdays = [7];
  assert.equal(latestOccurrence('2026-03-08T09:00:00Z', s)?.instant, '2026-03-08T07:30:00Z');
});
test('estimation uses allowances and minimums, rounded upward independently of lines', () => {
  const e = estimate({
    implementation: 1.1,
    testing: { mode: 'percent', value: 10, minimum: 0.3 },
    deployment: { mode: 'fixed', value: 0.2, minimum: 0.25 },
  });
  assert.equal(e.testing, 0.3);
  assert.equal(e.deployment, 0.25);
  assert.equal(e.rounded, 2);
  assert.equal(hours({ estimate: { ...e, override: 7 } }), 7);
});
test('first backfill, unchanged scan, backdated author, manual edits and follow-ups', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    const initial = await commit(
      repo,
      { 'src/feature.ts': 'export const feature = 1;' },
      'Implement a project feature',
      ago(20),
    );
    const first = await f.service.scan();
    assert.equal(first.count, 1);
    assert.equal(first.status, 'complete');
    assert.equal(f.store.all('reports').length, 1);
    const task = f.store.tasks()[0];
    f.service.editTask(task.id, {
      summary: 'A reviewed feature',
      status: 'approved',
      estimate: { ...task.estimate, override: 9 },
    });
    assert.equal((await f.service.scan()).count, 0);
    assert.equal(f.store.all('reports').length, 1);
    assert.equal(f.store.task(task.id).summary, 'A reviewed feature');
    assert.equal(hours(f.store.task(task.id)), 9);
    await commit(
      repo,
      { 'src/feature.ts': 'export const feature = 2;' },
      'Refine feature behavior',
      ago(0.1),
      ago(500),
    );
    const second = await f.service.scan();
    assert.equal(second.count, 1);
    const followup = f.store.tasks().find((t) => t.id !== task.id)!;
    assert.equal(followup.followUpOf, task.id);
    assert.ok(hours(followup) < 9);
    assert.equal(f.store.views()[0].evidence[0].hash, initial);
    assert.equal((await f.service.scan()).count, 0);
  } finally {
    await f.close();
  }
});
test('old lifetime is not backfilled accidentally, explicit broader backfill works', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'src/old.ts': 'old' }, 'Historical work', ago(200));
    await commit(repo, { 'src/new.ts': 'new' }, 'Recent feature', ago(10));
    assert.equal((await f.service.scan()).count, 1);
    assert.equal(
      (
        await f.service.scan({
          backfill: true,
          start: new Date(Date.now() - 250 * 86400000).toISOString().slice(0, 10),
        })
      ).count,
      1,
    );
    assert.equal(
      (
        await f.service.scan({
          backfill: true,
          start: new Date(Date.now() - 250 * 86400000).toISOString().slice(0, 10),
        })
      ).count,
      0,
    );
  } finally {
    await f.close();
  }
});
test('custom history range applies to first scans and default backfills without widening incremental checkpoints', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'src/old.ts': 'old' }, 'Older feature', ago(250));
    await commit(repo, { 'src/middle.ts': 'middle' }, 'Feature outside three months', ago(120));
    await commit(repo, { 'src/new.ts': 'new' }, 'Recent feature', ago(10));
    f.service.saveSettings({ ...f.store.settings(), historyMonths: 6 });
    assert.equal((await f.service.scan()).count, 2);
    const project = f.store.projects()[0];
    const boundary = f.store.getSetting(`history:${project.id}`, '');
    f.service.saveSettings({ ...f.store.settings(), historyMonths: 12 });
    assert.equal((await f.service.scan()).count, 0);
    assert.equal(f.store.getSetting(`history:${project.id}`, ''), boundary);
    assert.equal((await f.service.scan({ backfill: true })).count, 1);
    assert.equal((await f.service.scan({ backfill: true })).count, 0);
    assert.equal(f.store.tasks().length, 3);
  } finally {
    await f.close();
  }
});
test('newly discovered repositories use the last completed reporting cutoff', async () => {
  const f = await fixture();
  try {
    const a = await f.repo('a');
    await commit(a, { 'main.ts': 'a' }, 'Feature A');
    await f.service.scan();
    const b = await f.repo('b');
    await commit(b, { 'main.ts': 'b' }, 'Old feature B', ago(20));
    assert.equal((await f.service.scan()).count, 0);
    assert.equal(f.store.projects().length, 2);
  } finally {
    await f.close();
  }
});
test('Git author picker counts exact emails in selected history and filters authors rather than committers', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'src/alice.ts': 'alice' }, 'Alice feature', ago(3), ago(3), {
      name: 'Alice',
      email: 'Alice+work@example.invalid',
    });
    await commit(repo, { 'src/bob.ts': 'bob' }, 'Bob feature', ago(2), ago(2), {
      name: 'Bob',
      email: 'bob@example.invalid',
    });
    await commit(repo, { 'src/alice2.ts': 'alice2' }, 'Alice follow-up', ago(1), ago(1), {
      name: 'Alice Alternate',
      email: 'alice+work@example.invalid',
    });
    await f.service.discover();
    const project = f.store.projects()[0];
    assert.deepEqual(
      (await f.service.projectAuthors(project.id)).map((a) => [a.email, a.commits]),
      [
        ['alice+work@example.invalid', 2],
        ['bob@example.invalid', 1],
      ],
    );
    f.service.saveProject({
      ...project,
      authors: [' ALICE+WORK@example.invalid ', 'alice+work@example.invalid'],
    });
    assert.deepEqual(f.store.project(project.id).authors, ['alice+work@example.invalid']);
    assert.equal((await f.service.scan()).count, 2);
    assert.ok(
      f.store
        .views()
        .every((t) =>
          t.evidence.every((c) => c.authorEmail?.toLowerCase() === 'alice+work@example.invalid'),
        ),
    );
    assert.equal((await f.service.scan()).count, 0);
    assert.throws(() =>
      f.service.saveProject({ ...project, authors: ['alice\n@example.invalid'] }),
    );
  } finally {
    await f.close();
  }
});
test('workspace author catalog merges emails across all projects and reports unreadable repositories', async () => {
  const f = await fixture();
  try {
    assert.deepEqual(await f.service.allProjectAuthors(), {
      authors: [],
      errors: [],
      projectCount: 0,
    });
    const a = await f.repo('a'),
      b = await f.repo('b');
    await commit(a, { 'src/a.ts': 'a' }, 'Shared author A', ago(3), ago(3), {
      name: 'Alice',
      email: 'Alice@example.invalid',
    });
    await commit(b, { 'src/b.ts': 'b' }, 'Shared author B', ago(2), ago(2), {
      name: 'Alice Alias',
      email: 'alice@example.invalid',
    });
    await commit(b, { 'src/bob.ts': 'bob' }, 'Bob B', ago(1), ago(1), {
      name: 'Bob',
      email: 'bob@example.invalid',
    });
    await f.service.discover();
    const projectB = f.store.projects().find((p) => p.name === 'b')!;
    f.service.saveProject({ ...projectB, included: false });
    const result = await f.service.allProjectAuthors();
    assert.equal(result.projectCount, 2);
    assert.deepEqual(
      result.authors.map((v) => [v.email, v.commits, v.projects]),
      [
        ['alice@example.invalid', 2, ['a', 'b']],
        ['bob@example.invalid', 1, ['b']],
      ],
    );
    await rm(b, { recursive: true, force: true });
    const partial = await f.service.allProjectAuthors();
    assert.equal(partial.authors[0].commits, 1);
    assert.equal(partial.errors[0].projectId, projectB.id);
    assert.equal(partial.projectCount, 2);
  } finally {
    await f.close();
  }
});

test('app-wide authors apply by inheritance, preserve project overrides, and recover skipped work after changes', async () => {
  const f = await fixture();
  try {
    for (const name of ['inherit', 'all', 'selected']) {
      const repo = await f.repo(name);
      await commit(repo, { [`src/${name}-alice.ts`]: 'alice' }, 'Alice feature', ago(3), ago(3), {
        name: 'Alice',
        email: 'alice@example.invalid',
      });
      await commit(repo, { [`src/${name}-bob.ts`]: 'bob' }, 'Bob feature', ago(2), ago(2), {
        name: 'Bob',
        email: 'bob@example.invalid',
      });
    }
    await f.service.discover();
    const inherited = f.store.projects().find((p) => p.name === 'inherit')!;
    const all = f.store.projects().find((p) => p.name === 'all')!;
    const selected = f.store.projects().find((p) => p.name === 'selected')!;
    f.service.saveSettings({
      ...f.store.settings(),
      defaultAuthors: [' ALICE@example.invalid ', 'alice@example.invalid'],
    });
    assert.deepEqual(f.store.settings().defaultAuthors, ['alice@example.invalid']);
    f.service.saveProject({ ...all, authors: [] });
    f.service.saveProject({ ...selected, authors: ['bob@example.invalid'] });
    assert.equal((await f.service.scan()).count, 4);
    assert.equal(f.store.tasks().filter((t) => t.projectId === inherited.id).length, 1);
    assert.equal(f.store.tasks().filter((t) => t.projectId === all.id).length, 2);
    assert.equal(f.store.tasks().filter((t) => t.projectId === selected.id).length, 1);
    f.service.saveSettings({ ...f.store.settings(), defaultAuthors: ['bob@example.invalid'] });
    assert.equal((await f.service.scan()).count, 1);
    assert.equal((await f.service.scan()).count, 0);
    f.service.saveProject({ ...f.store.project(selected.id), authors: null });
    assert.equal(f.store.project(selected.id).authors, null);
    f.service.saveSettings({ ...f.store.settings(), defaultAuthors: [] });
    assert.equal((await f.service.scan()).count, 1);
    assert.equal(f.store.tasks().length, 6);
    assert.deepEqual(f.store.project(all.id).authors, []);
    assert.equal((await f.service.scan()).count, 0);
  } finally {
    await f.close();
  }
});

test('global author defaults migrate older settings and survive backups with inheritance and skipped commits', async () => {
  const f = await fixture(),
    restored = await fixture();
  try {
    const { defaultAuthors, ...legacy } = defaults();
    assert.deepEqual(defaultAuthors, []);
    assert.deepEqual(settingsSchema.parse(legacy).defaultAuthors, []);
    assert.throws(() => settingsSchema.parse({ ...legacy, defaultAuthors: ['bad\nemail'] }));
    const repo = await f.repo();
    await commit(repo, { 'src/alice.ts': 'alice' }, 'Alice feature', ago(3), ago(3), {
      name: 'Alice',
      email: 'alice@example.invalid',
    });
    await commit(repo, { 'src/bob.ts': 'bob' }, 'Bob feature', ago(2), ago(2), {
      name: 'Bob',
      email: 'bob@example.invalid',
    });
    f.service.saveSettings({ ...f.store.settings(), defaultAuthors: ['alice@example.invalid'] });
    await f.service.discover();
    const project = f.store.projects()[0];
    assert.equal(project.authors, undefined);
    f.service.saveProject({ ...project, authors: null });
    assert.equal((await f.service.scan()).count, 1);
    importBackup(restored.store, f.store.backup());
    assert.deepEqual(restored.store.settings().defaultAuthors, ['alice@example.invalid']);
    assert.equal(restored.store.project(project.id).authors, null);
    restored.service.saveSettings({
      ...restored.store.settings(),
      defaultAuthors: ['bob@example.invalid'],
    });
    assert.equal((await restored.service.scan()).count, 1);
    assert.equal((await restored.service.scan()).count, 0);
  } finally {
    await restored.close();
    await f.close();
  }
});

test('author filter changes recover skipped commits once and keep existing edits and reports', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'src/alice.ts': 'alice' }, 'Alice feature', ago(3), ago(3), {
      name: 'Alice',
      email: 'alice@example.invalid',
    });
    await commit(repo, { 'src/bob.ts': 'bob' }, 'Bob feature', ago(2), ago(2), {
      name: 'Bob',
      email: 'bob@example.invalid',
    });
    await f.service.discover();
    let project = f.store.projects()[0];
    f.service.saveProject({ ...project, authors: ['alice@example.invalid'] });
    assert.equal((await f.service.scan()).count, 1);
    const original = f.store.tasks()[0];
    f.service.editTask(original.id, { summary: 'Reviewed Alice work', status: 'approved' });
    const report = f.store.all<Report>('reports')[0];
    project = f.store.project(project.id);
    f.service.saveProject({ ...project, authors: ['bob@example.invalid'] });
    assert.equal((await f.service.scan()).count, 1);
    assert.equal(f.store.task(original.id).summary, 'Reviewed Alice work');
    assert.equal(f.store.all<Report>('reports').find((r) => r.id === report.id)!.tasks.length, 1);
    assert.equal((await f.service.scan()).count, 0);
    f.service.saveProject({ ...f.store.project(project.id), authors: [] });
    assert.equal((await f.service.scan()).count, 0);
    assert.equal(f.store.tasks().length, 2);
  } finally {
    await f.close();
  }
});

test('author filters apply to explicit backfills and survive backup restore', async () => {
  const f = await fixture(),
    restored = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'src/old-bob.ts': 'old bob' }, 'Historical Bob', ago(200), ago(200), {
      name: 'Bob',
      email: 'bob@example.invalid',
    });
    await commit(
      repo,
      { 'src/old-alice.ts': 'old alice' },
      'Historical Alice',
      ago(199),
      ago(199),
      { name: 'Alice', email: 'alice@example.invalid' },
    );
    await commit(repo, { 'src/recent-bob.ts': 'bob' }, 'Recent Bob', ago(2), ago(2), {
      name: 'Bob',
      email: 'bob@example.invalid',
    });
    await f.service.discover();
    const project = f.store.projects()[0];
    f.service.saveProject({ ...project, authors: ['alice@example.invalid'] });
    assert.equal((await f.service.scan()).count, 0);
    const start = ago(250).slice(0, 10);
    assert.equal((await f.service.scan({ backfill: true, start })).count, 1);
    assert.ok(
      f.store
        .views()
        .every((t) => t.evidence.every((c) => c.authorEmail === 'alice@example.invalid')),
    );
    importBackup(restored.store, f.store.backup());
    assert.deepEqual(restored.store.project(project.id).authors, ['alice@example.invalid']);
    assert.equal(restored.store.views()[0].evidence[0].authorName, 'Alice');
    restored.service.saveProject({ ...restored.store.project(project.id), authors: [] });
    assert.equal((await restored.service.scan()).count, 2);
    assert.equal((await restored.service.scan()).count, 0);
  } finally {
    await restored.close();
    await f.close();
  }
});

test('author picker follows selected refs and excludes proposal refs', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'src/base.ts': 'base' }, 'Base feature', ago(4), ago(4), {
      name: 'Bob',
      email: 'bob@example.invalid',
    });
    await f.service.scan();
    await git(repo, 'checkout', '-b', 'alternate');
    await commit(repo, { 'src/other.ts': 'other' }, 'Alice feature', ago(3), ago(3), {
      name: 'Alice',
      email: 'alice@example.invalid',
    });
    await git(repo, 'checkout', '-b', 'dependabot/proposal');
    await commit(repo, { 'src/proposal.ts': 'proposal' }, 'Proposal', ago(2), ago(2), {
      name: 'Bot',
      email: 'bot@example.invalid',
    });
    await git(repo, 'checkout', 'main');
    const project = f.store.projects()[0];
    f.service.saveProject({
      ...project,
      branches: ['refs/heads/alternate', 'refs/heads/dependabot/proposal'],
      authors: ['alice@example.invalid'],
    });
    assert.ok(
      !(await f.service.projectAuthors(project.id)).some((a) => a.email === 'bot@example.invalid'),
    );
    assert.equal((await f.service.scan()).count, 1);
  } finally {
    await f.close();
  }
});
test('author-filtered patch deduplication reads missing legacy author metadata before excluding foreign equivalents', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    const bob = await commit(repo, { 'src/base.ts': 'base' }, 'Bob base', ago(4), ago(4), {
      name: 'Bob',
      email: 'bob@example.invalid',
    });
    await f.service.scan();
    const project = f.store.projects()[0];
    const { authorName, authorEmail, ...legacy } = f.store.commit(project.id, bob)!;
    f.store.db
      .prepare('UPDATE commits SET data=? WHERE project_id=? AND hash=?')
      .run(JSON.stringify(legacy), project.id, bob);
    await git(repo, 'checkout', '--orphan', 'alice-copy');
    await commit(repo, { 'src/base.ts': 'base' }, 'Alice equivalent', ago(3), ago(3), {
      name: 'Alice',
      email: 'alice@example.invalid',
    });
    f.service.saveProject({ ...project, authors: ['alice@example.invalid'] });
    assert.equal((await f.service.scan()).count, 1);
    assert.equal((await f.service.scan()).count, 0);
    assert.equal(f.store.tasks().length, 2);
  } finally {
    await f.close();
  }
});
test('merge commits do not duplicate tasks; only explicitly selected additional branches count', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'base.ts': 'base' }, 'Base');
    await f.service.scan();
    await git(repo, 'checkout', '-b', 'feature');
    await commit(repo, { 'feature.ts': 'feature' }, 'Feature on branch');
    await git(repo, 'checkout', 'main');
    assert.equal((await f.service.scan()).count, 0);
    await git(repo, 'merge', '--no-ff', 'feature', '-m', 'Merge feature');
    assert.equal((await f.service.scan()).count, 1);
    const p = f.store.projects()[0];
    f.service.saveProject({ ...p, branches: ['refs/heads/feature'] });
    assert.equal((await f.service.scan()).count, 0);
    await git(repo, 'checkout', '-b', 'dependabot/test');
    await commit(repo, { 'package.json': '{}' }, 'Proposed dependency update');
    await git(repo, 'checkout', 'main');
    f.service.saveProject({ ...f.store.projects()[0], branches: ['refs/heads/dependabot/test'] });
    assert.equal((await f.service.scan()).count, 0);
  } finally {
    await f.close();
  }
});
test('rebased equivalents stay deduplicated, but reapplication after revert remains new work', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    const base = await commit(repo, { 'base.ts': 'base' }, 'Base', ago(4));
    const original = await commit(repo, { 'feature.ts': 'feature' }, 'Add feature', ago(3));
    await f.service.scan();
    await git(repo, 'reset', '--hard', base);
    await commit(repo, { 'feature.ts': 'feature' }, 'Rebased feature', ago(2));
    assert.notEqual(await git(repo, 'rev-parse', 'HEAD'), original);
    assert.equal((await f.service.scan()).count, 0);
    await git(repo, 'revert', '--no-edit', 'HEAD');
    assert.equal((await f.service.scan()).count, 1);
    await git(repo, 'revert', '--no-edit', 'HEAD');
    assert.equal((await f.service.scan()).count, 1);
  } finally {
    await f.close();
  }
});
test('equivalent changes are never automatically deduplicated across projects', async () => {
  const f = await fixture();
  try {
    for (const name of ['one', 'two']) {
      const repo = await f.repo(name);
      await commit(repo, { 'src/feature.ts': 'same' }, 'Same feature');
    }
    assert.equal((await f.service.scan()).count, 2);
    assert.equal(new Set(f.store.tasks().map((t) => t.projectId)).size, 2);
  } finally {
    await f.close();
  }
});
test('partial repository failure retains its checkpoint while successful repos complete', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'a.ts': 'a' }, 'Feature');
    await f.service.discover();
    const missing: Project = {
      id: id(),
      path: join(f.roots, 'missing'),
      commonDir: join(f.roots, 'missing', '.git'),
      name: 'missing',
      included: true,
      branches: [],
      discoveredAt: ago(1),
    };
    f.store.saveProject(missing);
    const run = await f.service.scan();
    assert.equal(run.status, 'partial');
    assert.equal(run.count, 1);
    assert.equal(run.errors.length, 1);
    assert.equal(f.store.known(missing.id).size, 0);
    assert.equal(f.store.projects().find((p) => p.name === 'demo')?.lastScan, run.startedAt);
  } finally {
    await f.close();
  }
});
test('interrupted scan recovers committed tasks into a report without duplicates', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'feature.ts': 'feature' }, 'Feature');
    await f.service.scan();
    const report = f.store.all<Report>('reports')[0];
    f.store.db.prepare('DELETE FROM reports WHERE id=?').run(report.id);
    f.store.scan({ id: id(), startedAt: ago(1), status: 'pending', errors: [], count: 0 });
    const result = await f.service.scan();
    assert.equal(result.count, 1);
    assert.ok(f.store.all<any>('scans').some((s) => s.status === 'interrupted'));
    assert.equal((await f.service.scan()).count, 0);
  } finally {
    await f.close();
  }
});
test('scan lock prevents concurrent manual/headless scans and releases after failure', async () => {
  const f = await fixture();
  try {
    let release!: () => void;
    const first = withScanLock(
      f.store,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await new Promise((r) => setTimeout(r, 15));
    await assert.rejects(() => withScanLock(f.store, async () => {}), /already running/);
    release();
    await first;
    await assert.rejects(
      () =>
        withScanLock(f.store, async () => {
          throw new Error('failed');
        }),
      /failed/,
    );
    await withScanLock(f.store, async () => {});
  } finally {
    await f.close();
  }
});
test('cancelled repository does not advance its checkpoint, rerun is safe', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'feature.ts': 'feature' }, 'Feature');
    await f.service.discover();
    const controller = new AbortController();
    controller.abort();
    assert.equal((await scan(f.store, {}, () => {}, controller.signal)).status, 'cancelled');
    assert.equal(f.store.known(f.store.projects()[0].id).size, 0);
    assert.equal((await f.service.scan()).count, 1);
  } finally {
    await f.close();
  }
});
test('generated, cache, secrets and lockfile-only work is excluded, bulk tasks share evidence', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(
      repo,
      {
        'dist/out.js': 'lots',
        'pnpm-lock.yaml': 'many',
        '.env': 'TOKEN=secret',
        'browser-console.log': 'log',
      },
      'Update homepage',
    );
    assert.equal((await f.service.scan()).count, 0);
    await commit(
      repo,
      { 'package.json': '{}', 'src/home.tsx': 'UI', 'src/api/route.ts': 'backend' },
      'Update homepage',
    );
    const run = await f.service.scan();
    assert.ok(run.count >= 2);
    const tasks = f.store.tasks();
    assert.equal(new Set(tasks.flatMap((t) => t.commits)).size, 1);
    assert.ok(tasks.some((t) => t.summary.startsWith('Update project dependencies')));
    assert.ok(tasks.every((t) => t.paths.every((p) => !ignoredPath(p))));
  } finally {
    await f.close();
  }
});
test('discovery includes nested repos and worktrees, skips dependencies', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'a.ts': 'a' }, 'Base');
    const nested = await f.repo('demo/nested');
    await commit(nested, { 'n.ts': 'n' }, 'Nested');
    const ignored = await f.repo('node_modules/ignored');
    await commit(ignored, { 'i.ts': 'i' }, 'Ignored');
    await git(repo, 'worktree', 'add', join(f.roots, 'worktree'), '-b', 'worktree');
    const found = await discover([f.roots], 3);
    assert.equal(found.found.length, 3);
    await f.service.discover();
    assert.equal(f.store.projects().length, 2);
  } finally {
    await f.close();
  }
});
test('manual split and merge preserve many-to-many evidence and do not re-report old work', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'feature.ts': 'feature' }, 'Feature');
    await f.service.scan();
    const original = f.store.tasks()[0];
    f.service.splitTask(original.id, ['First part', 'Second part']);
    const parts = f.store.tasks().filter((t) => t.id !== original.id);
    assert.equal(parts.length, 2);
    assert.ok(parts.every((t) => t.commits[0] === original.commits[0]));
    assert.equal(
      parts.reduce((n, t) => n + hours(t), 0),
      hours(original),
    );
    assert.equal((await f.service.scan()).count, 0);
    const old = f.store.all<Report>('reports')[0];
    f.service.reviseReport(old.id);
    const revised = f.store.all<Report>('reports').find((r) => r.previousRevision === old.id)!;
    assert.equal(revised.tasks.filter((t) => !t.excluded).length, 2);
    f.service.mergeTasks(
      parts.map((t) => t.id),
      'Merged feature',
    );
    assert.equal((await f.service.scan()).count, 0);
    assert.equal(f.store.db.prepare('SELECT COUNT(*) as count FROM task_commits').get()!.count, 4);
  } finally {
    await f.close();
  }
});
test('splits preserve fractional hours and overrides through editing and backup import', async () => {
  const f = await fixture();
  try {
    const settings = f.store.settings();
    settings.rules.backend.implementation = 3.1;
    f.store.saveSettings(settings);
    const repo = await f.repo();
    await commit(repo, { 'api/account.ts': 'account', 'src/Account.tsx': 'view' }, 'Add account');
    await f.service.scan();
    const tasks = f.store.tasks();
    assert.equal(tasks.length, 2);
    assert.deepEqual(tasks.map(hours), [2.5, 2.5]);
    const task = tasks[0];
    f.service.editTask(task.id, {
      summary: 'Reviewed account',
      estimate: task.estimate,
      status: 'approved',
    });
    assert.equal(hours(f.store.task(task.id)), 2.5);
    f.service.editTask(task.id, { estimate: { ...task.estimate, override: 3 } });
    f.service.splitTask(task.id, ['Account data', 'Account validation']);
    const parts = f.store.tasks().filter((part) => part.replaces?.includes(task.id));
    assert.deepEqual(parts.map(hours), [1.5, 1.5]);
    assert.equal(
      parts.reduce((n, part) => n + part.estimate.rounded, 0),
      task.estimate.rounded,
    );
    const restored = new Store(join(f.dir, 'restored.sqlite'));
    try {
      importBackup(restored, f.store.backup());
      assert.deepEqual(restored.tasks().map(hours), f.store.tasks().map(hours));
    } finally {
      restored.close();
    }
  } finally {
    await f.close();
  }
});
test('CSV quoting, formula injection, Unicode and HTML escaping are safe', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'a.ts': 'a' }, 'Feature');
    await f.service.scan();
    const task = f.store.views()[0];
    task.summary = '  =HYPERLINK("evil")\n<svg onload="evil"> café';
    const output = csv([task], 'America/New_York');
    assert.ok(output.includes('"\'  =HYPERLINK(""evil"")'));
    assert.ok(output.includes('café'));
    const page = html([task], 'America/New_York', '<test>');
    assert.ok(!page.includes('<svg'));
    assert.ok(page.includes('&lt;test&gt;'));
  } finally {
    await f.close();
  }
});
test('backup round trip preserves evidence, snapshots, schedule state and edited estimates', async () => {
  const f = await fixture(),
    g = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'a.ts': 'a' }, 'Feature');
    await f.service.scan();
    const task = f.store.tasks()[0];
    f.service.editTask(task.id, {
      summary: 'Reviewed',
      estimate: { ...task.estimate, override: 8 },
    });
    f.store.claimOccurrence('occurrence', '2026-11-27T11:00:00Z');
    const backup = JSON.parse(f.service.export('json', {}));
    importBackup(g.store, backup);
    assert.equal(g.store.tasks()[0].summary, 'Reviewed');
    assert.equal(hours(g.store.tasks()[0]), 8);
    assert.equal(g.store.all<Report>('reports')[0].tasks[0].summary, 'Feature');
    assert.equal(g.store.known(task.projectId).size, 1);
    assert.ok(g.store.db.prepare('SELECT key FROM occurrences WHERE key=?').get('occurrence'));
    assert.equal((await g.service.scan()).count, 0);
    g.service.editTask(task.id, { summary: 'Local edit' });
    importBackup(g.store, backup);
    assert.equal(g.store.tasks()[0].summary, 'Local edit');
    const corrupt = structuredClone(backup);
    corrupt.tasks[0].commits = ['a'.repeat(40)];
    assert.throws(() => importBackup(g.store, corrupt), /relationship/);
  } finally {
    await f.close();
    await g.close();
  }
});
test('legacy import preserves descriptions, exact hours and shared bulk commits; unchanged scan is empty', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    const hash = await commit(repo, { 'a.ts': 'a' }, 'Bulk work');
    const c = await readCommit(repo, hash);
    const rows = ['A', 'B'].map((label, i) => ({
      id: `T${i}`,
      project: 'demo',
      date: c.committerDate.slice(0, 10),
      task_summary: `Imported task ${label}`,
      implementation_hours: 1.1,
      testing_hours: 0.7,
      deployment_hours: 0.4,
      estimated_hours: 3,
      category: 'maintenance',
      commits: [
        {
          hash,
          author_date: c.authorDate,
          commit_date: c.committerDate,
          subject: c.subject,
          body: '',
          files: [['1', '0', 'a.ts']],
          repo,
        },
      ],
    }));
    const input = join(f.dir, 'backfill-tasks.json'),
      state = join(f.dir, 'git-report-state.json');
    await writeFile(input, JSON.stringify(rows));
    await writeFile(
      state,
      JSON.stringify({
        repositories: [{ path: repo, known_reachable_hashes: [hash] }],
        last_report_cutoff: new Date().toISOString(),
        initial_window_start: ago(90),
      }),
    );
    await importLegacy(f.store, input, state);
    assert.equal(f.store.tasks().length, 2);
    assert.equal(f.store.tasks()[0].estimate.rounded, 3);
    assert.equal(f.store.tasks()[0].estimate.source, 'legacy-import');
    assert.equal((await f.service.scan()).count, 0);
    assert.equal(f.store.all('reports').length, 1);
    await importLegacy(f.store, input, state);
    assert.equal(f.store.tasks().length, 2);
    assert.equal(await readFile(input, 'utf8'), JSON.stringify(rows));
  } finally {
    await f.close();
  }
});
test('bulk AI approval applies every proposal and approves applied AI estimates, skipping other tasks', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'feature.ts': 'feature' }, 'Feature');
    await f.service.scan();
    const original = f.store.tasks()[0];
    const reports = f.store.all<Report>('reports');
    const rule = {
      implementation: 1,
      testing: { mode: 'percent' as const, value: 20, minimum: 0.5 },
      deployment: { mode: 'fixed' as const, value: 0.25, minimum: 0 },
    };
    const project = f.store.project(original.projectId);
    f.store.saveProject({ ...project, rules: { backend: rule } });
    const proposal = {
      summary: 'AI feature estimate',
      category: 'backend' as const,
      implementation: 2.25,
      rationale: 'Evidence supports this scope.',
      relatedTaskIds: [],
      splitSuggestions: [],
      model: 'test-model',
      createdAt: new Date().toISOString(),
    };
    const pending = Array.from({ length: 105 }, () => ({
      ...original,
      id: id(),
      proposal,
      estimate: { ...original.estimate, override: 99 },
    }));
    const applied = {
      ...original,
      id: id(),
      estimate: { ...original.estimate, source: 'ai-reviewed' },
    };
    const excluded = { ...original, id: id(), excluded: true, proposal };
    const approved = { ...applied, id: id(), status: 'approved' as const };
    const refreshed = { ...original, id: id(), status: 'approved' as const, proposal };
    for (const task of [...pending, applied, excluded, approved, refreshed]) f.store.saveTask(task);

    assert.equal(f.service.approveAiEstimates(), 107);
    for (const task of [...pending, refreshed]) {
      const saved = f.store.task(task.id);
      assert.equal(saved.summary, proposal.summary);
      assert.equal(saved.category, proposal.category);
      assert.equal(saved.status, 'approved');
      assert.equal(saved.proposal, undefined);
      assert.deepEqual(saved.estimate, {
        ...estimate({ ...rule, implementation: proposal.implementation }, 'ai-reviewed'),
        rationale: proposal.rationale,
      });
      assert.deepEqual(saved.commits, original.commits);
    }
    assert.deepEqual(f.store.task(applied.id), { ...applied, status: 'approved' });
    for (const task of [original, excluded, approved])
      assert.deepEqual(f.store.task(task.id), task);
    assert.deepEqual(f.store.all<Report>('reports'), reports);
    assert.equal(f.service.approveAiEstimates(), 0);
  } finally {
    await f.close();
  }
});
test('bulk AI approval rolls back invalid proposals and waits for scans and AI generation', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'feature.ts': 'feature' }, 'Feature');
    await f.service.scan();
    const original = f.store.tasks()[0];
    const proposal = {
      summary: 'Supported feature',
      category: 'backend' as const,
      implementation: 2,
      rationale: 'Supported by commit evidence.',
      relatedTaskIds: [],
      splitSuggestions: [],
      model: 'test-model',
      createdAt: new Date().toISOString(),
    };
    const first = { ...original, proposal };
    const second = { ...original, id: id(), proposal: { ...proposal, implementation: -1 } };
    f.store.saveTask(first);
    f.store.saveTask(second);
    assert.throws(() => f.service.approveAiEstimates());
    assert.deepEqual(f.store.tasks(), [first, second]);
    f.service.controller = new AbortController();
    assert.throws(() => f.service.approveAiEstimates(), /scan to finish/);
    f.service.controller = undefined;
    f.service.aiBusy = true;
    assert.throws(() => f.service.approveAiEstimates(), /AI review to finish/);
    f.service.aiBusy = false;
    // Applying one proposal retains its existing separate approval step.
    f.service.applyProposal(first.id);
    assert.equal(f.store.task(first.id).status, 'review');
    assert.equal(f.store.task(first.id).proposal, undefined);
  } finally {
    await f.close();
  }
});
test('AI validates proposals, caches unchanged evidence, and preserves deterministic results on failure', async () => {
  const f = await fixture();
  const originalFetch = globalThis.fetch;
  try {
    const repo = await f.repo();
    await commit(repo, { 'feature.ts': 'feature', '.env': 'secret' }, 'Feature');
    await f.service.scan();
    f.store.saveSettings({
      ...f.store.settings(),
      ai: {
        ...f.store.settings().ai,
        enabled: true,
        model: 'test-model',
        baseUrl: 'http://192.168.1.50:1234/v1',
      },
    });
    const task = f.store.views()[0];
    let calls = 0;
    globalThis.fetch = async (url, init) => {
      assert.ok(String(url).startsWith('http://192.168.1.50:1234/'));
      if (String(url).endsWith('/api/v1/models')) return new Response('', { status: 404 });
      const body = JSON.parse(init!.body as string);
      assert.equal(body.max_tokens, 1800);
      assert.equal(body.reasoning, undefined);
      assert.ok(body.messages[0].content.includes('at most one splitSuggestions item'));
      assert.equal(JSON.parse(body.messages[1].content).currentEstimate.hours, hours(task));
      calls++;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: 'A clearer supported feature',
                  category: 'backend',
                  implementation: 2,
                  rationale: 'Scope and validation need review',
                  relatedTaskIds: [],
                  splitSuggestions: [],
                }),
              },
            },
          ],
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    };
    assert.equal((await propose(f.store, task)).implementation, 2);
    await propose(f.store, task);
    assert.equal(calls, 1);
    assert.equal(f.store.task(task.id).summary, 'Feature');
    assert.ok(!JSON.stringify(evidenceFor(task)).includes('.env'));
    f.store.saveSettings({
      ...f.store.settings(),
      ai: {
        ...f.store.settings().ai,
        model: 'native-model',
        baseUrl: 'http://studio.local:1234/v1',
      },
    });
    let nativeCalls = 0;
    globalThis.fetch = async (url, init) => {
      nativeCalls++;
      assert.ok(String(url).startsWith('http://studio.local:1234/'));
      if (String(url).endsWith('/api/v1/models'))
        return Response.json({
          models: [
            {
              key: 'native-model',
              capabilities: {
                reasoning: { allowed_options: ['off', 'on'] },
              },
            },
          ],
        });
      assert.ok(String(url).endsWith('/api/v1/chat'));
      const body = JSON.parse(init!.body as string);
      assert.equal(body.reasoning, 'off');
      assert.equal(body.max_output_tokens, 700);
      assert.equal(body.store, false);
      assert.equal(body.temperature, 0.15);
      assert.equal(JSON.parse(body.input).taskId, task.id);
      assert.ok(body.system_prompt.includes('at most two short sentences'));
      assert.ok(body.system_prompt.includes('at most one splitSuggestions item'));
      return Response.json({
        output: [
          { type: 'reasoning', content: 'This is not proposal JSON.' },
          {
            type: 'message',
            content: JSON.stringify({
              summary: 'A concise supported feature',
              category: 'backend',
              implementation: 1,
              rationale: 'Scope needs review.',
              relatedTaskIds: [],
              splitSuggestions: [],
            }),
          },
        ],
      });
    };
    assert.equal((await propose(f.store, task)).implementation, 1);
    await propose(f.store, task);
    assert.equal(nativeCalls, 2);
    assert.equal(f.store.task(task.id).summary, 'Feature');
    f.store.saveSettings({
      ...f.store.settings(),
      ai: { ...f.store.settings().ai, model: 'oversplit' },
    });
    globalThis.fetch = async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: 'Supported feature',
                category: 'backend',
                implementation: 1,
                rationale: 'Review scope.',
                relatedTaskIds: [],
                splitSuggestions: ['Additional UI scope', 'Additional documentation scope'],
              }),
            },
          },
        ],
      });
    await assert.rejects(() => propose(f.store, task), /more than two tasks/);
    assert.equal(f.store.task(task.id).summary, 'Feature');
    f.store.saveSettings({
      ...f.store.settings(),
      ai: { ...f.store.settings().ai, model: 'invalid' },
    });
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: '{"summary":"invented"}' } }] }),
      );
    await assert.rejects(() => propose(f.store, task), /validation/);
    globalThis.fetch = async () => {
      throw new Error('unavailable');
    };
    await assert.rejects(() => propose(f.store, task), /Cannot reach/);
    assert.equal(f.store.task(task.id).summary, 'Feature');
    globalThis.fetch = async () => new Response('rate limited', { status: 429 });
    await assert.rejects(() => propose(f.store, task), /429/);
  } finally {
    globalThis.fetch = originalFetch;
    await f.close();
  }
});
test('scheduled occurrences deduplicate catch-up scans across repeated wakes', async () => {
  const f = await fixture();
  try {
    const s = defaults();
    s.schedule = { enabled: true, hour: 0, minute: 0, weekdays: [1, 2, 3, 4, 5, 6, 7] };
    s.roots = [];
    f.store.saveSettings(s);
    f.store.setSetting('scheduleEnabledAt', ago(7));
    assert.ok(await f.service.scheduled());
    assert.equal(await f.service.scheduled(), null);
    assert.equal(f.store.all('scans').length, 1);
  } finally {
    await f.close();
  }
});
test('an empty workspace never turns a first report into an incremental-only window', async () => {
  const f = await fixture();
  try {
    await f.service.scan();
    assert.equal(f.store.getSetting('newProjectCutoff', ''), '');
    const repo = await f.repo();
    await commit(repo, { 'a.ts': 'a' }, 'Older first task', ago(60));
    assert.equal((await f.service.scan()).count, 1);
  } finally {
    await f.close();
  }
});
test('a failed first scan keeps its original historical boundary', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'a.ts': 'a' }, 'Feature');
    await f.service.discover();
    const p = f.store.projects()[0];
    f.store.saveProject({ ...p, branches: ['refs/heads/missing'] });
    const run = await f.service.scan();
    assert.equal(run.status, 'partial');
    const start = f.store.getSetting(`history:${p.id}`, '');
    assert.ok(start);
    f.store.saveProject({ ...p, branches: [] });
    assert.equal((await f.service.scan()).count, 1);
    assert.equal(f.store.getSetting(`history:${p.id}`, ''), start);
  } finally {
    await f.close();
  }
});
test('cherry-picked branch equivalents deduplicate without cross-project suppression', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    const base = await commit(repo, { 'base.ts': 'base' }, 'Base', ago(5));
    const original = await commit(repo, { 'feature.ts': 'feature' }, 'Feature', ago(4));
    await f.service.scan();
    await git(repo, 'checkout', '-b', 'release', base);
    await commit(repo, { 'other.ts': 'other' }, 'Release configuration', ago(3));
    await git(repo, 'cherry-pick', original);
    const p = f.store.projects()[0];
    f.service.saveProject({ ...p, branches: ['refs/heads/main'] });
    const run = await f.service.scan();
    assert.equal(run.count, 1);
    assert.equal(f.store.tasks().filter((t) => t.commits.includes(original)).length, 1);
  } finally {
    await f.close();
  }
});
test('starter adaptation after a bare initialization receives one setup estimate', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { '.gitattributes': '* text=auto' }, 'Initial commit');
    await f.service.scan();
    const files = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`src/component-${i}.tsx`, `export const C${i} = 1;`]),
    );
    await commit(repo, files, 'Import starter project');
    assert.equal((await f.service.scan()).count, 1);
    const task = f.store.tasks().find((t) => t.category === 'setup')!;
    assert.ok(task.summary.includes('adapt'));
    assert.ok(hours(task) <= 4);
  } finally {
    await f.close();
  }
});
test('new reachable commits with backdated committer dates remain eligible after baseline', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    await commit(repo, { 'a.ts': 'a' }, 'Original feature');
    await f.service.scan();
    await commit(repo, { 'b.ts': 'b' }, 'Newly reachable old-dated work', ago(200));
    assert.equal((await f.service.scan()).count, 1);
    assert.equal(
      (
        await f.service.scan({
          backfill: true,
          start: new Date(Date.now() - 250 * 86400000).toISOString().slice(0, 10),
        })
      ).count,
      0,
    );
  } finally {
    await f.close();
  }
});
test('stale scan lease recovery is transactional across two database connections', async () => {
  const f = await fixture();
  const second = new Store(f.store.path);
  try {
    f.store.setSetting('scanLease', { pid: 2147483647, token: 'stale' });
    let release!: () => void;
    const active = withScanLock(
      f.store,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await new Promise((r) => setTimeout(r, 10));
    await assert.rejects(() => withScanLock(second, async () => {}), /already running/);
    release();
    await active;
    await withScanLock(second, async () => {});
    assert.equal(f.store.getSetting('scanLease', 'missing'), null);
  } finally {
    second.close();
    await f.close();
  }
});

test('ledger reset clears derived data, preserves configuration, and rebuilds history', async () => {
  const f = await fixture();
  try {
    const repo = await f.repo();
    const hash = await commit(repo, { 'a.ts': 'export const value = 1;' });
    await f.service.scan();
    const project = f.store.projects()[0];
    const task = f.store.tasks()[0];
    assert.ok(task);
    f.service.editTask(task.id, { summary: 'My manual edit', status: 'approved' });
    const backup = f.store.backup();
    f.store.cachePut('reset-test', { summary: 'Cached suggestion' });
    f.store.claimOccurrence('reset-test', ago(1));
    f.store.setSetting('kimaiConfig', { baseUrl: 'http://localhost:8001' });
    f.store.setSetting('kimaiMappings:example', [{ projectId: project.id }]);
    f.store.db.prepare('INSERT INTO kimai_exports VALUES (?,?,?)').run('example', task.id, '{}');
    const settings = f.store.settings();
    const { lastScan, error, ...originalProject } = project;
    await f.service.resetLedger();
    for (const table of [
      'tasks',
      'task_commits',
      'commits',
      'processed',
      'reports',
      'scans',
      'ai_cache',
      'occurrences',
      'kimai_exports',
    ]) {
      assert.equal(f.store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n, 0, table);
    }
    assert.deepEqual(f.store.settings(), settings);
    assert.deepEqual(f.store.projects(), [originalProject]);
    assert.deepEqual(f.store.getSetting('kimaiMappings:example', []), [{ projectId: project.id }]);
    assert.equal(
      f.store.getSetting('kimaiConfig', { baseUrl: '' }).baseUrl,
      'http://localhost:8001',
    );
    assert.equal(f.store.getSetting(`history:${project.id}`, null), null);
    assert.equal(f.store.getSetting('newProjectCutoff', null), null);
    assert.equal(f.store.getSetting('scanLease', null), null);
    assert.equal(f.service.snapshot().progress.phase, 'Ready to scan');
    assert.equal((await f.service.scan()).count, 1);
    assert.ok(f.store.known(project.id).has(hash));
    assert.notEqual(f.store.tasks()[0].summary, 'My manual edit');
    assert.equal((await f.service.scan()).count, 0);
    await f.service.resetLedger();
    importBackup(f.store, backup);
    assert.equal(f.store.task(task.id).summary, 'My manual edit');
  } finally {
    await f.close();
  }
});

test('ledger reset refuses active scans and AI review without deleting data', async () => {
  const f = await fixture();
  try {
    await commit(await f.repo(), { 'a.ts': 'export const value = 1;' });
    await f.service.scan();
    const before = f.store.tasks();
    f.service.controller = new AbortController();
    await assert.rejects(f.service.resetLedger(), /scan to finish/);
    f.service.controller = undefined;
    f.service.aiBusy = true;
    await assert.rejects(f.service.resetLedger(), /AI review to finish/);
    f.service.aiBusy = false;
    const otherStore = new Store(f.store.path);
    try {
      await withScanLock(otherStore, async () => {
        await assert.rejects(f.service.resetLedger(), /scan is already running/);
      });
    } finally {
      otherStore.close();
    }
    assert.deepEqual(f.store.tasks(), before);
  } finally {
    await f.close();
  }
});
