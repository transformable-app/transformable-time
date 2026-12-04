import {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  safeStorage,
  Notification,
  powerMonitor,
  Menu,
  nativeTheme,
  Tray,
} from 'electron';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { readFile, writeFile, unlink, access } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { menuBarWorkflow, workflows } from './smoke.js';
import { background, backgroundEnabled } from './background.js';
import { readJson } from '../core/transfer.js';
import { kimaiCredentialScope, kimaiConfigSchema } from '../core/kimai.js';
import type { Snapshot, Scan } from '../core/types.js';
const base = dirname(fileURLToPath(import.meta.url));
const isMac = process.platform === 'darwin';
const menuBarIconId = 'b1653673-7d1c-447c-b75a-dfe98e505114';
const headless = process.argv.includes('--headless-scan');
// LaunchAgent checks must not appear in the Dock or activate the app.
// Set this before Electron is ready so even a skipped scan stays invisible.
if (headless && isMac) app.setActivationPolicy('prohibited');
const smoke = process.argv.find((a) => a.startsWith('--smoke-test='))?.slice(13);
if (smoke) app.setPath('userData', smoke);
app.setName('time');
// Existing installations keep their database, credentials, and settings after the rename.
const legacyDataPath = join(app.getPath('appData'), 'Transformable Time');
if (!smoke)
  app.setPath(
    'userData',
    existsSync(legacyDataPath) ? legacyDataPath : join(app.getPath('appData'), 'transformable.app'),
  );
if (!headless && !app.requestSingleInstanceLock()) app.quit();
let window: BrowserWindow | null = null,
  worker: Worker,
  seq = 0;
let menuBar: { icon: Tray; menu: Menu } | null = null;
let menuBarScanAvailable = false;
let quitting = false;

