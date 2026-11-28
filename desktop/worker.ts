import { parentPort, workerData } from 'node:worker_threads';
import { Store } from '../core/store.js';
import { Service } from '../core/service.js';
const store = new Store(workerData.database);
if (!store.getSetting('scheduleEnabledAt', ''))
  store.setSetting('scheduleEnabledAt', new Date().toISOString());
const service = new Service(store, (progress) =>
  parentPort!.postMessage({ event: 'progress', progress }),
);
const allowed = new Set([
  'kimaiSaveConfig',
  'kimaiInvalidate',
  'kimaiConnect',
  'kimaiSaveMappings',
  'kimaiPreview',
  'kimaiExport',
  'kimaiReconcile',
  'kimaiDiscardDraft',
  'snapshot',
  'discover',
  'scan',
  'cancel',
  'saveSettings',
  'saveProject',
  'setProjectsIncluded',
  'projectAuthors',
  'allProjectAuthors',
  'editTask',
  'mergeTasks',
  'splitTask',
  'models',
  'propose',
  'applyProposal',
  'approveAiEstimates',
  'resetLedger',
  'estimatePreview',
  'recalculate',
  'reuseCorrection',
  'reviseReport',
  'export',
  'importLegacy',
  'importBackup',
  'scheduled',
]);
parentPort!.on('message', async ({ requestId, method, args }) => {
  try {
    if (!allowed.has(method)) throw new Error('Unsupported operation.');
    const result = await (service as any)[method](...args);
    parentPort!.postMessage({ requestId, result });
  } catch (error) {
    parentPort!.postMessage({
      requestId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
