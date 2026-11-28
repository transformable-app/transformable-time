import { z } from 'zod';
import { readFile, realpath } from 'node:fs/promises';
import { join, dirname, basename, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Store, id } from './store.js';
import { settingsSchema, hours, ruleSchema, authorEmailsSchema } from './config.js';
import { git } from './git.js';
import { proposalSchema } from './ai.js';
import { localDate } from './dates.js';
import { categories } from './types.js';
import {
  kimaiConfigSchema,
  kimaiMappingsSchema,
  kimaiRecordSchema,
  kimaiDestination,
} from './kimai.js';
import type { Task, Commit, Project, Report, TaskView, ExportScope, Scan } from './types.js';
const hash = z.string().regex(/^[a-f0-9]{40,64}$/);
const timestamp = z.string().refine((v) => Number.isFinite(Date.parse(v)), 'Invalid timestamp');
const estimateSchema = z.object({
  implementation: z.number().nonnegative().max(10000),
  testing: z.number().nonnegative().max(10000),
  deployment: z.number().nonnegative().max(10000),
  rounded: z.number().nonnegative().max(30000),
  override: z.number().nonnegative().max(30000).nullable(),
  source: z.string().max(100),
  version: z.string().max(100),
  rationale: z.string().max(5000),
});
export const taskSchema = z.object({
  id: z.string().min(1).max(200),
  projectId: z.string().min(1),
  summary: z.string().min(1).max(5000),
  category: z.enum([
    'dependencies',
    'small-ui',
    'ui-feature',
    'backend',
    'integration',
    'bugfix',
    'documentation',
    'setup',
    'testing',
    'deployment',
    'maintenance',
  ]),
  dates: z.array(timestamp).min(1).max(5000),
  workDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  commits: z.array(hash).min(1).max(10000),
  paths: z.array(z.string().max(4096)).max(100000),
  estimate: estimateSchema,
  status: z.enum(['review', 'approved']),
  excluded: z.boolean(),
  followUpOf: z.string().optional(),
  replaces: z.array(z.string()).optional(),
  createdAt: timestamp,
  notes: z.string().max(10000).optional(),
  importedId: z.string().optional(),
  proposal: proposalSchema.extend({ model: z.string(), createdAt: timestamp }).optional(),
});
const commitSchema = z.object({
  hash,
  parents: z.array(hash),
  authorDate: timestamp,
  committerDate: timestamp,
  authorName: z.string().optional(),
  authorEmail: z.string().optional(),
  subject: z.string(),
  body: z.string(),
  files: z.array(
    z.object({
      path: z.string(),
      added: z.number().nonnegative(),
      deleted: z.number().nonnegative(),
    }),
  ),
  fingerprint: z.string(),
  tree: z.string(),
  discoveredAt: timestamp,
});
const projectSchema = z.object({
  id: z.string(),
  path: z.string().min(1),
  commonDir: z.string().min(1),
  name: z.string().min(1).max(200),
  included: z.boolean(),
  branches: z.array(z.string()),
  authors: authorEmailsSchema.nullable().optional(),
  discoveredAt: timestamp,
  lastScan: timestamp.optional(),
  error: z.string().optional(),
  rules: z.partialRecord(z.enum(categories), ruleSchema).optional(),
});
const reportSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.enum(['backfill', 'incremental', 'import']),
  from: timestamp,
  to: timestamp,
  createdAt: timestamp,
  revision: z.number().int().positive(),
  previousRevision: z.string().optional(),
  tasks: z.array(taskSchema.extend({ projectName: z.string(), evidence: z.array(commitSchema) })),
});
export async function readJson(path: string) {
  const text = await readFile(path, 'utf8');
  if (text.length > 128 * 1024 * 1024) throw new Error('Import exceeds 128 MB.');
  return JSON.parse(text);
}
export function importBackup(store: Store, input: unknown) {
  const data = z
    .object({
      format: z.literal('transformable-time'),
      version: z.literal(1),
      settings: settingsSchema,
      projects: z.array(projectSchema),
      tasks: z.array(taskSchema),
      commits: z.array(z.object({ projectId: z.string(), commit: commitSchema })),
      processed: z.array(z.object({ project_id: z.string(), hash })),
      reports: z.array(reportSchema),
      scans: z
        .array(
          z.object({
            id: z.string(),
            startedAt: timestamp,
            finishedAt: timestamp.optional(),
            status: z.enum(['pending', 'complete', 'partial', 'cancelled', 'interrupted']),
            errors: z.array(z.object({ project: z.string(), message: z.string() })),
            count: z.number().int().nonnegative(),
            reportId: z.string().optional(),
          }),
        )
        .default([]),
      state: z
        .array(
          z.object({
            key: z
              .string()
              .regex(
                /^(history:|authorSkipped:|authorFilter:|newProjectCutoff$|scheduleEnabledAt$|discoveryErrors$)/,
              ),
            data: z.string(),
          }),
        )
        .default([]),
      occurrences: z.array(z.object({ key: z.string(), data: z.string() })).default([]),
      kimai: z
        .object({
          config: kimaiConfigSchema.optional(),
          mappings: z
            .array(
              z.object({
                key: z.string().regex(/^kimaiMappings:[a-f0-9]{64}$/),
                data: z.string().transform((v) => kimaiMappingsSchema.parse(JSON.parse(v))),
              }),
            )
            .default([]),
          exports: z.array(kimaiRecordSchema).default([]),
        })
        .optional(),
    })
    .parse(input);
  const projects = new Set(data.projects.map((p) => p.id)),
    commits = new Set(data.commits.map((c) => `${c.projectId}:${c.commit.hash}`));
  for (const row of data.state) {
    if (row.key.startsWith('authorSkipped:') || row.key.startsWith('authorFilter:')) {
      const prefix = row.key.startsWith('authorSkipped:') ? 'authorSkipped:' : 'authorFilter:';
      if (!projects.has(row.key.slice(prefix.length)))
        throw new Error('Author filter state references an unknown project.');
      if (prefix === 'authorSkipped:') z.array(hash).parse(JSON.parse(row.data));
      else authorEmailsSchema.parse(JSON.parse(row.data));
    }
  }
  for (const t of data.tasks) {
    if (!projects.has(t.projectId) || t.commits.some((h) => !commits.has(`${t.projectId}:${h}`)))
      throw new Error('Backup has a broken task-to-commit relationship.');
  }
  if (
    data.processed.some((p) => !projects.has(p.project_id)) ||
    data.commits.some((c) => !projects.has(c.projectId))
  )
    throw new Error('Backup references an unknown project.');
  const taskIds = new Set(data.tasks.map((t) => t.id));
  for (const r of data.kimai?.exports ?? []) {
    if (
      !taskIds.has(r.taskId) ||
      r.destination !== kimaiDestination(r.baseUrl, r.userId) ||
      r.pieces.some(
        (p, index) =>
          (p.payload.description.includes('[transformable-task:') &&
            !p.payload.description.includes(`[transformable-task:${r.taskId}:${index}]`)) ||
          (p.state === 'sent' && !p.remoteId),
      )
    )
      throw new Error('Backup has an invalid Kimai export relationship.');
  }
  for (const m of data.kimai?.mappings ?? [])
    if (m.data.some((v) => !projects.has(v.projectId)))
      throw new Error('Kimai mapping references an unknown project.');
  // Merge, never replace local edits. Identity conflicts abort the whole import.
  const existingProjects = new Map(store.projects().map((p) => [p.id, p]));
  const existingTasks = new Set(store.tasks().map((t) => t.id));
  const existingReports = new Set(store.all<Report>('reports').map((r) => r.id));
  store.transaction(() => {
    for (const p of data.projects) {
      const existing = existingProjects.get(p.id);
      if (existing && existing.commonDir !== p.commonDir)
        throw new Error('Project identity conflict in backup.');
      if (!existing) store.saveProject(p as Project);
    }
    for (const c of data.commits) store.saveCommit(c.projectId, c.commit);
    for (const t of data.tasks) if (!existingTasks.has(t.id)) store.saveTask(t as Task);
    for (const p of data.processed) store.mark(p.project_id, [p.hash]);
    for (const row of data.state) {
      if (row.key.startsWith('authorSkipped:')) {
        const incoming = z.array(hash).parse(JSON.parse(row.data));
        store.setSetting(row.key, [
          ...new Set([...store.getSetting<string[]>(row.key, []), ...incoming]),
        ]);
      } else if (
        row.key.startsWith('authorFilter:') &&
        !existingProjects.has(row.key.slice('authorFilter:'.length))
      ) {
        store.setSetting(row.key, authorEmailsSchema.parse(JSON.parse(row.data)));
      }
    }
    for (const r of data.reports) if (!existingReports.has(r.id)) store.report(r as Report);
    for (const r of data.kimai?.exports ?? []) {
      const existing = store
        .kimaiExports()
        .find((v) => v.destination === r.destination && v.taskId === r.taskId);
      if (
        existing &&
        (existing.sourceHash !== r.sourceHash ||
          JSON.stringify(existing.pieces.map((p) => p.payload)) !==
            JSON.stringify(r.pieces.map((p) => p.payload)))
      )
        throw new Error('Kimai export identity conflict in backup.');
      // Preserve local delivery status. Restored credentials always require a new connection test.
      if (!existing) store.saveKimaiExport(r);
    }
    if (data.kimai?.config && !store.getSetting('kimaiConfig', null))
      store.setSetting('kimaiConfig', data.kimai.config);
    for (const m of data.kimai?.mappings ?? [])
      if (!store.getSetting(m.key, null)) store.setSetting(m.key, m.data);
    const oldScans = new Set(store.all<Scan>('scans').map((s) => s.id));
    for (const s of data.scans) if (!oldScans.has(s.id)) store.scan(s);
    if (!existingProjects.size) {
      store.saveSettings(data.settings);
      for (const row of data.state) {
        const parsed = JSON.parse(row.data);
        store.setSetting(row.key, parsed);
      }
      for (const row of data.occurrences)
        store.db.prepare('INSERT OR IGNORE INTO occurrences VALUES (?,?)').run(row.key, row.data);
    }
  });
  return `${data.tasks.filter((t) => !existingTasks.has(t.id)).length} tasks imported. Existing edits preserved.`;
}
const legacyCommit = z.object({
  hash,
  author_date: timestamp,
  commit_date: timestamp,
  subject: z.string(),
  body: z.string().default(''),
  files: z.array(z.tuple([z.string(), z.string(), z.string()])),
  repo: z.string().optional(),
  project: z.string().optional(),
});
const legacyRows = z.array(
  z.object({
    id: z.string(),
    project: z.string().min(1),
    date: z.string(),
    task_summary: z.string().min(1),
    implementation_hours: z.number().nonnegative(),
    testing_hours: z.number().nonnegative(),
    deployment_hours: z.number().nonnegative(),
    estimated_hours: z.number().int().nonnegative(),
    commits: z.array(legacyCommit).min(1),
    category: z.string(),
  }),
);
export async function importLegacy(store: Store, tasksPath: string, statePath?: string) {
  const rows = legacyRows.parse(await readJson(tasksPath));
  let state: any = {};
  if (statePath) {
    state = z
      .object({
        repositories: z.array(
          z.object({ path: z.string(), known_reachable_hashes: z.array(hash) }),
        ),
        last_report_cutoff: timestamp,
        initial_window_start: timestamp,
        reported_commits: z.array(z.object({ project: z.string(), hash })).optional(),
        excluded_commits: z.array(z.object({ project: z.string(), hash })).optional(),
      })
      .passthrough()
      .parse(await readJson(statePath));
  }
  const projects = new Map<string, Project>();
  for (const row of rows) {
    if (projects.has(row.project)) continue;
    const path = resolve(
      row.commits.find((c) => c.repo)?.repo ??
        join(store.settings().roots[0] ?? dirname(tasksPath), row.project),
    );
    const commonDir = await git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
      .then((s) => s.trim())
      .then((p) => realpath(p))
      .catch(() => join(path, '.git'));
    const existing = store.projects().find((p) => p.commonDir === commonDir || p.path === path);
    projects.set(
      row.project,
      existing ?? {
        id: id(),
        name: row.project,
        path,
        commonDir,
        included: true,
        branches: [],
        discoveredAt: new Date().toISOString(),
      },
    );
  }
  const tasks: Task[] = [];
  const commits: { projectId: string; commit: Commit }[] = [];
  for (const row of rows) {
    const project = projects.get(row.project)!;
    const stable = `legacy-${createHash('sha256').update(`${project.path}:${row.id}`).digest('hex').slice(0, 32)}`;
    if (store.tasks().some((t) => t.id === stable)) continue;
    for (const c of row.commits)
      commits.push({
        projectId: project.id,
        commit: {
          hash: c.hash,
          parents: [],
          authorDate: c.author_date,
          committerDate: c.commit_date,
          subject: c.subject,
          body: c.body,
          files: c.files.map(([a, d, path]) => ({
            path,
            added: Number(a) || 0,
            deleted: Number(d) || 0,
          })),
          fingerprint: `legacy:${c.hash}`,
          tree: '',
          discoveredAt: new Date().toISOString(),
        },
      });
    tasks.push({
      id: stable,
      projectId: project.id,
      summary: row.task_summary,
      category:
        row.category in store.settings().rules ? (row.category as Task['category']) : 'maintenance',
      dates: [...new Set(row.commits.map((c) => c.commit_date))].sort(),
      workDate: /^\d{4}-\d{2}-\d{2}$/.test(row.date) ? row.date : undefined,
      commits: row.commits.map((c) => c.hash),
      paths: [...new Set(row.commits.flatMap((c) => c.files.map((f) => f[2])))],
      estimate: {
        implementation: row.implementation_hours,
        testing: row.testing_hours,
        deployment: row.deployment_hours,
        rounded: row.estimated_hours,
        override: null,
        source: 'legacy-import',
        version: 'legacy-heuristic',
        rationale: 'Imported estimate preserved exactly. Review against project scope.',
      },
      status: 'review',
      excluded: false,
      createdAt: new Date().toISOString(),
      importedId: row.id,
      notes:
        'Imported historical estimate; dates and hours preserved. Several tasks may share a bulk commit.',
    });
  }
  store.transaction(() => {
    for (const p of projects.values()) store.saveProject(p);
    for (const { projectId, commit } of commits) {
      store.saveCommit(projectId, commit);
      store.mark(projectId, [commit.hash]);
    }
    for (const t of tasks) store.saveTask(t);
    for (const r of state.repositories ?? []) {
      let project =
        [...projects.values()].find((p) => p.path === r.path) ??
        store.projects().find((p) => p.path === r.path);
      if (!project) {
        project = {
          id: id(),
          path: r.path,
          commonDir: join(r.path, '.git'),
          name: basename(r.path),
          included: true,
          branches: [],
          discoveredAt: new Date().toISOString(),
        };
        store.saveProject(project);
      }
      store.mark(project.id, r.known_reachable_hashes);
      store.setSetting(`history:${project.id}`, state.initial_window_start);
    }
    for (const c of [...(state.reported_commits ?? []), ...(state.excluded_commits ?? [])]) {
      const p = projects.get(c.project) ?? store.projects().find((p) => p.name === c.project);
      if (p) store.mark(p.id, [c.hash]);
    }
    if (state.last_report_cutoff) store.setSetting('newProjectCutoff', state.last_report_cutoff);
    if (tasks.length)
      store.report({
        id: id(),
        title: 'Imported historical backfill',
        kind: 'import',
        from: state.initial_window_start ?? tasks.flatMap((t) => t.dates).sort()[0],
        to:
          state.last_report_cutoff ??
          tasks
            .flatMap((t) => t.dates)
            .sort()
            .at(-1)!,
        createdAt: new Date().toISOString(),
        revision: 1,
        tasks: store.views(tasks),
      });
  });
  return `${tasks.length} historical tasks imported with evidence and reported checkpoints.`;
}
export function selectScope(store: Store, scope: ExportScope) {
  if (scope.reportId) {
    const report = store.all<Report>('reports').find((r) => r.id === scope.reportId);
    if (!report) throw new Error('Report does not exist.');
    return {
      label: `${report.title} · revision ${report.revision}`,
      tasks: report.tasks.filter((t) => !t.excluded),
    };
  }
  if (!Array.isArray(scope.taskIds))
    throw new Error('Choose a report or an explicit filtered ledger selection.');
  const ids = new Set(scope.taskIds);
  return { label: 'Filtered task ledger', tasks: store.views().filter((t) => ids.has(t.id)) };
}
function dateLabel(task: TaskView, zone: string) {
  if (task.workDate) return task.workDate;
  const dates = [...new Set(task.dates.map((d) => localDate(d, zone)))].sort();
  return dates.length > 1 ? `${dates[0]} – ${dates.at(-1)}` : dates[0];
}
export const csvCell = (value: unknown) => {
  let text = String(value ?? '');
  if (/^[\s\u0000-\u001f]*[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
};
export function csv(tasks: TaskView[], zone: string) {
  return (
    '\uFEFF' +
    [
      ['Date', 'Project name', 'Task summary', 'Estimated hours'],
      ...tasks.map((t) => [dateLabel(t, zone), t.projectName, t.summary, hours(t)]),
    ]
      .map((row) => row.map(csvCell).join(','))
      .join('\r\n') +
    '\r\n'
  );
}
const htmlEscape = (s: unknown) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
export function html(tasks: TaskView[], zone: string, label: string) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>transformable.app report</title><style>body{font:15px -apple-system,BlinkMacSystemFont,sans-serif;color:#23382f;background:#f7f6f1;padding:50px;max-width:1400px;margin:auto}h1{font:40px Georgia}table{width:100%;border-collapse:collapse;background:white}td,th{padding:15px;text-align:left;border-bottom:1px solid #ddd}td:last-child,th:last-child{text-align:right}p,small{color:#627269}footer{margin-top:30px}</style><h1>transformable.app</h1><p>${htmlEscape(label)} · ${htmlEscape(zone)} · Exported ${htmlEscape(new Date().toISOString())}</p><p>${tasks.length} tasks · ${tasks.reduce((n, t) => n + hours(t), 0)} estimated hours</p><table><thead><tr><th>Date</th><th>Project name</th><th>Task summary</th><th>Estimated hours</th></tr></thead><tbody>${tasks.map((t) => `<tr><td>${htmlEscape(dateLabel(t, zone))}</td><td>${htmlEscape(t.projectName)}</td><td>${htmlEscape(t.summary)}</td><td>${hours(t)}</td></tr>`).join('')}</tbody></table><footer>Estimates are reviewable scope allowances, not actual tracked time. Git dates do not prove when all work occurred.</footer></html>`;
}
