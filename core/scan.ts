import { Store, id } from './store.js';
import { git, reachable, readCommit, commitAuthor } from './git.js';
import { classify, groupTasks, overlap } from './classify.js';
import { windowStart, dayStart } from './dates.js';
import type { Progress, Scan, ScanOptions, Task, Report, Commit } from './types.js';
// The lease is acquired under SQLite's write lock, so stale-owner recovery is atomic.
export async function withScanLock<T>(store: Store, fn: () => Promise<T>): Promise<T> {
  const token = id();
  store.transaction(() => {
    const current = store.getSetting<{ pid: number; token: string } | null>('scanLease', null);
    if (current) {
      let alive = true;
      try {
        process.kill(current.pid, 0);
      } catch (error: any) {
        if (error.code === 'ESRCH') alive = false;
      }
      if (alive) throw new Error('A scan is already running.');
    }
    store.setSetting('scanLease', { pid: process.pid, token, createdAt: new Date().toISOString() });
  });
  try {
    return await fn();
  } finally {
    store.transaction(() => {
      if (store.getSetting<any>('scanLease', null)?.token === token)
        store.setSetting('scanLease', null);
    });
  }
}
export async function scan(
  store: Store,
  options: ScanOptions = {},
  progress: (p: Progress) => void = () => {},
  signal?: AbortSignal,
  occurrence?: string,
): Promise<Scan> {
  return withScanLock(store, async () => {
    const settings = store.settings();
    const now = new Date().toISOString();
    if (occurrence && store.db.prepare('SELECT key FROM occurrences WHERE key=?').get(occurrence))
      return {
        id: 'already-complete',
        startedAt: now,
        finishedAt: now,
        status: 'complete',
        errors: [],
        count: 0,
      };
    const start = options.start
      ? dayStart(options.start, settings.timezone)
      : windowStart(now, settings.timezone, settings.historyMonths);
    if (Date.parse(start) > Date.parse(now)) throw new Error('Backfill must start before today.');
    for (const old of store.all<Scan>('scans').filter((s) => s.status === 'pending'))
      store.scan({ ...old, status: 'interrupted', finishedAt: now });
    const run: Scan = { id: id(), startedAt: now, status: 'pending', errors: [], count: 0 };
    store.scan(run);
    const projects = store.projects().filter((p) => p.included);
    try {
      for (let i = 0; i < projects.length; i++) {
        signal?.throwIfAborted();
        const project = projects[i];
        progress({
          running: true,
          phase: 'Reading Git history',
          project: project.name,
          current: i,
          total: projects.length,
        });
        const historyKey = `history:${project.id}`;
        const existingStart = store.getSetting(historyKey, '');
        const earliest = existingStart || store.getSetting('newProjectCutoff', start);
        if (!existingStart) store.setSetting(historyKey, earliest);
        try {
          const hashes = await reachable(project, signal);
          const reachableSet = new Set(hashes),
            known = store.known(project.id);
          const authors = [
            ...new Set(
              (project.authors ?? settings.defaultAuthors).map((v) => v.trim().toLowerCase()),
            ),
          ].sort();
          const selectedAuthors = new Set(authors);
          const authorSkipped = new Set(
            store.getSetting<string[]>(`authorSkipped:${project.id}`, []),
          );
          const filterChanged =
            JSON.stringify(authors) !==
            JSON.stringify(store.getSetting<string[]>(`authorFilter:${project.id}`, []));
          const lower = options.backfill ? start : earliest;
          const established = !!project.lastScan || known.size > 0;
          const candidates = options.backfill
            ? hashes
            : hashes.filter((h) => !known.has(h) || (filterChanged && authorSkipped.has(h)));
          const commits: Commit[] = [];
          const tasks: Task[] = [];
          for (let n = 0; n < candidates.length; n++) {
            signal?.throwIfAborted();
            if (n % 10 === 0)
              progress({
                running: true,
                phase: `Reading changes ${n + 1} / ${candidates.length}`,
                project: project.name,
                current: i,
                total: projects.length,
              });
            const hash = candidates[n];
            const recoverAuthor = authorSkipped.has(hash) && (filterChanged || !!options.backfill);
            if (
              known.has(hash) &&
              !recoverAuthor &&
              (!options.backfill || Date.parse(start) >= Date.parse(earliest))
            )
              continue;
            if (known.has(hash) && store.commit(project.id, hash)) continue;
            const c = await readCommit(project.path, hash, signal);
            if (
              (!established || options.backfill) &&
              (Date.parse(c.committerDate) < Date.parse(lower) ||
                Date.parse(c.committerDate) > Date.parse(now))
            )
              continue;
            if (
              known.has(hash) &&
              !recoverAuthor &&
              Date.parse(c.committerDate) >= Date.parse(earliest)
            )
              continue;
            if (
              selectedAuthors.size &&
              !selectedAuthors.has(c.authorEmail?.trim().toLowerCase() ?? '')
            ) {
              authorSkipped.add(hash);
              continue;
            }
            authorSkipped.delete(hash);
            const possibleEquivalents = [
              ...store.equivalents(project.id, c.fingerprint),
              ...commits.filter((v) => v.fingerprint === c.fingerprint),
            ].filter((old) => old.hash !== hash);
            const equivalents: Commit[] = [];
            for (const old of possibleEquivalents) {
              // Older backups predate author metadata. Read Git before comparing their patch identity.
              const email =
                old.authorEmail ??
                (selectedAuthors.size
                  ? (await commitAuthor(project.path, old.hash, signal)).authorEmail
                  : '');
              if (!selectedAuthors.size || selectedAuthors.has(email.trim().toLowerCase()))
                equivalents.push(old);
            }
            let hasAncestor = false;
            for (const old of equivalents) {
              if (!reachableSet.has(old.hash)) continue;
              try {
                await git(project.path, ['merge-base', '--is-ancestor', old.hash, hash], signal);
                hasAncestor = true;
                break;
              } catch {
                signal?.throwIfAborted();
              }
            }
            // A prior application on this ancestry can have been reverted. Preserve reapplications,
            // even if another equivalent exists on an abandoned pre-rebase history.
            const equivalent = equivalents.length > 0 && !hasAncestor;
            commits.push(c);
            if (!equivalent) tasks.push(...classify(c, project, settings));
          }
          const grouped = groupTasks(tasks, settings);
          const previous = store.tasks().filter((t) => t.projectId === project.id && !t.excluded);
          for (const task of grouped) {
            const prior = previous
              .filter((t) => t.category === task.category && overlap(t.paths, task.paths) >= 0.75)
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
            if (prior) {
              task.followUpOf = prior.id;
              task.summary = `Follow-up: ${task.summary}`;
              task.notes =
                'Incremental scope only. Previous task estimate is not included. Review this allowance.';
            }
          }
          signal?.throwIfAborted();
          // Repository tasks and the complete reachable checkpoint advance together.
          store.transaction(() => {
            for (const c of commits) store.saveCommit(project.id, c);
            for (const t of grouped) store.saveTask(t);
            store.mark(project.id, hashes);
            store.setSetting(`authorSkipped:${project.id}`, [...authorSkipped]);
            store.setSetting(`authorFilter:${project.id}`, authors);
            store.setSetting(
              `history:${project.id}`,
              Date.parse(start) < Date.parse(earliest) && options.backfill ? start : earliest,
            );
            store.saveProject({ ...project, lastScan: now, error: undefined });
          });
        } catch (error) {
          if (signal?.aborted) throw error;
          const message = error instanceof Error ? error.message : String(error);
          run.errors.push({ project: project.name, message });
          store.saveProject({ ...project, error: message });
        }
      }
      run.status = run.errors.length ? 'partial' : 'complete';
    } catch (error) {
      run.status = signal?.aborted ? 'cancelled' : 'partial';
      if (!signal?.aborted) run.errors.push({ project: 'Scan', message: String(error) });
    }
    // Recover committed repository work from a cancelled/interrupted prior scan that had no report.
    const reported = new Set(store.all<Report>('reports').flatMap((r) => r.tasks.map((t) => t.id)));
    let changed = true;
    while (changed) {
      changed = false;
      for (const t of store.tasks())
        if (!reported.has(t.id) && t.replaces?.some((x) => reported.has(x))) {
          reported.add(t.id);
          changed = true;
        }
    }
    const unreported = store.tasks().filter((t) => !reported.has(t.id));
    run.count = unreported.filter((t) => !t.excluded).length;
    run.finishedAt = new Date().toISOString();
    store.transaction(() => {
      if (unreported.length) {
        const report: Report = {
          id: id(),
          title:
            options.backfill || !store.all('reports').length
              ? 'Historical backfill'
              : 'New project work',
          kind: options.backfill || !store.all('reports').length ? 'backfill' : 'incremental',
          from: unreported.flatMap((t) => t.dates).sort()[0] ?? start,
          to: now,
          createdAt: run.finishedAt!,
          revision: 1,
          tasks: store.views(unreported),
        };
        store.report(report);
        run.reportId = report.id;
      }
      store.scan(run);
      if (occurrence && run.status !== 'cancelled') store.claimOccurrence(occurrence, now);
      if (run.status === 'complete' && store.all('reports').length)
        store.setSetting('newProjectCutoff', now);
    });
    progress({
      running: false,
      phase: run.count
        ? `${run.count} new tasks ready for review`
        : run.errors.length
          ? 'Scan finished with errors'
          : run.status === 'cancelled'
            ? 'Scan cancelled'
            : 'No new tasks',
      current: projects.length,
      total: projects.length,
    });
    return run;
  });
}
