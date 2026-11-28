import { contextBridge, ipcRenderer } from 'electron';
const names = [
  'kimaiSaveConfig',
  'kimaiSetCredential',
  'kimaiConnect',
  'kimaiSaveMappings',
  'kimaiPreview',
  'kimaiExport',
  'kimaiReconcile',
  'kimaiDiscardDraft',
  'snapshot',
  'discover',
  'chooseFolders',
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
  'setCredential',
  'propose',
  'applyProposal',
  'approveAiEstimates',
  'resetLedger',
  'estimatePreview',
  'recalculate',
  'reuseCorrection',
  'exportData',
  'importData',
  'reviseReport',
  'background',
] as const;
const api = Object.fromEntries(
  names.map((name) => [name, (...args: unknown[]) => ipcRenderer.invoke('time:' + name, ...args)]),
);
contextBridge.exposeInMainWorld('time', {
  ...api,
  onProgress: (callback: (p: unknown) => void) => {
    const listener = (_: unknown, p: unknown) => callback(p);
    ipcRenderer.on('time:progress', listener);
    return () => ipcRenderer.removeListener('time:progress', listener);
  },
});
