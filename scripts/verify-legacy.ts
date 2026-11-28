import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../core/store.js';
import { Service } from '../core/service.js';
import { importLegacy } from '../core/transfer.js';
const [tasks, state] = process.argv.slice(2);
if (!tasks || !state)
  throw new Error('Pass paths to backfill-tasks.json and git-report-state.json.');
const directory = await mkdtemp(join(tmpdir(), 'transformable-time-legacy-'));
const store = new Store(join(directory, 'ledger.sqlite'));
try {
  console.log(await importLegacy(store, tasks, state));
  const service = new Service(store);
  const before = store.tasks().length;
  const run = await service.scan();
  const imported = store.tasks().filter((t) => t.estimate.source === 'legacy-import');
  if (imported.length !== before) throw new Error('Imported rows changed.');
  await writeFile(
    join(directory, 'result.json'),
    JSON.stringify({ imported: before, run }, null, 2),
  );
  console.log(
    JSON.stringify(
      {
        directory,
        imported: before,
        newTasks: run.count,
        errors: run.errors,
        reports: store.all('reports').length,
      },
      null,
      2,
    ),
  );
} finally {
  store.close();
}
