import { dirname, basename } from 'node:path';
import { z } from 'zod';
import { Store, id } from './store.js';
import { discover, projectAuthors } from './git.js';
import { scan, withScanLock } from './scan.js';
import { estimate, hours, settingsSchema, ruleSchema, authorEmailsSchema } from './config.js';
import { models, propose, proposalSchema } from './ai.js';
import { importLegacy, importBackup, selectScope, csv, html, taskSchema } from './transfer.js';
import { latestOccurrence } from './dates.js';
import { KimaiService } from './kimai.js';
import type {
  Task,
  Project,
  Progress,
  ScanOptions,
  Scan,
  Report,
  Settings,
  ExportScope,
  WorkspaceAuthors,
} from './types.js';
export class Service {
  kimai: KimaiService;
  progress: Progress = { running: false, phase: 'Ready to scan', current: 0, total: 0 };
  controller?: AbortController;
  aiBusy = false;
  constructor(
    public store: Store,
    private publish: (p: Progress) => void = () => {},
  ) {
    this.kimai = new KimaiService(store);
  }
  assertIdle() {
    if (this.controller) throw new Error('Wait for the current scan to finish.');
  }
  snapshot() {
    return {
      settings: this.store.settings(),
      projects: this.store.projects(),
      tasks: this.store.views(),
      reports: this.store
        .all<Report>('reports')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      scans: this.store
        .all<Scan>('scans')
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
        .slice(0, 30),
      progress: this.progress,
      dataPath: dirname(this.store.path),
      kimai: this.kimai.snapshot(),
    };
  }
  kimaiSaveConfig(input: unknown) {
    this.kimai.saveConfig(input);
  }
  kimaiInvalidate() {
    this.kimai.invalidate();
  }
  kimaiConnect(token: string) {
    return this.kimai.connect(token);
  }
  kimaiSaveMappings(input: unknown) {
    this.kimai.saveMappings(input);
  }
  kimaiPreview(scope: unknown, allocations: unknown, token: string) {
    return this.kimai.makePreview(scope, allocations, token);
  }
  kimaiExport(previewId: string, token: string) {
    return this.kimai.send(z.string().uuid().parse(previewId), token);
  }
  kimaiReconcile(taskId: string, confirmMissing: boolean, token: string) {
    return this.kimai.reconcile(
      z.string().min(1).max(200).parse(taskId),
      z.boolean().parse(confirmMissing),
      token,
    );
  }
  kimaiDiscardDraft(taskId: string, token: string) {
    return this.kimai.discardDraft(z.string().min(1).max(200).parse(taskId), token);
  }
  async discover() {
    this.assertIdle();
    const s = this.store.settings();
    const { found, errors } = await discover(s.roots, s.depth);
    let added = 0;
    this.store.transaction(() => {
      for (const repo of found) {
        if (this.store.projects().some((p) => p.commonDir === repo.commonDir)) continue;
        this.store.saveProject({
          id: id(),
          path: repo.path,
          commonDir: repo.commonDir,
          name: basename(repo.path),
          included: true,
          branches: [],
          discoveredAt: new Date().toISOString(),
        });
        added++;
      }
      this.store.setSetting('discoveryErrors', errors);
    });
    if (errors.length)
      throw new Error(
        `Discovered ${added} projects. ${errors.length} folders could not be read: ${errors
          .map((e) => `${e.path}: ${e.message}`)
          .slice(0, 4)
          .join('; ')}`,
      );
    return added;
  }
  async scan(options: ScanOptions = {}, occurrence?: string) {
    if (this.controller) throw new Error('A scan is already running.');
    this.controller = new AbortController();
    try {
      await this.discoverForScan();
      const run = await scan(
        this.store,
        options,
        (p) => {
          this.progress = p;
          this.publish(p);
        },
        this.controller.signal,
        occurrence,
      );
      return run;
    } finally {
      this.controller = undefined;
      this.progress = { ...this.progress, running: false };
      this.publish(this.progress);
    }
  }
  async discoverForScan() {
    const { found, errors } = await discover(
      this.store.settings().roots,
      this.store.settings().depth,
      this.controller?.signal,
    );
    this.store.transaction(() => {
      for (const repo of found)
        if (!this.store.projects().some((p) => p.commonDir === repo.commonDir))
          this.store.saveProject({
            id: id(),
            path: repo.path,
            commonDir: repo.commonDir,
            name: basename(repo.path),
            included: true,
            branches: [],
            discoveredAt: new Date().toISOString(),
          });
    });
    if (!found.length && !this.store.projects().length && errors.length)
      throw new Error(errors.map((e) => `${e.path}: ${e.message}`).join('; '));
    this.store.setSetting('discoveryErrors', errors);
  }
  cancel() {
    this.controller?.abort();
  }
  async resetLedger() {
    this.assertIdle();
    if (this.aiBusy) throw new Error('Wait for AI review to finish.');
    await withScanLock(this.store, async () => {
      this.kimai.invalidate();
      this.store.resetLedger();
    });
    this.progress = { running: false, phase: 'Ready to scan', current: 0, total: 0 };
    this.publish(this.progress);
    return 'Task ledger reset. Scan now to rebuild it from Git history.';
  }
  saveSettings(input: unknown) {
    this.assertIdle();
    this.store.saveSettings(settingsSchema.parse(input));
  }
  saveProject(input: unknown) {
    this.assertIdle();
    const value = z
      .object({
        id: z.string(),
        name: z.string().min(1).max(200),
        included: z.boolean(),
        branches: z.array(z.string().regex(/^refs\/(heads|remotes)\/[a-zA-Z0-9_./-]+$/)).max(30),
        authors: authorEmailsSchema.nullable().optional(),
        rules: z.record(z.string(), ruleSchema).optional(),
      })
      .parse(input);
    const current = this.store.project(value.id);
    this.store.saveProject({ ...current, ...value } as Project);
  }
  projectAuthors(projectId: string) {
    return projectAuthors(this.store.project(z.string().min(1).max(200).parse(projectId)));
  }
  setProjectsIncluded(input: unknown) {
    this.assertIdle();
    const included = z.boolean().parse(input);
    this.store.transaction(() => {
      for (const project of this.store.projects())
        if (project.included !== included) this.store.saveProject({ ...project, included });
    });
  }
  async allProjectAuthors(): Promise<WorkspaceAuthors> {
    const projects = this.store.projects();
    const authors = new Map<string, WorkspaceAuthors['authors'][number]>();
    const errors: WorkspaceAuthors['errors'] = [];
    // Bound parallel Git reads across large workspaces, including excluded projects.
    for (let offset = 0; offset < projects.length; offset += 4) {
      const batch = projects.slice(offset, offset + 4);
      const results = await Promise.allSettled(batch.map((p) => projectAuthors(p)));
      results.forEach((result, index) => {
        const project = batch[index];
        if (result.status === 'rejected') {
          errors.push({
            projectId: project.id,
            projectName: project.name,
            message: result.reason instanceof Error ? result.reason.message : String(result.reason),
          });
          return;
        }
        for (const author of result.value) {
          const previous = authors.get(author.email);
          if (previous) {
            previous.commits += author.commits;
            previous.projects.push(project.name);
          } else authors.set(author.email, { ...author, projects: [project.name] });
        }
      });
    }
    return {
      authors: [...authors.values()].sort(
        (a, b) => b.commits - a.commits || a.email.localeCompare(b.email),
      ),
      errors,
      projectCount: projects.length,
    };
  }
  editTask(taskId: string, input: unknown) {
    const t = this.store.task(taskId);
    const patch = z
      .object({
        summary: z.string().min(1).max(5000).optional(),
        category: taskSchema.shape.category.optional(),
        workDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        status: z.enum(['review', 'approved']).optional(),
        excluded: z.boolean().optional(),
        notes: z.string().max(10000).optional(),
        estimate: taskSchema.shape.estimate.optional(),
      })
      .strict()
      .parse(input);
    if (patch.workDate)
      new Intl.DateTimeFormat('en').format(new Date(patch.workDate + 'T12:00:00Z'));
    this.store.transaction(() => this.store.saveTask({ ...t, ...patch }));
  }
  mergeTasks(ids: string[], summary: string) {
    this.assertIdle();
    if (ids.length < 2 || ids.length > 100) throw new Error('Select between 2 and 100 tasks.');
    const tasks = [...new Set(ids)].map((x) => this.store.task(x));
    if (new Set(tasks.map((t) => t.projectId)).size !== 1)
      throw new Error('Merge tasks within one project.');
    const first = tasks[0];
    const merged: Task = {
      ...first,
      id: id(),
      replaces: tasks.map((t) => t.id),
      summary: z.string().min(1).max(5000).parse(summary),
      commits: [...new Set(tasks.flatMap((t) => t.commits))],
      paths: [...new Set(tasks.flatMap((t) => t.paths))],
      dates: [...new Set(tasks.flatMap((t) => t.dates))].sort(),
      estimate: {
        ...first.estimate,
        implementation: tasks.reduce((n, t) => n + t.estimate.implementation, 0),
        testing: tasks.reduce((n, t) => n + t.estimate.testing, 0),
        deployment: tasks.reduce((n, t) => n + t.estimate.deployment, 0),
        rounded: Math.ceil(
          tasks.reduce(
            (n, t) => n + t.estimate.implementation + t.estimate.testing + t.estimate.deployment,
            0,
          ),
        ),
        override: Math.ceil(tasks.reduce((n, t) => n + hours(t), 0)),
        source: 'manual-merge',
      },
      status: 'review',
      createdAt: new Date().toISOString(),
      proposal: undefined,
      notes: `Merged tasks: ${ids.join(', ')}. Review shared allowances.`,
    };
    this.store.transaction(() => {
      for (const task of tasks) this.store.saveTask({ ...task, excluded: true });
      this.store.saveTask(merged);
    });
  }
  splitTask(taskId: string, summaries: string[]) {
    this.assertIdle();
    const original = this.store.task(taskId);
    z.array(z.string().min(1).max(5000)).min(2).max(20).parse(summaries);
    this.store.transaction(() => {
      this.store.saveTask({ ...original, excluded: true });
      for (const summary of summaries) {
        const count = summaries.length;
        this.store.saveTask({
          ...original,
          id: id(),
          replaces: [original.id],
          summary,
          excluded: false,
          status: 'review',
          createdAt: new Date().toISOString(),
          proposal: undefined,
          estimate: {
            ...original.estimate,
            implementation: original.estimate.implementation / count,
            testing: original.estimate.testing / count,
            deployment: original.estimate.deployment / count,
            rounded: original.estimate.rounded / count,
            override:
              original.estimate.override === null ? null : original.estimate.override / count,
            source: 'manual-split',
          },
          notes: `Split from ${taskId}. Shared commit evidence; scope and allowances need review.`,
        });
      }
    });
  }
  async models(key: string) {
    return models(this.store.settings(), key);
  }
  async propose(ids: string[], key: string) {
    if (this.aiBusy) throw new Error('AI review is already running.');
    this.aiBusy = true;
    let success = 0;
    const errors: string[] = [];
    try {
      for (const taskId of [...new Set(ids)].slice(0, 100)) {
        try {
          const task = this.store.views([this.store.task(taskId)])[0];
          const proposal = await propose(this.store, task, key);
          const current = this.store.task(taskId);
          this.store.transaction(() => this.store.saveTask({ ...current, proposal }));
          success++;
        } catch (error) {
          errors.push(
            `${this.store.task(taskId).summary.slice(0, 60)}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } finally {
      this.aiBusy = false;
    }
    return { success, errors };
  }
  applyProposal(taskId: string) {
    const task = this.taskWithProposal(this.store.task(taskId));
    this.store.transaction(() => this.store.saveTask(task));
  }
  private taskWithProposal(task: Task): Task {
    const p = proposalSchema.passthrough().parse(task.proposal);
    const project = this.store.project(task.projectId);
    const rule = project.rules?.[p.category] ?? this.store.settings().rules[p.category];
    return {
      ...task,
      summary: p.summary,
      category: p.category,
      estimate: {
        ...estimate({ ...rule, implementation: p.implementation }, 'ai-reviewed'),
        rationale: p.rationale,
      },
      status: 'review',
      proposal: undefined,
    };
  }
  approveAiEstimates() {
    this.assertIdle();
    if (this.aiBusy) throw new Error('Wait for AI review to finish.');
    return this.store.transaction(() => {
      const tasks = this.store
        .tasks()
        .filter(
          (task) =>
            !task.excluded &&
            (task.proposal || (task.estimate.source === 'ai-reviewed' && task.status === 'review')),
        );
      for (const task of tasks) {
        const updated = task.proposal ? this.taskWithProposal(task) : task;
        this.store.saveTask({ ...updated, status: 'approved' });
      }
      return tasks.length;
    });
  }
  estimatePreview(ids: string[]) {
    return ids.map((taskId) => {
      const task = this.store.task(taskId),
        project = this.store.project(task.projectId);
      return {
        id: taskId,
        before: hours(task),
        after: estimate(
          project.rules?.[task.category] ?? this.store.settings().rules[task.category],
        ).rounded,
      };
    });
  }
  recalculate(ids: string[]) {
    this.store.transaction(() => {
      for (const taskId of ids) {
        const task = this.store.task(taskId),
          project = this.store.project(task.projectId);
        this.store.saveTask({
          ...task,
          estimate: estimate(
            project.rules?.[task.category] ?? this.store.settings().rules[task.category],
          ),
          status: 'review',
        });
      }
    });
  }
  reuseCorrection(taskId: string) {
    const task = this.store.task(taskId),
      project = this.store.project(task.projectId),
      rule = project.rules?.[task.category] ?? this.store.settings().rules[task.category];
    this.store.saveProject({
      ...project,
      rules: {
        ...project.rules,
        [task.category]: { ...rule, implementation: task.estimate.implementation },
      },
    });
  }
  revisionTasks(report: Report) {
    const all = this.store.tasks();
    const ids = new Set(report.tasks.map((t) => t.id));
    let changed = true;
    while (changed) {
      changed = false;
      for (const t of all)
        if (!ids.has(t.id) && t.replaces?.some((x) => ids.has(x))) {
          ids.add(t.id);
          changed = true;
        }
    }
    return all.filter((t) => ids.has(t.id));
  }
  reviseReport(reportId: string) {
    const r = this.store.all<Report>('reports').find((r) => r.id === reportId);
    if (!r) throw new Error('Report no longer exists.');
    this.store.report({
      ...r,
      id: id(),
      revision: r.revision + 1,
      previousRevision: r.id,
      createdAt: new Date().toISOString(),
      tasks: this.store.views(this.revisionTasks(r)),
    });
  }
  export(format: string, scope: ExportScope) {
    if (format === 'json') return JSON.stringify(this.store.backup(), null, 2);
    const selection = selectScope(this.store, scope);
    if (format === 'csv') return csv(selection.tasks, this.store.settings().timezone);
    if (format === 'html')
      return html(selection.tasks, this.store.settings().timezone, selection.label);
    throw new Error('Unknown export format.');
  }
  async importLegacy(tasksPath: string, statePath?: string) {
    this.assertIdle();
    return importLegacy(this.store, tasksPath, statePath);
  }
  importBackup(input: unknown) {
    this.assertIdle();
    this.kimai.invalidate();
    return importBackup(this.store, input);
  }
  async scheduled() {
    const now = new Date().toISOString(),
      due = latestOccurrence(now, this.store.settings());
    if (!due) return null;
    const enabledAt = this.store.getSetting('scheduleEnabledAt', now);
    if (due.instant < enabledAt) return null;
    if (
      this.controller ||
      this.store.db.prepare('SELECT key FROM occurrences WHERE key=?').get(due.key)
    )
      return null;
    return this.scan({}, due.key);
  }
}
