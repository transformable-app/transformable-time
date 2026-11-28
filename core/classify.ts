import { ignoredPath } from './git.js';
import { estimate } from './config.js';
import { localDate } from './dates.js';
import { id } from './store.js';
import type { Category, Commit, Task, Settings, Project } from './types.js';
function category(path: string): Category {
  if (
    /(^|\/)(package\.json|composer\.json|Cargo\.toml|go\.mod|requirements.*|.*\.csproj|pnpm-workspace\.yaml|patches)(\/|$)/i.test(
      path,
    )
  )
    return 'dependencies';
  if (/(^|\/)(tests?|__tests__|e2e)(\/|$)|\.(test|spec)\./i.test(path)) return 'testing';
  if (/\.mdx?$|(^|\/)docs\//i.test(path)) return 'documentation';
  if (/Dockerfile|docker-compose|\.github\/workflows|deploy|nginx|\.ya?ml$/i.test(path))
    return 'deployment';
  if (/(routes?|controllers?|collections?|migrations?|models?|api)\//i.test(path)) return 'backend';
  if (/(integrations?|providers?|auth|payments?)\//i.test(path)) return 'integration';
  if (/\.(tsx|jsx|vue|svelte|css|scss|html|swift)$/.test(path)) return 'small-ui';
  return 'maintenance';
}
function title(c: Category, subject: string, paths: string[]) {
  const names = paths
    .slice(0, 3)
    .map((p) => p.split('/').at(-1))
    .join(', ');
  if (c === 'setup') return 'Set up and adapt the project foundation';
  if (c === 'dependencies') return `Update project dependencies${names ? ` (${names})` : ''}`;
  if (c === 'documentation') return `Update project documentation${names ? ` (${names})` : ''}`;
  if (/^(initial commit|init|first commit)$/i.test(subject))
    return 'Set up and adapt the project foundation';
  if (/^(update|changes|fix|wip|commit|stuff|updates)$/i.test(subject.trim()))
    return `Maintain ${names || 'project configuration'}`;
  return subject.slice(0, 400) || `Maintain ${names}`;
}
export function classify(commit: Commit, project: Project, settings: Settings): Task[] {
  if (commit.parents.length > 1) return [];
  const files = commit.files.filter((f) => !ignoredPath(f.path));
  if (!files.length) return [];
  const isSetup =
    (commit.parents.length === 0 ||
      /\b(initial|starter|scaffold|bootstrap|import|initialize)\b/i.test(commit.subject)) &&
    files.length > 15;
  const groups = new Map<Category, string[]>();
  for (const f of files) {
    const c = isSetup ? 'setup' : category(f.path);
    groups.set(c, [...(groups.get(c) ?? []), f.path]);
  }
  const ranked = [...groups].sort((a, b) => b[1].length - a[1].length);
  const main = ranked.filter(([c]) => !['testing', 'documentation', 'deployment'].includes(c));
  const dominant = main[0] ?? ranked[0];
  // File counts identify scope only; they do not measure hours. Require a substantial second scope.
  const mainFileCount = main.reduce((n, [, paths]) => n + paths.length, 0);
  const secondary = main[1] && main[1][1].length / mainFileCount >= 1 / 3 ? main[1] : undefined;
  const selected = secondary ? [dominant, secondary] : [dominant];
  for (const [c, paths] of ranked)
    if (!selected.some(([selectedCategory]) => selectedCategory === c)) dominant[1].push(...paths);
  const resolvedCategory = ([c, paths]: [Category, string[]]): Category => {
    if (c === 'small-ui' && paths.filter((path) => category(path) === 'small-ui').length >= 6)
      return 'ui-feature';
    if (c === 'maintenance' && /\bfix(es|ed)?\b/i.test(commit.subject)) return 'bugfix';
    return c;
  };
  const primaryCategory = resolvedCategory(dominant);
  const sharedEstimate = estimate(
    project.rules?.[primaryCategory] ?? settings.rules[primaryCategory],
  );
  return selected.map((group) => {
    const c = resolvedCategory(group),
      paths = group[1];
    return {
      id: id(),
      projectId: project.id,
      summary: title(c, commit.subject, paths),
      category: c,
      dates: [commit.committerDate],
      commits: [commit.hash],
      paths,
      estimate:
        selected.length === 1
          ? sharedEstimate
          : {
              ...sharedEstimate,
              implementation: sharedEstimate.implementation / 2,
              testing: sharedEstimate.testing / 2,
              deployment: sharedEstimate.deployment / 2,
              rounded: sharedEstimate.rounded / 2,
              source: 'rules-category-split',
              rationale:
                'Half of one shared estimate for two substantial categories. Allowances and rounded hours are divided equally; review the allocation.',
            },
      status: 'review',
      excluded: false,
      createdAt: new Date().toISOString(),
      notes:
        selected.length > 1
          ? 'Two substantial categories share one estimate. Supporting changes stay with the primary category. Review scope and hours.'
          : undefined,
    };
  });
}
export function overlap(a: string[], b: string[]) {
  const x = new Set(a);
  return b.filter((p) => x.has(p)).length / Math.max(1, Math.min(a.length, b.length));
}
export function groupTasks(tasks: Task[], settings: Settings) {
  const result: Task[] = [];
  for (const task of tasks) {
    const match = result.find(
      (t) =>
        t.projectId === task.projectId &&
        t.category === task.category &&
        t.summary === task.summary &&
        overlap(t.paths, task.paths) >= 0.5 &&
        localDate(t.dates.at(-1)!, settings.timezone) ===
          localDate(task.dates[0], settings.timezone),
    );
    if (match) {
      match.commits = [...new Set([...match.commits, ...task.commits])];
      match.dates = [...new Set([...match.dates, ...task.dates])].sort();
      match.paths = [...new Set([...match.paths, ...task.paths])];
      match.notes =
        'Related same-day follow-up commits grouped by description and overlapping paths. Review grouping.';
    } else result.push(task);
  }
  return result;
}
