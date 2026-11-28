import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../core/store.js';
import { estimate, initialRules } from '../core/config.js';
import {
  KimaiClient,
  KimaiService,
  allocationPayload,
  kimaiBaseUrl,
  kimaiConfigSchema,
} from '../core/kimai.js';
import { importBackup } from '../core/transfer.js';
import type {
  KimaiAllocation,
  KimaiConfig,
  KimaiPayload,
  Project,
  Task,
  Report,
} from '../core/types.js';

const token = 'test-secret-api-credential';
const config: KimaiConfig = {
  baseUrl: 'https://kimai.example/time',
  version: 'v2',
  auth: 'bearer',
  username: '',
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'kimai-test-'));
  const store = new Store(join(dir, 'ledger.sqlite'));
  const project: Project = {
    id: 'repository',
    path: '/example',
    commonDir: '/example/.git',
    name: 'Example',
    included: true,
    branches: [],
    discoveredAt: '2026-11-27T12:00:00Z',
  };
  store.saveProject(project);
  const task: Task = {
    id: 'a6f5935e-3586-4782-ad82-a21394198551',
    projectId: project.id,
    summary: 'Reviewed integration work',
    category: 'integration',
    dates: ['2026-11-26T18:00:00Z'],
    commits: ['a'.repeat(40)],
    paths: ['private/file.ts'],
    estimate: { ...estimate(initialRules.integration), override: 2 },
    status: 'approved',
    excluded: false,
    createdAt: '2026-11-27T12:00:00Z',
  };
  store.saveCommit(project.id, {
    hash: 'a'.repeat(40),
    parents: [],
    authorDate: task.dates[0],
    committerDate: task.dates[0],
    subject: task.summary,
    body: '',
    files: [{ path: task.paths[0], added: 1, deleted: 0 }],
    fingerprint: 'fixture',
    tree: 'b'.repeat(40),
    discoveredAt: task.createdAt,
  });
  store.saveTask(task);
  const remote: any[] = [],
    requests: { url: URL; options: RequestInit }[] = [];
  const state = { mode: 'ok', userId: 7, timezone: 'America/New_York', posts: 0 };
  const fetcher: typeof fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    requests.push({ url, options });
    const path = url.pathname.replace('/time/api/', '');
    if (path === 'users/me')
      return json({
        id: state.userId,
        username: 'nick',
        preferences: [{ name: 'timezone', value: state.timezone }],
      });
    if (path === 'customers') return json([{ id: 1, name: 'Client', visible: true }]);
    if (path === 'projects') return json([{ id: 2, name: 'Website', customer: 1, visible: true }]);
    if (path === 'activities')
      return json([
        { id: 3, name: 'Development', project: null, visible: true },
        { id: 4, name: 'Integration', project: 2, visible: true },
        { id: 5, name: 'Other project', project: 99 },
      ]);
    if (path === 'timesheets' && options.method === 'POST') {
      state.posts++;
      if (state.mode === 'reject' || (state.mode === 'reject-second' && state.posts === 2))
        return json({ message: token }, 403);
      if (state.mode === 'validation')
        return json({ children: { begin: { errors: ['Invalid'] } } });
      const payload = JSON.parse(String(options.body)) as KimaiPayload;
      const value = {
        ...payload,
        id: 100 + remote.length,
        user: state.userId,
        begin: payload.begin + '-05:00',
        end: payload.end + '-05:00',
      };
      remote.push(value);
      if (state.mode === 'lost') throw new Error('socket closed with secret ' + token);
      if (state.mode === 'rounded') {
        value.end = value.end.replace(':00-05:00', ':01-05:00');
      }
      return json(value);
    }
    if (path === 'timesheets') {
      const term = url.searchParams.get('term') ?? '';
      const page = Number(url.searchParams.get('page') ?? 1),
        size = Number(url.searchParams.get('size') ?? 100);
      return json(
        remote.filter((v) => v.description.includes(term)).slice((page - 1) * size, page * size),
      );
    }
    throw new Error('Unexpected API route ' + url.pathname);
  };
  const service = new KimaiService(store, fetcher);
  const allocation: KimaiAllocation = {
    taskId: task.id,
    begin: '2026-11-26T09:00',
    hours: 2,
    billable: false,
  };
  const scope = { taskIds: [task.id] };
  return {
    store,
    task,
    project,
    service,
    remote,
    requests,
    state,
    fetcher,
    allocation,
    scope,
    async connect(settings = config) {
      service.saveConfig(settings);
      await service.connect(token);
      service.saveMappings([
        { projectId: project.id, project: 2, activity: 3, categories: { integration: 4 } },
      ]);
    },
    close() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('Kimai URL normalization preserves subpaths and rejects credential leaks and insecure remote transport', () => {
  assert.equal(kimaiBaseUrl('https://example.com/time/api/'), 'https://example.com/time');
  assert.equal(kimaiBaseUrl('http://127.0.0.1:9000/'), 'http://127.0.0.1:9000');
  for (const url of [
    'http://example.com',
    'https://u:p@example.com',
    'https://example.com?token=x',
    'file:///tmp/a',
  ])
    assert.throws(() => kimaiBaseUrl(url));
  assert.throws(() => kimaiConfigSchema.parse({ ...config, version: 'v1' }));
  assert.throws(() => kimaiConfigSchema.parse({ ...config, auth: 'legacy' }));
});

for (const settings of [
  { ...config, version: 'v1' as const, auth: 'legacy' as const, username: 'nick' },
  { ...config, auth: 'legacy' as const, username: 'nick' },
  config,
])
  test(`Kimai ${settings.version} ${settings.auth} authenticates and creates exact completed entries`, async () => {
    const f = fixture();
    try {
      await f.connect(settings);
      const p = f.service.makePreview(f.scope, [f.allocation], token);
      assert.equal(p.ready, true);
      assert.equal(p.rows[0].payloads[0].activity, 4);
      assert.equal(p.rows[0].payloads[0].description, f.task.summary);
      assert.equal(p.rows[0].payloads[0].end, '2026-11-26T11:00:00');
      assert.match(await f.service.send(p.id, token), /1 Kimai entries confirmed/);
      assert.equal(f.state.posts, 1);
      for (const r of f.requests) {
        assert.equal(r.options.redirect, 'error');
        const h = r.options.headers as Record<string, string>;
        if (settings.auth === 'bearer') {
          assert.equal(h.Authorization, `Bearer ${token}`);
          assert.equal(h['X-AUTH-TOKEN'], undefined);
        } else {
          assert.equal(h['X-AUTH-USER'], 'nick');
          assert.equal(h['X-AUTH-TOKEN'], token);
          assert.equal(h.Authorization, undefined);
        }
      }
      assert.equal(f.store.kimaiExports()[0].pieces[0].remoteId, 100);
      const body = f.requests.find((r) => r.options.method === 'POST')!.options.body as string;
      assert.equal(JSON.parse(body).description, f.task.summary);
      assert.ok(!body.includes('private/file.ts'));
      assert.ok(!JSON.stringify(f.store.backup()).includes(token));
      const again = f.service.makePreview(f.scope, [f.allocation], token);
      assert.equal(again.ready, false);
      await assert.rejects(f.service.send(again.id, token), /fresh, valid/);
      assert.equal(f.state.posts, 1);
    } finally {
      f.close();
    }
  });

test('Kimai only exports approved included tasks and blocks stale report snapshots', async () => {
  const f = fixture();
  try {
    await f.connect();
    f.store.saveTask({ ...f.task, status: 'review' });
    assert.equal(f.service.makePreview(f.scope, undefined, token).rows.length, 0);
    f.store.saveTask({ ...f.task, excluded: true });
    assert.equal(f.service.makePreview(f.scope, undefined, token).rows.length, 0);
    const report: Report = {
      id: 'report',
      title: 'Historical report',
      kind: 'incremental',
      from: '2026-11-26T00:00:00Z',
      to: '2026-11-27T00:00:00Z',
      createdAt: '2026-11-27T12:00:00Z',
      revision: 1,
      tasks: [{ ...f.task, projectName: 'Example', evidence: [] }],
    };
    f.store.report(report);
    const p = f.service.makePreview({ reportId: report.id }, [f.allocation], token);
    assert.equal(p.ready, false);
    assert.match(p.rows[0].error!, /snapshot differs/);
    assert.equal(f.state.posts, 0);
  } finally {
    f.close();
  }
});

test('Kimai freezes preview data, rejects task edits, changed credentials, account or timezone changes', async () => {
  const f = fixture();
  try {
    await f.connect();
    let p = f.service.makePreview(f.scope, [f.allocation], token);
    p.rows[0].payloads[0].description = 'Mutated caller data';
    f.store.saveTask({ ...f.task, summary: 'Edited after preview' });
    await assert.rejects(f.service.send(p.id, token), /task changed/);
    f.store.saveTask(f.task);
    p = f.service.makePreview(f.scope, [f.allocation], token);
    await assert.rejects(f.service.send(p.id, 'other-token'), /fresh, valid/);
    p = f.service.makePreview(f.scope, [f.allocation], token);
    f.state.userId = 8;
    await assert.rejects(f.service.send(p.id, token), /account or timezone changed/);
    f.state.userId = 7;
    p = f.service.makePreview(f.scope, [f.allocation], token);
    f.state.timezone = 'Europe/London';
    await assert.rejects(f.service.send(p.id, token), /account or timezone changed/);
    assert.equal(f.state.posts, 0);
  } finally {
    f.close();
  }
});

test('Kimai requires explicit dates for multi-day tasks and supports multiple allocations', async () => {
  const f = fixture();
  try {
    await f.connect();
    f.store.saveTask({ ...f.task, dates: [...f.task.dates, '2026-11-25T15:00:00Z'] });
    assert.match(
      f.service.makePreview(f.scope, undefined, token).rows[0].error!,
      /Choose a work date/,
    );
    const p = f.service.makePreview(
      f.scope,
      [f.allocation, { ...f.allocation, begin: '2026-11-25T09:00', hours: 1, billable: true }],
      token,
    );
    assert.equal(p.rows[0].payloads.length, 2);
    await f.service.send(p.id, token);
    assert.equal(f.state.posts, 2);
    assert.equal(f.store.kimaiExports()[0].pieces.length, 2);
  } finally {
    f.close();
  }
});

test('Kimai timezone math preserves elapsed duration across DST and rejects ambiguous wall times', () => {
  const f = fixture();
  try {
    const mapping = { projectId: f.project.id, project: 2, activity: 3 };
    const payload = allocationPayload(
      { ...f.allocation, begin: '2026-03-08T01:00', hours: 2 },
      mapping,
      f.task,
      'America/New_York',
      0,
    );
    assert.equal(payload.end, '2026-03-08T04:00:00');
    for (const begin of ['2026-03-08T02:30', '2026-11-01T01:30'])
      assert.throws(() =>
        allocationPayload({ ...f.allocation, begin }, mapping, f.task, 'America/New_York', 0),
      );
    assert.throws(() =>
      allocationPayload(
        { ...f.allocation, begin: '2026-11-01T00:30', hours: 1 },
        mapping,
        f.task,
        'America/New_York',
        0,
      ),
    );
    assert.throws(() =>
      allocationPayload({ ...f.allocation, hours: 25 }, mapping, f.task, 'America/New_York', 0),
    );
  } finally {
    f.close();
  }
});

test('Kimai lost POST response stays uncertain and reconciles without a second write', async () => {
  const f = fixture();
  try {
    await f.connect();
    f.state.mode = 'lost';
    await f.service.send(f.service.makePreview(f.scope, [f.allocation], token).id, token);
    assert.equal(f.store.kimaiExports()[0].pieces[0].state, 'uncertain');
    assert.ok(!f.store.kimaiExports()[0].pieces[0].error!.includes(token));
    assert.equal(f.service.makePreview(f.scope, [f.allocation], token).ready, false);
    await f.service.reconcile(f.task.id, false, token);
    assert.equal(f.store.kimaiExports()[0].pieces[0].state, 'sent');
    assert.equal(f.state.posts, 1);
  } finally {
    f.close();
  }
});

test('Kimai handles validation bodies with HTTP 200 and requires explicit missing-entry confirmation', async () => {
  const f = fixture();
  try {
    await f.connect();
    f.state.mode = 'validation';
    await f.service.send(f.service.makePreview(f.scope, [f.allocation], token).id, token);
    assert.equal(f.store.kimaiExports()[0].pieces[0].state, 'uncertain');
    await f.service.reconcile(f.task.id, false, token);
    assert.equal(f.store.kimaiExports()[0].pieces[0].state, 'uncertain');
    await f.service.reconcile(f.task.id, true, token);
    assert.equal(f.store.kimaiExports()[0].pieces[0].state, 'failed');
    f.state.mode = 'ok';
    await f.service.send(f.service.makePreview(f.scope, [f.allocation], token).id, token);
    assert.equal(f.store.kimaiExports()[0].pieces[0].state, 'sent');
    assert.equal(f.state.posts, 2);
  } finally {
    f.close();
  }
});

test('Kimai rounding or changed remote values require reconciliation and never silently overwrite entries', async () => {
  const f = fixture();
  try {
    await f.connect();
    f.state.mode = 'rounded';
    await f.service.send(f.service.makePreview(f.scope, [f.allocation], token).id, token);
    assert.equal(f.store.kimaiExports()[0].pieces[0].state, 'uncertain');
    await f.service.reconcile(f.task.id, true, token);
    assert.equal(f.store.kimaiExports()[0].pieces[0].state, 'uncertain');
    assert.equal(f.state.posts, 1);
  } finally {
    f.close();
  }
});

test('Kimai rejects foreign-project activities and can retry definite rejection using saved payloads', async () => {
  const f = fixture();
  try {
    await f.connect();
    assert.throws(
      () => f.service.saveMappings([{ projectId: f.project.id, project: 2, activity: 5 }]),
      /unavailable/,
    );
    f.state.mode = 'reject';
    await f.service.send(f.service.makePreview(f.scope, [f.allocation], token).id, token);
    assert.equal(f.store.kimaiExports()[0].pieces[0].state, 'failed');
    assert.ok(!JSON.stringify(f.store.backup()).includes(token));
    f.state.mode = 'ok';
    const p = f.service.makePreview(f.scope, [{ ...f.allocation, hours: 6 }], token);
    assert.equal(p.rows[0].payloads[0].end, '2026-11-26T11:00:00');
    await f.service.send(p.id, token);
    assert.equal(f.store.kimaiExports()[0].pieces[0].state, 'sent');
  } finally {
    f.close();
  }
});

test('Kimai preserves per-entry progress in partial batches and blocks simultaneous exports', async () => {
  const f = fixture();
  try {
    await f.connect();
    f.state.mode = 'reject-second';
    const p = f.service.makePreview(
      f.scope,
      [f.allocation, { ...f.allocation, begin: '2026-11-26T13:00' }],
      token,
    );
    const sending = f.service.send(p.id, token);
    await assert.rejects(f.service.send(p.id, token), /Wait for/);
    await sending;
    assert.equal(f.state.posts, 2);
    assert.deepEqual(
      f.store.kimaiExports()[0].pieces.map((p) => p.state),
      ['sent', 'failed'],
    );
    f.state.mode = 'ok';
    await f.service.send(f.service.makePreview(f.scope, [f.allocation], token).id, token);
    assert.equal(f.state.posts, 3);
    assert.equal(f.remote.length, 2);
    f.store.setSetting('kimaiExportLease', { owner: 'other-process', until: Date.now() + 10000 });
    await assert.rejects(f.service.reconcile(f.task.id, false, token), /Another Kimai export/);
  } finally {
    f.close();
  }
});

test('Kimai backup restore preserves mappings and export identities; reconciliation prevents old-backup duplicates', async () => {
  const f = fixture(),
    restored = fixture();
  try {
    await f.connect();
    const oldBackup = f.store.backup();
    await f.service.send(f.service.makePreview(f.scope, [f.allocation], token).id, token);
    importBackup(restored.store, f.store.backup());
    const service = new KimaiService(restored.store, f.fetcher);
    await service.connect(token);
    assert.equal(service.snapshot().mappings.length, 1);
    assert.equal(service.makePreview(f.scope, [f.allocation], token).ready, false);
    // Simulate a backup made before the first upload. Reviewed values prevent a duplicate.
    restored.store.db.prepare('DELETE FROM kimai_exports').run();
    importBackup(restored.store, oldBackup);
    await service.send(service.makePreview(f.scope, [f.allocation], token).id, token);
    assert.equal(f.state.posts, 1);
    assert.equal(restored.store.kimaiExports()[0].pieces[0].state, 'sent');
    const invalid = structuredClone(f.store.backup());
    invalid.kimai.exports[0].taskId = 'missing';
    assert.throws(() => importBackup(restored.store, invalid), /invalid Kimai export/);
  } finally {
    restored.close();
    f.close();
  }
});

test('Kimai blocks split and merged replacements of exported work and exposes changed tasks', async () => {
  const f = fixture();
  try {
    await f.connect();
    await f.service.send(f.service.makePreview(f.scope, [f.allocation], token).id, token);
    const replacement = { ...f.task, id: 'replacement', replaces: [f.task.id] };
    f.store.saveTask(replacement);
    assert.match(
      f.service.makePreview(
        { taskIds: [replacement.id] },
        [{ ...f.allocation, taskId: replacement.id }],
        token,
      ).rows[0].error!,
      /already exported/,
    );
    const descendant = { ...replacement, id: 'descendant', replaces: [replacement.id] };
    f.store.saveTask(descendant);
    assert.match(
      f.service.makePreview(
        { taskIds: [descendant.id] },
        [{ ...f.allocation, taskId: descendant.id }],
        token,
      ).rows[0].error!,
      /already exported/,
    );
    f.store.saveTask({ ...f.task, summary: 'Updated task' });
    assert.deepEqual(f.service.snapshot().changedTaskIds, [f.task.id]);
  } finally {
    f.close();
  }
});

test('Kimai pagination reconciles summary-only entries after the first page', async () => {
  const f = fixture();
  try {
    await f.connect();
    const payload = f.service.makePreview(f.scope, [f.allocation], token).rows[0].payloads[0];
    for (let index = 0; index < 100; index++)
      f.remote.push({ id: index + 1, description: `${f.task.summary} unrelated entry` });
    f.remote.push({
      ...payload,
      id: 222,
      user: 7,
      begin: payload.begin + '-05:00',
      end: payload.end + '-05:00',
    });
    await f.service.send(f.service.makePreview(f.scope, [f.allocation], token).id, token);
    assert.equal(f.state.posts, 0);
    assert.equal(f.store.kimaiExports()[0].pieces[0].remoteId, 222);
  } finally {
    f.close();
  }
});

test('Kimai retries remove the legacy suffix from saved rejected drafts', async () => {
  const f = fixture();
  try {
    await f.connect();
    f.state.mode = 'reject';
    await f.service.send(f.service.makePreview(f.scope, [f.allocation], token).id, token);
    const record = f.store.kimaiExports()[0];
    record.pieces[0].payload.description += `\n\nEstimated effort reviewed for export. [transformable-task:${f.task.id}:0]`;
    f.store.saveKimaiExport(record);
    const preview = f.service.makePreview(f.scope, [f.allocation], token);
    assert.equal(preview.rows[0].payloads[0].description, f.task.summary);
    f.state.mode = 'ok';
    await f.service.send(preview.id, token);
    assert.equal(f.remote[0].description, f.task.summary);
    assert.equal(f.store.kimaiExports()[0].pieces[0].payload.description, f.task.summary);
  } finally {
    f.close();
  }
});

test('Kimai recognizes older marked entries without uploading them again', async () => {
  const f = fixture();
  try {
    await f.connect();
    const payload = f.service.makePreview(f.scope, [f.allocation], token).rows[0].payloads[0];
    f.remote.push({
      ...payload,
      description: `${f.task.summary}\n\nEstimated effort reviewed for export. [transformable-task:${f.task.id}:0]`,
      id: 222,
      user: 7,
      begin: payload.begin + '-05:00',
      end: payload.end + '-05:00',
    });
    await f.service.send(f.service.makePreview(f.scope, [f.allocation], token).id, token);
    assert.equal(f.state.posts, 0);
    assert.equal(f.store.kimaiExports()[0].pieces[0].remoteId, 222);
  } finally {
    f.close();
  }
});

test('Kimai blocks duplicate summary-only matches until manual review', async () => {
  const f = fixture();
  try {
    await f.connect();
    const payload = f.service.makePreview(f.scope, [f.allocation], token).rows[0].payloads[0];
    for (const id of [221, 222])
      f.remote.push({
        ...payload,
        id,
        user: 7,
        begin: payload.begin + '-05:00',
        end: payload.end + '-05:00',
      });
    await f.service.send(f.service.makePreview(f.scope, [f.allocation], token).id, token);
    assert.equal(f.state.posts, 0);
    assert.equal(f.store.kimaiExports()[0].pieces[0].state, 'uncertain');
    await f.service.reconcile(f.task.id, true, token);
    assert.equal(f.store.kimaiExports()[0].pieces[0].state, 'uncertain');
  } finally {
    f.close();
  }
});

test('Kimai transport rejects redirects and does not include raw error responses in diagnostics', async () => {
  const client = new KimaiClient(config, token, async (_url, options) => {
    assert.equal(options?.redirect, 'error');
    return json({ message: token }, 401);
  });
  await assert.rejects(
    client.account(),
    (e) => String(e).includes('401') && !String(e).includes(token),
  );
});

test('Kimai rejected drafts can be corrected, but sent or uncertain entries cannot be discarded', async () => {
  const f = fixture();
  try {
    await f.connect();
    f.state.mode = 'reject';
    await f.service.send(f.service.makePreview(f.scope, [f.allocation], token).id, token);
    await f.service.discardDraft(f.task.id, token);
    assert.equal(f.store.kimaiExports().length, 0);
    f.state.mode = 'lost';
    await f.service.send(
      f.service.makePreview(f.scope, [{ ...f.allocation, hours: 1 }], token).id,
      token,
    );
    await assert.rejects(f.service.discardDraft(f.task.id, token), /unsent or rejected/);
    await f.service.reconcile(f.task.id, false, token);
    await assert.rejects(f.service.discardDraft(f.task.id, token), /unsent or rejected/);
    assert.equal(f.store.kimaiExports()[0].pieces[0].payload.end, '2026-11-26T10:00:00');
  } finally {
    f.close();
  }
});

test('Kimai schema migration from v1 preserves existing tasks and reports', () => {
  const f = fixture();
  const path = f.store.path;
  try {
    f.store.db.exec('DROP TABLE kimai_exports; PRAGMA user_version=1;');
    f.store.close();
    const migrated = new Store(path);
    try {
      assert.equal(migrated.task(f.task.id).summary, f.task.summary);
      assert.deepEqual(migrated.kimaiExports(), []);
      assert.equal((migrated.db.prepare('PRAGMA user_version').get() as any).user_version, 2);
    } finally {
      migrated.close();
    }
  } finally {
    rmSync(join(path, '..'), { recursive: true, force: true });
  }
});
