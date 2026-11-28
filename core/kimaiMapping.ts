import {
  categories,
  type Category,
  type KimaiCatalogItem,
  type KimaiMapping,
  type Project,
} from './types.js';

const normalize = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

function nameMatches(names: string[], items: KimaiCatalogItem[]) {
  const normalized = names.map(normalize).filter(Boolean);
  const exact = items.filter((item) =>
    normalized.some((name) => normalize(item.name).replace(/ /g, '') === name.replace(/ /g, '')),
  );
  return exact.length
    ? exact
    : items.filter((item) => {
        const remote = normalize(item.name);
        return (
          !!remote &&
          normalized.some(
            (name) => ` ${remote} `.includes(` ${name} `) || ` ${name} `.includes(` ${remote} `),
          )
        );
      });
}

function activityMatch(project: number, activities: KimaiCatalogItem[], names: string[]) {
  const matches = nameMatches(
    names,
    activities.filter((a) => !a.parent || a.parent === project),
  );
  const scoped = matches.filter((a) => a.parent === project);
  const candidates = scoped.length ? scoped : matches;
  return candidates.length === 1 ? candidates[0].id : 0;
}

export function defaultKimaiActivity(
  project: number,
  activities: KimaiCatalogItem[],
  names: string[] = [],
): number {
  const named = activityMatch(project, activities, names);
  if (named) return named;
  // Prefer the explicit Dev name before its common long form.
  for (const name of ['Dev', 'Development']) {
    const eligible = activities.filter((a) => !a.parent || a.parent === project);
    const matches = eligible.filter((a) => normalize(a.name) === normalize(name));
    if (!matches.length) continue;
    const scoped = matches.filter((a) => a.parent === project);
    const candidates = scoped.length ? scoped : matches;
    return candidates.length === 1 ? candidates[0].id : 0;
  }
  const eligible = activities.filter((a) => !a.parent || a.parent === project);
  return eligible.length === 1 ? eligible[0].id : 0;
}

const activityNames: Record<Category, string[]> = {
  dependencies: ['dependencies', 'dependency updates'],
  'small-ui': ['small ui', 'small ui change'],
  'ui-feature': ['ui feature', 'ui features'],
  backend: ['backend', 'back end'],
  integration: ['integration', 'integrations'],
  bugfix: ['bugfix', 'bug fix', 'bug fixes', 'bugfixes'],
  documentation: ['documentation', 'docs'],
  setup: ['setup', 'set up'],
  testing: ['testing', 'tests', 'test', 'qa'],
  deployment: ['deployment', 'deploy', 'deployments'],
  maintenance: ['maintenance'],
};

export function suggestKimaiActivities(
  mapping: KimaiMapping,
  activities: KimaiCatalogItem[],
  names: string[] = [],
): KimaiMapping {
  const activity = mapping.activity || defaultKimaiActivity(mapping.project, activities, names);
  let categoryMappings = mapping.categories;
  for (const category of categories) {
    if (categoryMappings?.[category]) continue;
    const match = activityMatch(mapping.project, activities, activityNames[category]);
    if (match) categoryMappings = { ...categoryMappings, [category]: match };
  }
  return activity === mapping.activity && categoryMappings === mapping.categories
    ? mapping
    : { ...mapping, activity, ...(categoryMappings ? { categories: categoryMappings } : {}) };
}

export function suggestKimaiMappings(
  repositories: Pick<Project, 'id' | 'name'>[],
  projects: KimaiCatalogItem[],
  activities: KimaiCatalogItem[],
  mappings: KimaiMapping[],
): KimaiMapping[] {
  const next = [...mappings];
  for (const repository of repositories) {
    const index = next.findIndex((m) => m.projectId === repository.id);
    const existing = next[index];
    let project = existing?.project;
    if (!project) {
      const candidates = nameMatches([repository.name], projects);
      if (candidates.length !== 1) continue;
      project = candidates[0].id;
    }
    const mapping = suggestKimaiActivities(
      existing?.project === project
        ? existing
        : { ...existing, projectId: repository.id, project, activity: existing?.activity || 0 },
      activities,
      [repository.name, projects.find((p) => p.id === project)?.name ?? ''],
    );
    if (mapping === existing) continue;
    if (index < 0) next.push(mapping);
    else next[index] = mapping;
  }
  return next.some((mapping, index) => mapping !== mappings[index]) ? next : mappings;
}
