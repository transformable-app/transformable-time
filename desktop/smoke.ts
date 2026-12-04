import { app, screen, type BrowserWindow, type Menu, type Tray } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Snapshot } from '../core/types.js';

export async function menuBarWorkflow(
  window: BrowserWindow,
  setMode: (enabled: boolean) => { icon: Tray; menu: Menu } | null,
  getSnapshot: () => Promise<Snapshot>,
) {
  async function waitForDock(visible: boolean) {
    for (let attempt = 0; attempt < 30; attempt++) {
      if (app.dock?.isVisible() === visible) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(visible ? 'The Dock icon did not return' : 'The Dock icon stayed visible');
  }

  // Exercise the native window without changing the user's LaunchAgent.
  setMode(false);
  await waitForDock(true);
  const menuBar = setMode(true);
  await waitForDock(false);
  const iconId = menuBar?.icon.getGUID();
  if (!menuBar || !iconId)
    throw new Error('Time did not create a menu bar icon with a persistent ID');
  const { icon, menu } = menuBar;
  const displays = screen.getAllDisplays().map((display) => display.bounds);
  let bounds = icon.getBounds();
  for (let attempt = 0; attempt < 20; attempt++) {
    if (bounds.width > 0 && displays.some((display) => display.y === bounds.y)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
    bounds = icon.getBounds();
  }
  if (!bounds.width || !bounds.height) throw new Error('macOS did not assign a frame to the clock');
  console.log('MENU BAR ICON BOUNDS', JSON.stringify({ bounds, displays }));
  window.close();
  if (window.isDestroyed() || window.isVisible())
    throw new Error('Closing the window did not leave Time in the menu bar');
  const scan = menu.getMenuItemById('scan-now');
  if (scan?.label !== 'Scan Now' || !scan.enabled) throw new Error('Scan Now is unavailable');
  const previousScans = (await getSnapshot()).scans.length;
  scan.click({}, null, null);
  for (let attempt = 0; attempt < 50; attempt++) {
    const { scans } = await getSnapshot();
    if (scans.length === previousScans + 1 && scans[0]?.status === 'complete') break;
    if (attempt === 49) throw new Error('Scan Now did not complete a manual scan');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (window.isVisible()) throw new Error('Scan Now reopened the window');
  app.emit('activate', {}, false);
  if (!window.isVisible()) throw new Error('Time did not reopen its window');
  setMode(false);
  await waitForDock(true);
  if (setMode(true)?.icon.getGUID() !== iconId) throw new Error('The menu bar icon ID changed');
  setMode(false);
  await waitForDock(true);
  console.log('MENU BAR WORKFLOW PASSED');
}

export async function workflows(
  window: BrowserWindow,
  directory: string,
  rpc: (method: string, ...args: any[]) => Promise<any>,
) {
  const checks: string[] = [];
  const ensure = (state: unknown, label: string) => {
    if (!state) throw new Error(label);
    checks.push(label);
  };
  const ui = async (source: string) => {
    try {
      return await window.webContents.executeJavaScript(source);
    } catch (e) {
      throw new Error(`Desktop script failed: ${source.slice(0, 160)}: ${e}`);
    }
  };
  const pause = () => new Promise((resolve) => setTimeout(resolve, 150));
  const waitFor = async (source: string) => {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (await ui(source)) return true;
      await pause();
    }
    return false;
  };
  const button = async (text: string) => {
    await waitFor(
      `[...document.querySelectorAll('button')].some(b=>b.textContent.trim()===${JSON.stringify(text)})`,
    );
    const found = await ui(
      `(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});b?.click();return !!b;})()`,
    );
    ensure(found, `Button available: ${text}`);
    await pause();
  };
  const fixture = JSON.parse(await readFile(join(directory, 'fixture.json'), 'utf8'));
  const snap = await rpc('snapshot');
  await rpc('saveSettings', {
    ...snap.settings,
    roots: [fixture.root],
    schedule: { ...snap.settings.schedule, enabled: false },
  });
  await ui('location.reload()');
  await new Promise((resolve) => setTimeout(resolve, 700));
  ensure(await ui('typeof window.time.snapshot === "function"'), 'Sandboxed preload is connected');
  ensure(
    await ui(
      `document.title === 'transformable.app' && document.querySelector('.brand').textContent.includes('transformable.app') && !document.body.innerText.includes('Transformable')`,
    ),
    'Window title and interface use transformable.app branding',
  );
  // Exercise the actual renderer action through its allowlisted IPC bridge.
  await button('Scan now');
  let data;
  for (let n = 0; n < 100; n++) {
    await pause();
    data = await rpc('snapshot');
    if (!data.progress.running && data.reports.length) break;
  }
  ensure(data.tasks.length >= 2, 'Git scan creates separate evidence-supported tasks');
  ensure(data.reports.length === 1, 'Historical scan creates one snapshot');
  await pause();
  const task = data.tasks[0];
  await ui("document.querySelector('.task-summary').click()");
  await pause();
  ensure(await ui('!!document.querySelector("[role=dialog]")'), 'Task evidence editor opens');
  await ui(
    `(()=>{const element=document.querySelector('[role=dialog] textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(element,'Reviewed desktop workflow');element.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await pause();
  await button('Save changes');
  data = await rpc('snapshot');
  ensure(
    data.tasks.some((t: any) => t.summary === 'Reviewed desktop workflow'),
    'Renderer edits persist in SQLite',
  );
  await ui(`document.querySelector('[aria-label="Close task editor"]').click()`);
  await pause();
  await button('Scan now');
  await pause();
  for (let n = 0; n < 60; n++) {
    data = await rpc('snapshot');
    if (!data.progress.running) break;
    await pause();
  }
  ensure(data.reports.length === 1, 'Unchanged incremental scan preserves the existing report');
  const scope = { taskIds: data.tasks.map((t: any) => t.id) };
  const csv = await rpc('export', 'csv', scope),
    html = await rpc('export', 'html', scope),
    backup = await rpc('export', 'json', {});
  ensure(csv.includes('Reviewed desktop workflow'), 'CSV exports current edited ledger');
  ensure(html.includes('<table>'), 'HTML is self-contained');
  ensure(
    html.includes('<h1>transformable.app</h1>'),
    'Exported reports use transformable.app branding',
  );
  ensure(JSON.parse(backup).processed.length > 0, 'Backup contains commit checkpoints');
  await writeFile(join(directory, 'export.csv'), csv);
  await writeFile(join(directory, 'export.html'), html);
  await writeFile(join(directory, 'backup.json'), backup);
  for (const name of ['Reports', 'Projects', 'Settings']) {
    await ui(
      `(()=>{const b=[...document.querySelectorAll('nav button')].find(b=>b.textContent.startsWith(${JSON.stringify(name)}));b.click();})()`,
    );
    await pause();
    ensure(await ui('!!document.querySelector("h1")'), `${name} view renders`);
    if (name === 'Projects') {
      await button('Unselect all');
      ensure(
        await waitFor(
          `document.querySelectorAll('.project-card:not(.project-disabled)').length===0`,
        ),
        'Unselect all updates every project card',
      );
      const excluded = await rpc('snapshot');
      ensure(
        excluded.projects.every((p: any) => !p.included) &&
          excluded.tasks.length === data.tasks.length,
        'Unselect all persists project exclusions and preserves ledger entries',
      );
      await button('Select all');
      ensure(
        await waitFor(`document.querySelectorAll('.project-disabled').length===0`),
        'Select all updates every project card',
      );
      ensure(
        (await rpc('snapshot')).projects.every((p: any) => p.included),
        'Select all persists project inclusions through the sandboxed UI bridge',
      );
      await ui(`document.querySelector('.project-card details').open=true`);
      await button('Load Git authors');
      for (let n = 0; n < 40; n++) {
        if (await ui(`document.querySelectorAll('.project-author-list input').length===2`)) break;
        await pause();
      }
      ensure(
        await ui(`document.querySelectorAll('.project-author-list input').length===2`),
        'Project author picker lists multiple Git identities',
      );
      await ui(
        `(()=>{const e=document.querySelector('[aria-label="Project author filter mode"]');e.value='selected';e.dispatchEvent(new Event('change',{bubbles:true}));})()`,
      );
      await pause();
      await ui(
        `(()=>{const label=[...document.querySelectorAll('.project-author-list label')].find(e=>e.textContent.includes('test@example.invalid'));label.querySelector('input').click();})()`,
      );
      await pause();
      await button('Save author filter');
      ensure(
        (await rpc('snapshot')).projects[0].authors?.[0] === 'test@example.invalid',
        'Selected Git author persists through the sandboxed UI bridge',
      );
    }
    await writeFile(
      join(directory, `${name.toLowerCase()}.png`),
      (await window.webContents.capturePage()).toPNG(),
    );
  }
  await button('Load authors from all projects');
  for (let n = 0; n < 40; n++) {
    if (
      await ui(
        `document.querySelector('.global-author-settings').textContent.includes('2 author identities')`,
      )
    )
      break;
    await pause();
  }
  ensure(
    await ui(
      `document.querySelector('.global-author-settings').textContent.includes('2 author identities')`,
    ),
    'App-wide author picker loads the combined author catalog',
  );
  await ui(`document.querySelector('.global-author-settings > .check-label input').click()`);
  await pause();
  await ui(
    `(()=>{const label=[...document.querySelectorAll('.global-author-settings .project-author-list label')].find(e=>e.textContent.includes('test@example.invalid'));label.querySelector('input').click();})()`,
  );
  await pause();
  await button('Save default authors');
  ensure(
    (await rpc('snapshot')).settings.defaultAuthors[0] === 'test@example.invalid',
    'App-wide author defaults persist through the settings UI',
  );
  await ui(
    "[...document.querySelectorAll('nav button')].find(b=>b.textContent.startsWith('Projects')).click()",
  );
  await pause();
  await ui(`document.querySelector('.project-card details').open=true`);
  await ui(
    `(()=>{const e=document.querySelector('[aria-label="Project author filter mode"]');e.value='inherit';e.dispatchEvent(new Event('change',{bubbles:true}));})()`,
  );
  await pause();
  await button('Save author filter');
  ensure(
    (await rpc('snapshot')).projects[0].authors === null,
    'Project overrides can return to app-wide author inheritance',
  );
  ensure(
    await ui(
      `document.querySelector('.project-authors').textContent.includes('Uses app default: test@example.invalid')`,
    ),
    'Project shows its inherited author selection',
  );
  await ui(
    "[...document.querySelectorAll('nav button')].find(b=>b.textContent.startsWith('Settings')).click()",
  );
  await pause();
  await ui(`document.querySelector('.global-author-settings').scrollIntoView({block:'center'})`);
  await writeFile(
    join(directory, 'default-authors.png'),
    (await window.webContents.capturePage()).toPNG(),
  );
  ensure(
    await ui('getComputedStyle(document.documentElement).backgroundColor === "rgb(245, 245, 239)"'),
    'Existing light canvas is preserved',
  );
  await ui('document.querySelector(\'[role="switch"]\').click()');
  for (let n = 0; n < 40; n++) {
    if (await ui('document.documentElement.dataset.theme === "dark"')) break;
    await pause();
  }
  ensure((await rpc('snapshot')).settings.theme === 'dark', 'Dark mode saves automatically');
  ensure(
    await ui('getComputedStyle(document.documentElement).backgroundColor === "rgb(21, 30, 27)"'),
    'Dark mode changes the canvas palette',
  );
  ensure(
    window.getBackgroundColor().toLowerCase() === '#151e1b',
    `Native window follows dark mode (${window.getBackgroundColor()})`,
  );
  await writeFile(
    join(directory, 'settings-dark.png'),
    (await window.webContents.capturePage()).toPNG(),
  );
  await ui('location.reload()');
  await new Promise((resolve) => setTimeout(resolve, 700));
  ensure(
    await ui('document.documentElement.dataset.theme === "dark"'),
    'Dark mode survives reload',
  );
  await ui(
    "[...document.querySelectorAll('nav button')].find(b=>b.textContent.startsWith('Settings')).click()",
  );
  await pause();
  await button('Save AI settings');
  ensure(
    (await rpc('snapshot')).settings.theme === 'dark',
    'Saving other settings preserves appearance',
  );
  ensure(
    (await rpc('snapshot')).settings.defaultAuthors[0] === 'test@example.invalid',
    'Saving other settings preserves app-wide author defaults',
  );
  await ui("document.querySelector('nav button').click()");
  await pause();
  await writeFile(
    join(directory, 'ledger-dark.png'),
    (await window.webContents.capturePage()).toPNG(),
  );
  await ui("document.querySelector('.task-summary').click()");
  await pause();
  await writeFile(
    join(directory, 'drawer-dark.png'),
    (await window.webContents.capturePage()).toPNG(),
  );
  await ui(`document.querySelector('[aria-label="Close task editor"]').click()`);
  await ui(
    "[...document.querySelectorAll('nav button')].find(b=>b.textContent.startsWith('Settings')).click()",
  );
  await pause();
  await ui('document.querySelector(\'[role="switch"]\').focus()');
  await window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
  await window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
  for (let n = 0; n < 40; n++) {
    if (await ui('document.documentElement.dataset.theme === "light"')) break;
    await pause();
  }
  ensure((await rpc('snapshot')).settings.theme === 'light', 'Keyboard toggle restores light mode');
  ensure(
    await ui('getComputedStyle(document.documentElement).backgroundColor === "rgb(245, 245, 239)"'),
    'Turning dark mode off restores the original light canvas',
  );
  await ui(
    `(()=>{const e=document.querySelector('[aria-labelledby="history-range-heading"] input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'6');e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await pause();
  await button('Save history range');
  ensure(
    (await rpc('snapshot')).settings.historyMonths === 6,
    'Custom default history range saves through the settings UI',
  );
  await ui("document.querySelector('nav button').click()");
  await pause();
  await button('Backfill history');
  ensure(
    await ui(`document.querySelector('.modal').textContent.includes('previous 6 calendar months')`),
    'Backfill dialog shows the saved default history range',
  );
  await ui(`document.querySelector('.modal-close').click()`);
  // Exercise the real sandboxed bridge, OS credential encryption, worker, and a local mock API.
  const kimaiConfig = {
    baseUrl: fixture.kimaiBaseUrl,
    version: 'v1',
    auth: 'legacy',
    username: 'desktop-test',
  };
  await ui(`window.time.kimaiSaveConfig(${JSON.stringify(kimaiConfig)})`);
  await ui(`window.time.kimaiSetCredential('desktop-smoke-token')`);
  await ui('window.time.kimaiConnect()');
  ensure(
    (await rpc('snapshot')).kimai.account.id === 7,
    'Kimai v1 legacy authentication connects through IPC',
  );
  await ui(
    `window.time.kimaiSaveConfig(${JSON.stringify({ ...kimaiConfig, version: 'v2', auth: 'bearer' })})`,
  );
  await ui(`window.time.kimaiSetCredential('desktop-smoke-token')`);
  await ui('window.time.kimaiConnect()');
  ensure(
    (await rpc('snapshot')).kimai.account.id === 7,
    'Kimai v2 Bearer authentication connects through IPC',
  );
  await ui(
    `window.time.kimaiSaveMappings([{projectId:${JSON.stringify(task.projectId)},project:2,activity:3}])`,
  );
  await ui(`window.time.editTask(${JSON.stringify(task.id)},{status:'approved'})`);
  await new Promise<void>((resolve) => {
    window.webContents.once('did-finish-load', () => resolve());
    window.webContents.reload();
  });
  await waitFor(`!!document.querySelector('nav button')`);
  await ui(
    `Array.from(document.querySelectorAll('nav button')).find(b=>b.textContent.startsWith('Settings')).click()`,
  );
  await waitFor(`!!document.querySelector('.kimai-panel')`);
  ensure(
    await ui(
      `(()=>{const e=document.querySelector('.kimai-project-input input');if(!e)throw new Error(document.querySelector('.kimai-panel')?.innerText || document.body.innerText);return e.value==='Smoke client / Smoke project';})()`,
    ),
    'Kimai project picker displays the saved customer and project',
  );
  const searchKimai = async (query: string) => {
    await ui(
      `(()=>{const e=document.querySelector('.kimai-project-input input');e.focus();e.click();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(query)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    );
    await pause();
  };
  await searchKimai('SMOKE client project');
  ensure(
    await ui(
      `document.querySelectorAll('.kimai-project-menu [role=option]').length===1 && document.querySelector('.kimai-project-menu [role=option]').textContent.includes('Smoke project')`,
    ),
    'Kimai search matches customer and project words regardless of case',
  );
  await searchKimai('no matching project');
  ensure(
    (await ui(`!!document.querySelector('.kimai-project-empty')`)) &&
      (await rpc('snapshot')).kimai.mappings[0].project === 2,
    'Empty Kimai search results preserve the saved mapping',
  );
  await ui(
    `document.querySelector('.kimai-project-input input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`,
  );
  await pause();
  ensure(
    await ui(
      `!document.querySelector('.kimai-project-menu') && document.querySelector('.kimai-project-input input').value==='Smoke client / Smoke project'`,
    ),
    'Escape closes Kimai search and restores the selected label',
  );
  await searchKimai('archive');
  await ui(
    `document.querySelector('.kimai-project-input input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`,
  );
  await pause();
  await button('Save Kimai mappings');
  ensure(
    (await rpc('snapshot')).kimai.mappings[0].project === 8 &&
      (await rpc('snapshot')).kimai.mappings[0].activity === 3,
    'Keyboard selection saves the searched Kimai project with its Dev default',
  );
  await searchKimai('smoke');
  await writeFile(
    join(directory, 'kimai-project-search.png'),
    (await window.webContents.capturePage()).toPNG(),
  );
  await ui(`document.querySelector('.kimai-project-menu [role=option]').click()`);
  await pause();
  await button('Save Kimai mappings');
  ensure(
    (await rpc('snapshot')).kimai.mappings[0].project === 2,
    'Mouse selection saves the searched Kimai project',
  );
  const activityMapping = (await rpc('snapshot')).kimai.mappings[0];
  ensure(
    activityMapping.activity === 3 &&
      activityMapping.categories.testing === 4 &&
      activityMapping.categories.bugfix === 5 &&
      !activityMapping.categories.documentation,
    'Kimai activity names preselect scoped and global categories while preserving the Dev default',
  );
  await ui(
    `(()=>{const label=[...document.querySelectorAll('.kimai-category-grid label')].find(e=>e.firstChild.textContent.trim()==='testing');const select=label.querySelector('select');select.value='';select.dispatchEvent(new Event('change',{bubbles:true}));})()`,
  );
  await pause();
  await button('Save Kimai mappings');
  ensure(
    (await rpc('snapshot')).kimai.mappings[0].categories.testing === 3 &&
      (await ui(
        `(()=>{const label=[...document.querySelectorAll('.kimai-category-grid label')].find(e=>e.firstChild.textContent.trim()==='testing');return label.querySelector('select').value==='';})()`,
      )),
    'Explicit Use default activity choices survive automatic matching and save',
  );
  await ui("document.querySelector('nav button').click()");
  await pause();
  await button('Send to Kimai');
  ensure(
    await ui('!!document.querySelector("[aria-labelledby=kimai-export-title]")'),
    'Kimai export dialog opens from the ledger',
  );
  ensure(
    await ui(
      `document.querySelector('.kimai-export-meta').textContent.includes('1 approved task')`,
    ),
    'Kimai dialog filters unapproved tasks',
  );
  ensure(
    await ui(
      `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Send reviewed entries to Kimai').disabled`,
    ),
    'Kimai upload requires preview and confirmation',
  );
  // Use a fixed work date so the mock API offset is deterministic.
  await ui(
    `(()=>{const e=document.querySelector('.kimai-allocation input[type="datetime-local"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'2026-11-26T09:00:00');e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await pause();
  await button('Preview entries');
  ensure(
    await ui(`!!document.querySelector('.kimai-payloads')`),
    'Kimai preview displays the exact remote payload',
  );
  await writeFile(
    join(directory, 'kimai-preview.png'),
    (await window.webContents.capturePage()).toPNG(),
  );
  await ui(`document.querySelector('.kimai-dialog-footer input[type="checkbox"]').click()`);
  await pause();
  await button('Send reviewed entries to Kimai');
  for (let n = 0; n < 50; n++) {
    if ((await rpc('snapshot')).kimai.history[0]?.pieces[0]?.state === 'sent') break;
    await pause();
  }
  ensure(
    (await rpc('snapshot')).kimai.history[0].pieces[0].state === 'sent',
    'Kimai reviewed entry is confirmed and persisted',
  );
  await button('Done');
  await button('Send to Kimai');
  ensure(
    await ui(`document.querySelector('.kimai-dialog').textContent.includes('Already sent')`),
    'Kimai repeated selection skips existing timesheets',
  );
  await button('Preview entries');
  ensure(
    await ui(
      `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Send reviewed entries to Kimai').disabled`,
    ),
    'Kimai repeated export cannot upload a duplicate',
  );
  await ui(`document.querySelector('[aria-label="Close Kimai export"]').click()`);
  const protectedBackup = await rpc('export', 'json', {});
  ensure(
    !protectedBackup.includes('desktop-smoke-token') &&
      JSON.parse(protectedBackup).kimai.exports.length === 1,
    'Kimai backup preserves export history and excludes credentials',
  );
  await ui("document.querySelector('nav button').click()");
  await pause();
  const aiBackup = JSON.parse(await rpc('export', 'json', {}));
  // Seed task fixtures without reimporting unrelated remote export history.
  delete aiBackup.kimai;
  const aiProposal = {
    summary: 'Bulk AI approved feature',
    category: 'backend',
    implementation: 2.25,
    rationale: 'Supported by commit evidence.',
    relatedTaskIds: [],
    splitSuggestions: [],
    model: 'smoke-model',
    createdAt: new Date().toISOString(),
  };
  for (const [id, excluded] of [
    ['bulk-ai-1', false],
    ['bulk-ai-2', false],
    ['bulk-ai-excluded', true],
  ])
    aiBackup.tasks.push({
      ...aiBackup.tasks[0],
      id,
      status: 'review',
      excluded,
      proposal: aiProposal,
    });
  // Imported fixtures need a snapshot so scan recovery does not report them as new work.
  const evidenceView = aiBackup.reports
    .flatMap((r: any) => r.tasks)
    .find((t: any) => t.id === aiBackup.tasks[0].id);
  aiBackup.reports.push({
    ...aiBackup.reports[0],
    id: 'bulk-ai-fixture-report',
    tasks: aiBackup.tasks
      .filter((t: any) => t.id.startsWith('bulk-ai-'))
      .map((t: any) => ({ ...evidenceView, ...t })),
  });
  await rpc('importBackup', aiBackup);
  await new Promise<void>((resolve) => {
    window.webContents.once('did-finish-load', () => resolve());
    window.webContents.reload();
  });
  for (let n = 0; n < 40; n++) {
    if (await ui(`document.querySelector('.nav-count')?.textContent === '5'`)) break;
    await pause();
  }
  await ui(
    `(()=>{const e=document.querySelector('[aria-label="Search tasks"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'no matching AI tasks');e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await pause();
  const aiButtonText = await ui(`
    [...document.querySelectorAll('button')].find(b=>b.textContent.includes('Approve all AI estimates'))?.textContent.trim()
  `);
  ensure(
    aiButtonText === 'Approve all AI estimates (2)',
    `Bulk AI approval count: ${aiButtonText}`,
  );
  await button(aiButtonText);
  data = await rpc('snapshot');
  ensure(
    data.tasks
      .filter((t: any) => ['bulk-ai-1', 'bulk-ai-2'].includes(t.id))
      .every(
        (t: any) =>
          t.status === 'approved' &&
          t.summary === aiProposal.summary &&
          !t.proposal &&
          t.estimate.source === 'ai-reviewed',
      ),
    'Bulk AI approval applies proposals through IPC even when tasks are hidden by filters',
  );
  ensure(
    data.tasks.find((t: any) => t.id === 'bulk-ai-excluded').status === 'review',
    'Bulk AI approval skips excluded tasks',
  );
  ensure(
    await ui(
      `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Approve all AI estimates (0)').disabled`,
    ),
    'Bulk AI approval refreshes its count and disables when no estimates remain',
  );
  await ui(
    `(()=>{const e=document.querySelector('[aria-label="Search tasks"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'');e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await pause();
  await writeFile(join(directory, 'ledger.png'), (await window.webContents.capturePage()).toPNG());
  await writeFile(
    join(directory, 'workflows.json'),
    JSON.stringify({ checks, tasks: data.tasks.length, reports: data.reports.length }, null, 2),
  );
  console.log('DESKTOP WORKFLOWS', JSON.stringify(checks));
}