function showWindow() {
  if (!window || quitting) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function setMenuBarScanAvailable(available: boolean) {
  menuBarScanAvailable = available;
  const item = menuBar?.menu.getMenuItemById('scan-now');
  if (item) item.enabled = available;
}

function setMenuBarMode(enabled: boolean) {
  if (!isMac || quitting) return null;
  if (enabled) {
    if (!menuBar) {
      const icon = new Tray(join(app.getAppPath(), 'assets', 'clockTemplate.png'), menuBarIconId);
      const menu = Menu.buildFromTemplate([
        { label: 'Open Time', click: showWindow },
        {
          id: 'scan-now',
          label: 'Scan Now',
          enabled: menuBarScanAvailable,
          click: () => {
            if (menuBarScanAvailable) window?.webContents.send('time:menu-bar-scan');
          },
        },
        { type: 'separator' },
        { label: 'Quit Time', click: () => app.quit() },
      ]);
      icon.setToolTip('transformable.app');
      icon.setContextMenu(menu);
      menuBar = { icon, menu };
    }
    app.setActivationPolicy('accessory');
  } else {
    app.setActivationPolicy('regular');
    menuBar?.icon.destroy();
    menuBar = null;
  }
  return menuBar;
}

const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
function rpc(method: string, ...args: unknown[]): Promise<any> {
  return new Promise((resolve, reject) => {
    const requestId = ++seq;
    pending.set(requestId, { resolve, reject });
    worker.postMessage({ requestId, method, args });
  });
}
const stringId = z.string().min(1).max(200);
const ids = z.array(stringId).max(50000);
let keyPath = '';
async function credentialPath() {
  const snap = await rpc('snapshot');
  const scope = createHash('sha256').update(snap.settings.ai.baseUrl).digest('hex').slice(0, 20);
  return join(app.getPath('userData'), `provider-${scope}.encrypted`);
}
async function credential() {
  keyPath = await credentialPath();
  let encrypted;
  try {
    encrypted = await readFile(keyPath);
  } catch {
    return '';
  }
  if (!safeStorage.isEncryptionAvailable()) throw new Error('OS secure storage is unavailable.');
  return safeStorage.decryptString(encrypted);
}
async function kimaiCredentialPath() {
  const { kimai } = await rpc('snapshot');
  const scope = kimaiCredentialScope(kimai.config);
  return join(app.getPath('userData'), `kimai-${scope}.encrypted`);
}
async function kimaiCredential() {
  const path = await kimaiCredentialPath();
  let encrypted;
  try {
    encrypted = await readFile(path);
  } catch {
    return '';
  }
  if (!(await safeStorage.isAsyncEncryptionAvailable()))
    throw new Error('OS secure storage is unavailable.');
  return (await safeStorage.decryptStringAsync(encrypted)).result;
}
function notify(scan: Scan | null) {
  if (!scan) return;
  if (scan.count || scan.errors.length) {
    new Notification({
      title: scan.errors.length
        ? 'transformable.app needs attention'
        : 'Your effort report is ready',
      body: scan.errors.length
        ? `${scan.errors.length} project(s) could not be scanned.`
        : `${scan.count} new tasks to review.`,
    }).show();
  }
}
async function scheduled() {
  try {
    notify(await rpc('scheduled'));
  } catch (error) {
    if (!String(error).includes('already running'))
      new Notification({
        title: 'Scheduled scan needs attention',
        body: 'Open transformable.app to scan again and review diagnostics.',
      }).show();
  }
}
app.whenReady().then(async () => {
  worker = new Worker(new URL('./worker.js', import.meta.url), {
    workerData: { database: join(app.getPath('userData'), 'ledger.sqlite') },
  });
  worker.on('message', (message) => {
    if (message.event === 'progress') {
      window?.webContents.send('time:progress', message.progress);
      return;
    }
    const job = pending.get(message.requestId);
    if (job) {
      pending.delete(message.requestId);
      message.error ? job.reject(new Error(message.error)) : job.resolve(message.result);
    }
  });
  worker.on('error', (error) => {
    const workerError = error instanceof Error ? error : new Error(String(error));
    for (const job of pending.values()) job.reject(workerError);
    pending.clear();
  });
  worker.on('exit', (code) => {
    for (const job of pending.values())
      job.reject(new Error(`The data worker stopped (${code}). Restart the app to resume safely.`));
    pending.clear();
  });
  if (headless) {
    try {
      const result = process.argv.includes('--scheduled')
        ? await rpc('scheduled')
        : await rpc('scan', {});
      notify(result);
      console.log(JSON.stringify(result));
      await worker.terminate();
      app.exit(result?.errors?.length ? 1 : 0);
    } catch (error) {
      console.error(String(error));
      await worker.terminate();
      app.exit(1);
    }
    return;
  }
  const handlers: Record<string, (...args: any[]) => unknown> = {
    snapshot: async () => {
      const data = await rpc('snapshot');
      nativeTheme.themeSource = data.settings.theme;
      window?.setBackgroundColor(data.settings.theme === 'dark' ? '#151e1b' : '#f5f5ef');
      const cp = await credentialPath();
      const kp = await kimaiCredentialPath();
      return {
        ...data,
        kimai: {
          ...data.kimai,
          hasCredential: await access(kp).then(
            () => true,
            () => false,
          ),
        },
        hasCredential: await access(cp).then(
          () => true,
          () => false,
        ),
        backgroundEnabled: await backgroundEnabled(),
      };
    },
    kimaiSaveConfig: (value) => rpc('kimaiSaveConfig', kimaiConfigSchema.parse(value)),
    kimaiSetCredential: async (input) => {
      const value = z
        .string()
        .max(10000)
        .regex(/^[^\r\n]*$/)
        .parse(input);
      await rpc('kimaiInvalidate');
      const path = await kimaiCredentialPath();
      if (!value) {
        await unlink(path).catch(() => {});
        return;
      }
      if (
        !(await safeStorage.isAsyncEncryptionAvailable()) ||
        (process.platform === 'linux' &&
          ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()))
      )
        throw new Error(
          'OS-backed secure storage is unavailable. Kimai credentials cannot be saved.',
        );
      await writeFile(path, await safeStorage.encryptStringAsync(value), { mode: 0o600 });
    },
    kimaiConnect: async () => rpc('kimaiConnect', await kimaiCredential()),
    kimaiDiscardDraft: async (taskId) =>
      rpc('kimaiDiscardDraft', stringId.parse(taskId), await kimaiCredential()),
    kimaiSaveMappings: (value) => rpc('kimaiSaveMappings', value),
    kimaiPreview: async (scope, allocations) =>
      rpc('kimaiPreview', scope, allocations, await kimaiCredential()),
    kimaiExport: async (previewId) =>
      rpc('kimaiExport', stringId.parse(previewId), await kimaiCredential()),
    kimaiReconcile: async (taskId, confirmMissing = false) =>
      rpc(
        'kimaiReconcile',
        stringId.parse(taskId),
        z.boolean().parse(confirmMissing),
        await kimaiCredential(),
      ),
    discover: () => rpc('discover'),
    chooseFolders: async () => {
      const result = await dialog.showOpenDialog(window!, {
        title: 'Add project folders',
        properties: ['openDirectory', 'multiSelections'],
      });
      return result.canceled ? [] : result.filePaths;
    },
    scan: async (options: unknown = {}) => {
      const value = z
        .object({
          backfill: z.boolean().optional(),
          start: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
        })
        .strict()
        .parse(options);
      const result = await rpc('scan', value);
      notify(result);
      return result;
    },
    setMenuBarScanAvailable: (available) => setMenuBarScanAvailable(z.boolean().parse(available)),
    cancel: () => rpc('cancel'),
    saveSettings: (v) => rpc('saveSettings', v),
    saveProject: (v) => rpc('saveProject', v),
    setProjectsIncluded: (included) => rpc('setProjectsIncluded', z.boolean().parse(included)),
    projectAuthors: (id) => rpc('projectAuthors', stringId.parse(id)),
    allProjectAuthors: () => rpc('allProjectAuthors'),
    editTask: (id, patch) => rpc('editTask', stringId.parse(id), patch),
    mergeTasks: (value, summary) =>
      rpc('mergeTasks', ids.parse(value), z.string().min(1).max(5000).parse(summary)),
    splitTask: (id, values) =>
      rpc('splitTask', stringId.parse(id), z.array(z.string()).min(2).max(20).parse(values)),
    models: async () => rpc('models', await credential()),
    setCredential: async (value) => {
      z.string().max(10000).parse(value);
      const path = await credentialPath();
      if (!value) {
        await unlink(path).catch(() => {});
        return;
      }
      if (
        !safeStorage.isEncryptionAvailable() ||
        (process.platform === 'linux' &&
          ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()))
      )
        throw new Error('OS-backed secure storage is unavailable. Keys cannot be saved.');
      await writeFile(path, safeStorage.encryptString(value), { mode: 0o600 });
    },
    propose: async (value) =>
      rpc('propose', z.array(stringId).max(100).parse(value), await credential()),
    applyProposal: (id) => rpc('applyProposal', stringId.parse(id)),
    approveAiEstimates: () => rpc('approveAiEstimates'),
    resetLedger: async () => {
      const result = await dialog.showMessageBox(window!, {
        type: 'warning',
        title: 'Reset task ledger',
        message: 'Permanently reset all task ledger data?',
        detail:
          'This deletes all tasks (including hidden and excluded tasks), edits, AI proposals, evidence, reports, scan history, checkpoints, and local Kimai export history. Export a complete JSON backup first if you want to restore this data.\n\nProjects, settings, and saved credentials stay saved. Your Git repositories and entries already sent to Kimai stay unchanged. Re-exporting rebuilt tasks can duplicate existing Kimai entries. The next manual or scheduled scan rebuilds the ledger using your saved history range.',
        buttons: ['Cancel', 'Reset task ledger'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (result.response !== 1) return false;
      return rpc('resetLedger');
    },
    estimatePreview: (v) => rpc('estimatePreview', ids.parse(v)),
    recalculate: (v) => rpc('recalculate', ids.parse(v)),
    reuseCorrection: (id) => rpc('reuseCorrection', stringId.parse(id)),
    reviseReport: (id) => rpc('reviseReport', stringId.parse(id)),
    exportData: async (format, scope) => {
      z.enum(['csv', 'html', 'json']).parse(format);
      const value = z
        .object({ reportId: stringId.optional(), taskIds: ids.optional() })
        .strict()
        .parse(scope);
      const result = await dialog.showSaveDialog(window!, {
        title:
          format === 'json'
            ? 'Save complete data backup'
            : 'Export ' + (value.reportId ? 'selected report snapshot' : 'filtered ledger'),
        defaultPath: `transformable.app-${new Date().toISOString().slice(0, 10)}.${format}`,
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      });
      if (result.canceled || !result.filePath) return null;
      const content = await rpc('export', format, value);
      await writeFile(result.filePath, content, 'utf8');
      return result.filePath;
    },
    importData: async (kind) => {
      z.enum(['legacy', 'backup']).parse(kind);
      const result = await dialog.showOpenDialog(window!, {
        title:
          kind === 'legacy' ? 'Select backfill-tasks.json' : 'Select transformable.app JSON backup',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (result.canceled) return null;
      if (kind === 'backup') {
        const snap = await rpc('snapshot');
        await writeFile(
          join(app.getPath('userData'), `before-import-${Date.now()}.json`),
          await rpc('export', 'json', {}),
          { mode: 0o600 },
        );
        return rpc('importBackup', await readJson(result.filePaths[0]));
      }
      let state: string | undefined;
      const adjacent = join(dirname(result.filePaths[0]), 'git-report-state.json');
      if (
        await access(adjacent).then(
          () => true,
          () => false,
        )
      )
        state = adjacent;
      else {
        const selected = await dialog.showOpenDialog(window!, {
          title: 'Optional: select git-report-state.json (Cancel to import tasks only)',
          properties: ['openFile'],
          filters: [{ name: 'JSON', extensions: ['json'] }],
        });
        if (!selected.canceled) state = selected.filePaths[0];
      }
      return rpc('importLegacy', result.filePaths[0], state);
    },
    background: async (enabled) => {
      await background(z.boolean().parse(enabled));
      setMenuBarMode(await backgroundEnabled());
    },
  };
  for (const [name, handler] of Object.entries(handlers))
    ipcMain.handle('time:' + name, (event, ...args) => {
      if (
        event.sender !== window?.webContents ||
        event.senderFrame !== window.webContents.mainFrame
      )
        throw new Error('Untrusted IPC sender.');
      return handler(...args);
    });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'time',
        submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'quit' }],
      },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ]),
  );
  const initialSettings = (await rpc('snapshot')).settings;
  nativeTheme.themeSource = initialSettings.theme;
  if (isMac) setMenuBarMode(await backgroundEnabled());
  window = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1050,
    minHeight: 700,
    title: 'transformable.app',
    backgroundColor: initialSettings.theme === 'dark' ? '#151e1b' : '#f5f5ef',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: join(base, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (e) => e.preventDefault());
  window.webContents.on('will-attach-webview', (e) => e.preventDefault());
  window.webContents.on('did-start-loading', () => setMenuBarScanAvailable(false));
  window.webContents.on('console-message', (_e, ...args) => {
    if (smoke) console.log('RENDERER', ...args);
  });
  window.on('close', (event) => {
    if (menuBar && !quitting) {
      event.preventDefault();
      window?.hide();
    }
  });
  window.on('closed', () => (window = null));
  app.on('activate', showWindow);
  app.on('second-instance', showWindow);
  await window.loadFile(join(base, '../../dist/index.html'));
  if (smoke) {
    setTimeout(async () => {
      try {
        if (process.argv.includes('--smoke-workflows')) {
          await workflows(window!, smoke, rpc);
          if (isMac) await menuBarWorkflow(window!, setMenuBarMode, () => rpc('snapshot'));
        }
        const rendered = await window!.webContents.executeJavaScript(
          '({title:document.title, text:document.body.innerText, api:typeof window.time?.scan})',
        );
        await writeFile(join(smoke, 'smoke.json'), JSON.stringify(rendered));
        await writeFile(
          join(smoke, 'smoke.png'),
          (await window!.webContents.capturePage()).toPNG(),
        );
        console.log('SMOKE', JSON.stringify(rendered));
        app.exit(rendered.text.includes('Task ledger') && rendered.api === 'function' ? 0 : 1);
      } catch (e) {
        console.error(e);
        app.exit(1);
      }
    }, 2000);
    return;
  }
  const timer = setInterval(scheduled, 60000);
  timer.unref();
  powerMonitor.on('resume', scheduled);
  await scheduled();
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  quitting = true;
  menuBar?.icon.destroy();
  worker?.terminate();
});
