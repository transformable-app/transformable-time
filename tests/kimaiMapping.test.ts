import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultKimaiActivity,
  suggestKimaiActivities,
  suggestKimaiMappings,
} from '../core/kimaiMapping.js';
import type { KimaiCatalogItem, KimaiMapping } from '../core/types.js';

const activities: KimaiCatalogItem[] = [
  { id: 1, name: 'Dev' },
  { id: 2, name: 'DEV', parent: 20 },
  { id: 3, name: 'Design', parent: 20 },
  { id: 4, name: 'Dev', parent: 99 },
];

test('Kimai project suggestions match normalized names and names contained in either direction', () => {
  const mappings = suggestKimaiMappings(
    [
      { id: 'cems', name: 'CEMS-payload' },
      { id: 'hubinn', name: 'hubinn' },
      { id: 'trees', name: 'pa-big-trees' },
      { id: 'cafe', name: 'café_site' },
    ],
    [
      { id: 10, name: 'CEMS' },
      { id: 20, name: 'Hubinn Website' },
      { id: 30, name: 'PA Big Trees' },
      { id: 40, name: 'CAFE SITE' },
    ],
    activities,
    [],
  );
  assert.deepEqual(mappings, [
    { projectId: 'cems', project: 10, activity: 1 },
    { projectId: 'hubinn', project: 20, activity: 2 },
    { projectId: 'trees', project: 30, activity: 1 },
    { projectId: 'cafe', project: 40, activity: 1 },
  ]);
});

test('Kimai suggestions prefer exact names and leave ambiguous or unrelated names unmapped', () => {
  const projects = [
    { id: 10, name: 'App' },
    { id: 20, name: 'Client App' },
    { id: 30, name: 'Client Website' },
    { id: 40, name: 'Duplicate' },
    { id: 50, name: 'Duplicate' },
  ];
  assert.deepEqual(
    suggestKimaiMappings(
      [
        { id: 'exact', name: 'app' },
        { id: 'ambiguous', name: 'client' },
        { id: 'duplicate', name: 'duplicate' },
        { id: 'unrelated', name: 'happy' },
        { id: 'empty', name: '--' },
      ],
      projects,
      activities,
      [],
    ),
    [{ projectId: 'exact', project: 10, activity: 1 }],
  );
});

test('Kimai suggestions preserve saved and manual choices and only fill missing activities', () => {
  const existing: KimaiMapping[] = [
    { projectId: 'manual', project: 20, activity: 3, categories: { backend: 2 } },
    { projectId: 'missing-activity', project: 20, activity: 0 },
  ];
  const mappings = suggestKimaiMappings(
    [
      { id: 'manual', name: 'Other' },
      { id: 'missing-activity', name: 'Other' },
    ],
    [{ id: 99, name: 'Other' }],
    activities,
    existing,
  );
  assert.equal(mappings[0], existing[0]);
  assert.deepEqual(mappings[1], { projectId: 'missing-activity', project: 20, activity: 2 });
  assert.equal(existing[1].activity, 0);
  assert.equal(
    suggestKimaiMappings([{ id: 'manual', name: 'Other' }], [], activities, mappings),
    mappings,
  );
});

test('Kimai Dev defaults prefer project activities and reject foreign or ambiguous activities', () => {
  assert.equal(defaultKimaiActivity(20, activities), 2);
  assert.equal(defaultKimaiActivity(10, activities), 1);
  assert.equal(
    defaultKimaiActivity(
      10,
      activities.filter((a) => a.parent),
    ),
    0,
  );
  assert.equal(defaultKimaiActivity(20, [{ id: 3, name: 'Design', parent: 20 }]), 3);
  assert.equal(defaultKimaiActivity(20, [...activities, { id: 5, name: 'Dev', parent: 20 }]), 0);
  assert.equal(defaultKimaiActivity(10, [...activities, { id: 6, name: 'dev' }]), 0);
});

test('Kimai activity suggestions match categories, prefer project activities, and retain manual choices', () => {
  const catalog: KimaiCatalogItem[] = [
    { id: 1, name: 'Dev' },
    { id: 2, name: 'Testing' },
    { id: 3, name: 'TESTING', parent: 20 },
    { id: 4, name: 'Bug fixes', parent: 20 },
    { id: 5, name: 'Documentation work' },
    { id: 6, name: 'Deployment', parent: 99 },
    { id: 7, name: 'Small UI change', parent: 20 },
  ];
  const original: KimaiMapping = {
    projectId: 'repo',
    project: 20,
    activity: 1,
    categories: { testing: 2 },
  };
  const suggested = suggestKimaiActivities(original, catalog);
  assert.deepEqual(suggested, {
    ...original,
    categories: { testing: 2, bugfix: 4, documentation: 5, 'small-ui': 7 },
  });
  assert.deepEqual(original.categories, { testing: 2 });
  assert.equal(suggestKimaiActivities(suggested, catalog), suggested);
  assert.equal(
    suggestKimaiActivities({ ...original, categories: { testing: 1 } }, catalog).categories
      ?.testing,
    1,
  );
  assert.equal(
    suggestKimaiActivities({ projectId: 'repo', project: 20, activity: 0 }, catalog).categories
      ?.testing,
    3,
  );
});

test('Kimai defaults match repository or project names before Dev and support Development and sole activities', () => {
  const catalog = [...activities, { id: 5, name: 'Client Website', parent: 20 }];
  assert.equal(defaultKimaiActivity(20, catalog, ['client-website']), 5);
  assert.equal(defaultKimaiActivity(20, catalog, ['Other']), 2);
  assert.equal(defaultKimaiActivity(20, [{ id: 7, name: 'Development' }]), 7);
  assert.equal(
    defaultKimaiActivity(20, [
      { id: 7, name: 'Design', parent: 20 },
      { id: 8, name: 'Dev', parent: 99 },
    ]),
    7,
  );
  const mapping = suggestKimaiMappings(
    [{ id: 'repo', name: 'Different repo' }],
    [{ id: 20, name: 'Client Website' }],
    catalog,
    [{ projectId: 'repo', project: 20, activity: 0 }],
  );
  assert.equal(mapping[0].activity, 5);
});

test('Kimai category suggestions leave ambiguous activities on the default and exclude foreign projects', () => {
  const mapping = suggestKimaiActivities({ projectId: 'repo', project: 20, activity: 1 }, [
    { id: 1, name: 'Dev' },
    { id: 2, name: 'Testing', parent: 20 },
    { id: 3, name: 'Tests', parent: 20 },
    { id: 4, name: 'Testing' },
    { id: 5, name: 'Deployment', parent: 99 },
  ]);
  assert.equal(mapping.categories, undefined);
  assert.equal(mapping.activity, 1);
});
