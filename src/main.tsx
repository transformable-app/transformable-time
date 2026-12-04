import React, { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowDownToLine,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Clock3,
  FolderGit2,
  Layers3,
  ListFilter,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Table2,
  X,
  FileText,
  CircleHelp,
  Ban,
  RotateCcw,
  GitCommitHorizontal,
  CalendarDays,
  CheckCircle2,
  AlertTriangle,
  Moon,
} from 'lucide-react';
import type {
  Snapshot,
  TimeApi,
  TaskView,
  Task,
  Project,
  Report,
  Settings,
  Rule,
  Category,
  Progress,
  ExportScope,
  GitAuthor,
} from '../core/types';
import { categories } from '../core/types';
import './styles.css';
import { KimaiSettings, KimaiExportDialog } from './Kimai';
import { AuthorSettings } from './AuthorSettings';
declare global {
  interface Window {
    time: TimeApi;
  }
}
const api = window.time;
function applyTheme(theme: Settings['theme']) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem('transformable-time-theme', theme);
  } catch {
    // The saved settings remain authoritative when browser storage is unavailable.
  }
}
try {
  applyTheme(localStorage.getItem('transformable-time-theme') === 'dark' ? 'dark' : 'light');
} catch {
  applyTheme('light');
}
const categoryNames: Record<Category, string> = {
  dependencies: 'Dependencies',
  'small-ui': 'Small UI change',
  'ui-feature': 'UI feature',
  backend: 'Backend feature',
  integration: 'Integration',
  bugfix: 'Bug fix',
  documentation: 'Documentation',
  setup: 'Project setup',
  testing: 'Test work',
  deployment: 'Deployment',
  maintenance: 'Maintenance',
};
const hours = (t: Task) => t.estimate.override ?? t.estimate.rounded;
function date(instant: string, zone: string) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(instant));
}
function displayDate(t: Task, zone: string) {
  if (t.workDate) return t.workDate;
  const ds = [...new Set(t.dates.map((d) => date(d, zone)))].sort();
  return ds[0] === ds.at(-1) ? ds[0] : `${ds[0]} – ${ds.at(-1)}`;
}
function App() {
  const [data, setData] = useState<Snapshot>();
  useEffect(() => {
    if (data) applyTheme(data.settings.theme);
  }, [data?.settings.theme]);
  const [view, setView] = useState('ledger');
  const [progress, setProgress] = useState<Progress>({
    running: false,
    phase: 'Ready to scan',
    current: 0,
    total: 0,
  });
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [search, setSearch] = useState(''),
    [project, setProject] = useState(''),
    [from, setFrom] = useState(''),
    [to, setTo] = useState(''),
    [status, setStatus] = useState('active'),
    [group, setGroup] = useState('none'),
    [sort, setSort] = useState('date-desc'),
    [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set()),
    [editing, setEditing] = useState<string>(),
    [reportId, setReportId] = useState(''),
    [backfill, setBackfill] = useState(false),
    [backfillStart, setBackfillStart] = useState('');
  const [mergeSummary, setMergeSummary] = useState<string | null>(null);
  const [kimaiScope, setKimaiScope] = useState<ExportScope>();
  const refresh = async () => {
    const value = await api.snapshot();
    setData(value);
    setProgress(value.progress);
  };
  useEffect(() => {
    if (!api) {
      setError('Open this interface in the Electron app with pnpm start.');
      return;
    }
    refresh().catch((e) => setError(String(e)));
    return api.onProgress(setProgress);
  }, []);
  async function action(label: string, fn: () => Promise<unknown>) {
    setBusy(label);
    setError('');
    setNotice('');
    try {
      const result = await fn();
      await refresh();
      if (typeof result === 'string') setNotice(result);
      return result;
    } catch (e) {
      setError(
        String(e)
          .replace(/^Error:.*?Error: /, '')
          .replace(/^Error: /, ''),
      );
      return false;
    } finally {
      setBusy('');
    }
  }
  const currentReport = data?.reports.find((r) => r.id === reportId);
  const source = view === 'reports' && currentReport ? currentReport.tasks : (data?.tasks ?? []);
  const rows = useMemo(
    () =>
      source
        .filter((t) => {
          const ds = t.dates.map((d) => date(d, data?.settings.timezone ?? 'America/New_York'));
          const first = t.workDate ?? ds.sort()[0],
            last = t.workDate ?? ds.sort().at(-1)!;
          return (
            (!project || t.projectId === project) &&
            (!from || last >= from) &&
            (!to || first <= to) &&
            (!search ||
              `${t.summary} ${t.projectName} ${t.category}`
                .toLowerCase()
                .includes(search.toLowerCase())) &&
            (status === 'all' || status === 'excluded'
              ? status === 'all' || t.excluded
              : status === 'review'
                ? !t.excluded && t.status === 'review'
                : status === 'approved'
                  ? !t.excluded && t.status === 'approved'
                  : !t.excluded)
          );
        })
        .sort((a, b) => {
          if (group === 'project') {
            const c = a.projectName.localeCompare(b.projectName);
            if (c) return c;
          }
          if (group === 'date') {
            const c = displayDate(b, data!.settings.timezone).localeCompare(
              displayDate(a, data!.settings.timezone),
            );
            if (c) return c;
          }
          return sort === 'hours'
            ? hours(b) - hours(a)
            : sort === 'project'
              ? a.projectName.localeCompare(b.projectName)
              : sort === 'date-asc'
                ? a.dates[0].localeCompare(b.dates[0])
                : b.dates.at(-1)!.localeCompare(a.dates.at(-1)!);
        }),
    [source, search, project, from, to, status, sort, group, data?.settings.timezone],
  );
  useEffect(() => {
    setPage(0);
    setSelected(new Set());
  }, [view, reportId, search, project, from, to, status, group, sort]);
  useEffect(() => {
    if (
      view === 'ledger' &&
      project &&
      data &&
      !data.projects.some((p) => p.id === project && p.included)
    )
      setProject('');
  }, [data?.projects, project, view]);
  const visible = rows.slice(page * 100, page * 100 + 100),
    totalHours = rows.reduce((n, t) => n + hours(t), 0),
    review = rows.filter((t) => t.status === 'review').length;
  const activeTask = data?.tasks.find((t) => t.id === editing);
  const aiEstimatesToApprove = (data?.tasks ?? []).filter(
    (t) =>
      !t.excluded && (t.proposal || (t.estimate.source === 'ai-reviewed' && t.status === 'review')),
  ).length;
  const exporting = (format: 'csv' | 'html' | 'json') =>
    action('Exporting', async () => {
      const file = await api.exportData(
        format,
        view === 'reports' && reportId ? { reportId } : { taskIds: rows.map((t) => t.id) },
      );
      return file
        ? `Saved ${format === 'json' ? 'complete backup' : view === 'reports' ? 'report snapshot' : 'filtered ledger'} to ${file}`
        : undefined;
    });
  const canScanNow = !!data && !busy && !progress.running;
  const scanNow = () => {
    if (!canScanNow) return;
    return action('Scanning', async () => {
      const result = await api.scan();
      if (result.reportId && data?.settings.ai.enabled && data.settings.ai.autoPropose) {
        setBusy('Reviewing new tasks with local AI');
        const snapshot = await api.snapshot();
        const newIds =
          snapshot.reports.find((r) => r.id === result.reportId)?.tasks.map((t) => t.id) ?? [];
        const ai = await api.propose(newIds.slice(0, 100));
        if (ai.errors.length) setError(ai.errors.slice(0, 3).join('\n'));
      }
      setNotice(
        result.count
          ? `${result.count} new tasks ready for review.`
          : result.status === 'cancelled'
            ? 'Scan cancelled. Completed projects were saved.'
            : 'No new tasks. Previously reported work was preserved.',
      );
      if (result.errors.length)
        setError(result.errors.map((e) => `${e.project}: ${e.message}`).join('\n'));
    });
  };
  const onMenuBarScan = useEffectEvent(() => void scanNow());
  useEffect(() => api?.onMenuBarScan(() => onMenuBarScan()), []);
  useEffect(() => {
    void api?.setMenuBarScanAvailable(canScanNow).catch((e) => setError(String(e)));
  }, [canScanNow]);
  const aiReview = (ids: string[]) =>
    action('Reviewing with local AI', async () => {
      let success = 0;
      const errors: string[] = [];
      for (let offset = 0; offset < ids.length; offset += 100) {
        const end = Math.min(offset + 100, ids.length);
        setBusy(`Reviewing tasks ${offset + 1}–${end} of ${ids.length} with AI`);
        const result = await api.propose(ids.slice(offset, end));
        success += result.success;
        errors.push(...result.errors);
        await refresh();
      }
      setNotice(`${success} proposals ready. Review individual tasks or approve all AI estimates.`);
      if (errors.length)
        setError(
          `${errors.length} tasks could not be processed.\n${errors.slice(0, 3).join('\n')}`,
        );
    });
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">
            <Clock3 size={21} />
          </div>
          <span>
            transformable.app<span className="brand-sub">TIME</span>
          </span>
        </div>
        <div className="workspace-label">YOUR WORK, MADE VISIBLE</div>
        <nav>
          {[
            ['ledger', 'Task ledger', Table2],
            ['reports', 'Reports', FileText],
            ['projects', 'Projects', FolderGit2],
            ['settings', 'Settings', Settings2],
          ].map(([key, label, Icon]: any) => (
            <button
              className={view === key ? 'nav active' : 'nav'}
              key={key}
              onClick={() => setView(key)}
            >
              <Icon size={18} />
              {label}
              {key === 'ledger' && !!data?.tasks.length && (
                <span className="nav-count">{data.tasks.filter((t) => !t.excluded).length}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="local-card">
            <span className="dot" />
            <span>Local by design</span>
            <small>
              Your history stays on your Mac.
              {data?.settings.ai.enabled
                ? ' AI proposals are enabled.'
                : ' No subscription required.'}
            </small>
          </div>
          <div className="sidebar-footer">
            <span className="avatar">T</span>
            <div>
              transformable.app<small>Personal workspace · v0.1</small>
            </div>
          </div>
        </div>
      </aside>
      <main>
        <header className="topbar">
          <span>
            Workspace <ChevronRight size={13} />{' '}
            {view === 'ledger' ? 'Task ledger' : view[0].toUpperCase() + view.slice(1)}
          </span>
          <div>
            <span className="dot" />
            {progress.running
              ? 'Scan in progress'
              : data?.settings.ai.enabled
                ? 'Local AI enabled'
                : 'Deterministic estimates'}
            <span className="topbar-separator" />
            <span>{data?.settings.timezone ?? 'America/New_York'}</span>
          </div>
        </header>
        <div className="content">
          {(notice || error) && (
            <div className={error ? 'message error' : 'message'} role={error ? 'alert' : 'status'}>
              {error ? <AlertTriangle size={17} /> : <CheckCircle2 size={17} />}
              <span>{error || notice}</span>
              <button
                aria-label="Dismiss message"
                onClick={() => {
                  setError('');
                  setNotice('');
                }}
              >
                <X size={16} />
              </button>
            </div>
          )}
          {progress.running && (
            <div className="scan-progress">
              <LoaderCircle className="spin" size={17} />
              <span>
                {progress.phase}
                {progress.project ? ` · ${progress.project}` : ''}
              </span>
              <progress value={progress.current} max={progress.total || 1} />
              <button onClick={() => api.cancel()}>Cancel scan</button>
            </div>
          )}
          <div className="page-heading">
            <div>
              <div className="eyebrow">
                {view === 'ledger'
                  ? 'A RECORD OF YOUR PROGRESS'
                  : view === 'reports'
                    ? 'PRESERVED, NOT REGENERATED'
                    : view === 'projects'
                      ? 'CONNECTED WORKSPACES'
                      : 'MAKE IT YOURS'}
              </div>
              <h1>
                {view === 'ledger'
                  ? 'Work adds up.'
                  : view === 'reports'
                    ? 'Reports, over time.'
                    : view === 'projects'
                      ? 'Where the work happens.'
                      : 'A little configuration.'}
              </h1>
              <p>
                {view === 'ledger'
                  ? 'Turn your Git history into a clear, reviewable record of effort.'
                  : view === 'reports'
                    ? 'Every scan adds new work. Every report keeps its own snapshot.'
                    : view === 'projects'
                      ? 'Read local history across your projects. Your repositories stay untouched.'
                      : 'Transparent estimation, private AI, and a schedule that fits.'}
              </p>
            </div>
            <div className="heading-actions">
              {view === 'ledger' || view === 'reports' ? (
                <>
                  <button
                    className="button"
                    onClick={() => exporting('csv')}
                    disabled={!rows.length}
                  >
                    <ArrowDownToLine size={16} />
                    Export CSV
                  </button>
                  <button
                    className="button"
                    disabled={
                      !!busy ||
                      progress.running ||
                      (view === 'reports' ? !currentReport : !rows.length)
                    }
                    onClick={() =>
                      setKimaiScope(
                        view === 'reports' && reportId
                          ? { reportId }
                          : {
                              taskIds: selected.size
                                ? rows.filter((t) => selected.has(t.id)).map((t) => t.id)
                                : rows.map((t) => t.id),
                            },
                      )
                    }
                  >
                    Send to Kimai
                  </button>
                  <button className="button primary" onClick={scanNow} disabled={!canScanNow}>
                    {progress.running ? (
                      <LoaderCircle className="spin" size={16} />
                    ) : (
                      <RefreshCw size={16} />
                    )}
                    Scan now
                  </button>
                </>
              ) : view === 'projects' ? (
                <button
                  className="button primary"
                  disabled={!!busy}
                  onClick={() =>
                    action(
                      'Discovering',
                      async () => `${await api.discover()} new projects discovered.`,
                    )
                  }
                >
                  <RefreshCw size={16} />
                  Discover projects
                </button>
              ) : null}
            </div>
          </div>
          {busy && !progress.running && (
            <div className="activity" role="status">
              <LoaderCircle className="spin" size={16} />
              {busy}…
            </div>
          )}
          {!data && !error && (
            <div className="empty">
              <LoaderCircle className="spin" />
              Loading your workspace…
            </div>
          )}
          {data && (view === 'ledger' || view === 'reports') && (
            <>
              {view === 'reports' && (
                <div className="report-picker">
                  <label>
                    REPORT SNAPSHOT
                    <select
                      aria-label="Report snapshot"
                      value={reportId}
                      onChange={(e) => setReportId(e.target.value)}
                    >
                      <option value="">Choose a report</option>
                      {data.reports.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.title} · {date(r.createdAt, data.settings.timezone)} · rev {r.revision}{' '}
                          · {r.tasks.length} tasks
                        </option>
                      ))}
                    </select>
                  </label>
                  {currentReport && (
                    <>
                      <div>
                        <small>Reporting period</small>
                        {date(currentReport.from, data.settings.timezone)} —{' '}
                        {date(currentReport.to, data.settings.timezone)}
                        <small>
                          Created{' '}
                          {new Date(currentReport.createdAt).toLocaleString('en-US', {
                            timeZone: data.settings.timezone,
                          })}
                        </small>
                      </div>
                      <button
                        className="button"
                        onClick={() => action('Revising', () => api.reviseReport(currentReport.id))}
                      >
                        Create revision from current tasks
                      </button>
                    </>
                  )}
                </div>
              )}
              {view === 'reports' && !reportId ? (
                <div className="report-grid">
                  {data.reports.map((r) => (
                    <button className="report-card" key={r.id} onClick={() => setReportId(r.id)}>
                      <FileText size={23} />
                      <span className="pill">
                        {r.kind} · rev {r.revision}
                      </span>
                      <h3>{r.title}</h3>
                      <p>
                        {date(r.from, data.settings.timezone)} —{' '}
                        {date(r.to, data.settings.timezone)}
                      </p>
                      <strong>
                        {r.tasks.filter((t) => !t.excluded).length} tasks{' '}
                        <span>
                          · {r.tasks.filter((t) => !t.excluded).reduce((n, t) => n + hours(t), 0)}{' '}
                          est. hours
                        </span>
                      </strong>
                      <ArrowRight size={18} />
                    </button>
                  ))}
                  {!data.reports.length && (
                    <div className="empty">
                      Your first scan or import will create a report here.
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <div className="stats">
                    <div>
                      <span className="stat-label">
                        {view === 'reports' ? 'REPORT TASKS' : 'VISIBLE TASKS'}
                        <Table2 size={16} />
                      </span>
                      <strong>
                        {rows.length.toLocaleString()}
                        <small>task{rows.length === 1 ? '' : 's'} in view</small>
                      </strong>
                    </div>
                    <div>
                      <span className="stat-label">
                        ESTIMATED EFFORT
                        <Clock3 size={16} />
                      </span>
                      <strong>
                        {totalHours.toLocaleString()}
                        <small>hours · shared across category splits</small>
                      </strong>
                    </div>
                    <div>
                      <span className="stat-label">
                        PROJECTS
                        <FolderGit2 size={16} />
                      </span>
                      <strong>
                        {new Set(rows.map((t) => t.projectId)).size}
                        <small>represented in this view</small>
                      </strong>
                    </div>
                    <div>
                      <span className="stat-label">
                        READY FOR REVIEW
                        <CircleHelp size={16} />
                      </span>
                      <strong>
                        {review}
                        <small>estimates to make your own</small>
                      </strong>
                    </div>
                  </div>
                  <section className="ledger">
                    <div className="ledger-title">
                      <div>
                        <h2>
                          {currentReport ? 'Report snapshot' : 'Task ledger'}
                          <span>{rows.length}</span>
                        </h2>
                        <p>
                          {currentReport
                            ? 'Edits affect the ledger. Exports include the full snapshot. Create a revision to update it.'
                            : 'The details behind the progress. Click a task to review its evidence.'}
                        </p>
                      </div>
                      <div className="small-actions">
                        {view === 'ledger' && (
                          <button
                            disabled={!!busy || progress.running || !aiEstimatesToApprove}
                            title={`Apply pending AI proposals and approve all ${aiEstimatesToApprove} AI estimates across the ledger, including tasks hidden by filters. Excluded tasks are skipped.`}
                            onClick={() =>
                              action('Approving AI estimates', async () => {
                                const count = await api.approveAiEstimates();
                                return `Approved ${count} AI estimate${count === 1 ? '' : 's'}.`;
                              })
                            }
                          >
                            <CheckCircle2 size={14} />
                            Approve all AI estimates ({aiEstimatesToApprove})
                          </button>
                        )}
                        {view === 'ledger' && (
                          <button
                            disabled={
                              !!busy ||
                              progress.running ||
                              !data.settings.ai.enabled ||
                              !data.tasks.length
                            }
                            title={
                              !data.settings.ai.enabled
                                ? 'Enable AI in Settings to process tasks.'
                                : `Generate proposals for all ${data.tasks.length} ledger tasks, including tasks hidden by filters. Review individual tasks or approve all AI estimates.`
                            }
                            onClick={() => aiReview(data.tasks.map((t) => t.id))}
                          >
                            <Sparkles size={14} />
                            Process all tasks with AI
                          </button>
                        )}
                        <button disabled={!rows.length} onClick={() => exporting('html')}>
                          <ArrowDownToLine size={14} />
                          HTML report
                        </button>
                        <button onClick={() => setBackfill(true)}>
                          <CalendarDays size={14} />
                          Backfill history
                        </button>
                      </div>
                    </div>
                    <div className="filters">
                      <div className="search">
                        <Search size={16} />
                        <input
                          aria-label="Search tasks"
                          placeholder="Search tasks or projects…"
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                        />
                      </div>
                      <select
                        aria-label="Filter project"
                        value={project}
                        onChange={(e) => setProject(e.target.value)}
                      >
                        <option value="">All projects</option>
                        {data.projects
                          .filter((p) => view !== 'ledger' || p.included)
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                      </select>
                      <select
                        aria-label="Filter review status"
                        value={status}
                        onChange={(e) => setStatus(e.target.value)}
                      >
                        <option value="active">Active tasks</option>
                        <option value="review">Needs review</option>
                        <option value="approved">Approved</option>
                        <option value="excluded">Excluded</option>
                        <option value="all">All tasks</option>
                      </select>
                      <div className="group-control">
                        <Layers3 size={14} />
                        <select
                          aria-label="Group tasks"
                          value={group}
                          onChange={(e) => setGroup(e.target.value)}
                        >
                          <option value="none">No grouping</option>
                          <option value="project">By project</option>
                          <option value="date">By date</option>
                        </select>
                      </div>
                    </div>
                    <div className="secondary-filters">
                      <label>
                        From{' '}
                        <input
                          type="date"
                          aria-label="From date"
                          value={from}
                          onChange={(e) => setFrom(e.target.value)}
                        />
                      </label>
                      <label>
                        To{' '}
                        <input
                          type="date"
                          aria-label="To date"
                          value={to}
                          onChange={(e) => setTo(e.target.value)}
                        />
                      </label>
                      <label className="sort">
                        Sort{' '}
                        <select
                          aria-label="Sort tasks"
                          value={sort}
                          onChange={(e) => setSort(e.target.value)}
                        >
                          <option value="date-desc">Newest first</option>
                          <option value="date-asc">Oldest first</option>
                          <option value="hours">Highest estimate</option>
                          <option value="project">Project name</option>
                        </select>
                      </label>
                    </div>
                    {!!selected.size && (
                      <div className="selection-bar">
                        <span>{selected.size} selected</span>
                        <button
                          disabled={!!busy || !data.settings.ai.enabled}
                          onClick={() => aiReview([...selected])}
                        >
                          <Sparkles size={14} />
                          Propose with AI
                        </button>
                        <button
                          onClick={() =>
                            action('Approving', async () => {
                              for (const id of selected)
                                await api.editTask(id, { status: 'approved' });
                            })
                          }
                        >
                          Approve
                        </button>
                        <button disabled={selected.size < 2} onClick={() => setMergeSummary('')}>
                          Merge
                        </button>
                        <button
                          onClick={() =>
                            action('Excluding', async () => {
                              for (const id of selected) await api.editTask(id, { excluded: true });
                              setSelected(new Set());
                            })
                          }
                        >
                          Exclude
                        </button>
                        <button onClick={() => setSelected(new Set())}>Clear</button>
                      </div>
                    )}
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th className="check-column">
                              <input
                                type="checkbox"
                                aria-label="Select page"
                                checked={
                                  !!visible.length && visible.every((t) => selected.has(t.id))
                                }
                                onChange={(e) =>
                                  setSelected(
                                    e.target.checked
                                      ? new Set([...selected, ...visible.map((t) => t.id)])
                                      : new Set(
                                          [...selected].filter(
                                            (id) => !visible.some((t) => t.id === id),
                                          ),
                                        ),
                                  )
                                }
                              />
                            </th>
                            <th>Date</th>
                            <th>Project name</th>
                            <th>Task summary</th>
                            <th className="hours-column">Estimated hours</th>
                            <th />
                          </tr>
                        </thead>
                        <tbody>
                          {visible.map((task, i) => {
                            const label =
                              group === 'project'
                                ? task.projectName
                                : group === 'date'
                                  ? displayDate(task, data.settings.timezone)
                                  : '';
                            const previous = visible[i - 1];
                            const showGroup =
                              label &&
                              (!previous ||
                                (group === 'project'
                                  ? previous.projectName
                                  : displayDate(previous, data.settings.timezone)) !== label);
                            return (
                              <React.Fragment key={task.id}>
                                {showGroup && (
                                  <tr className="group-row">
                                    <td colSpan={6}>{label}</td>
                                  </tr>
                                )}
                                <tr className={task.excluded ? 'excluded' : ''}>
                                  <td>
                                    <input
                                      type="checkbox"
                                      aria-label={`Select ${task.summary}`}
                                      checked={selected.has(task.id)}
                                      onChange={(e) =>
                                        setSelected(
                                          new Set(
                                            e.target.checked
                                              ? [...selected, task.id]
                                              : [...selected].filter((id) => id !== task.id),
                                          ),
                                        )
                                      }
                                    />
                                  </td>
                                  <td className="date-cell">
                                    {displayDate(task, data.settings.timezone)}
                                  </td>
                                  <td>
                                    <span className="project-chip">
                                      <span
                                        style={{
                                          background: ['#729888', '#d2a87d', '#7d96b2', '#b2939f'][
                                            task.projectName.length % 4
                                          ],
                                        }}
                                      />
                                      {task.projectName}
                                    </span>
                                  </td>
                                  <td>
                                    <button
                                      className="task-summary"
                                      onClick={() => setEditing(task.id)}
                                    >
                                      {task.summary}
                                    </button>
                                    <div className="task-meta">
                                      {task.estimate.source === 'legacy-import' && (
                                        <span>Imported estimate</span>
                                      )}
                                      {task.followUpOf && <span>Follow-up</span>}
                                      {task.proposal && (
                                        <span className="ai-tag">
                                          <Sparkles size={11} />
                                          AI proposal
                                        </span>
                                      )}
                                      {task.status === 'approved' ? (
                                        <span className="approved">
                                          <Check size={11} />
                                          Reviewed
                                        </span>
                                      ) : (
                                        <span>{categoryNames[task.category]}</span>
                                      )}
                                    </div>
                                  </td>
                                  <td className="hours-cell">
                                    <strong>{hours(task)}</strong>
                                    <span>h</span>
                                  </td>
                                  <td>
                                    <button
                                      aria-label={`Review ${task.summary}`}
                                      className="row-open"
                                      onClick={() => setEditing(task.id)}
                                    >
                                      <ChevronRight size={17} />
                                    </button>
                                  </td>
                                </tr>
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {!rows.length && (
                      <div className="empty">
                        <div className="empty-icon">
                          <FolderGit2 size={29} />
                        </div>
                        <h3>
                          {data.tasks.length ? 'No matching tasks' : 'Make your work visible.'}
                        </h3>
                        <p>
                          {data.tasks.length
                            ? 'Adjust the filters to see more work.'
                            : `Scan your local projects to build a ${data.settings.historyMonths}-month ledger, or bring in your existing backfill.`}
                        </p>
                        {!data.tasks.length && (
                          <div>
                            <button
                              className="button primary"
                              onClick={scanNow}
                              disabled={!canScanNow}
                            >
                              Scan project history
                              <ArrowRight size={15} />
                            </button>
                            <button
                              className="button"
                              onClick={() => action('Importing', () => api.importData('legacy'))}
                            >
                              Import existing backfill
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    <div className="table-footer">
                      <span>
                        {rows.length
                          ? `${page * 100 + 1}–${Math.min((page + 1) * 100, rows.length)} of ${rows.length} tasks`
                          : 'No tasks to show'}
                      </span>
                      <span>{totalHours} estimated hours</span>
                      <div>
                        <button disabled={page === 0} onClick={() => setPage(page - 1)}>
                          Previous
                        </button>
                        <button
                          disabled={(page + 1) * 100 >= rows.length}
                          onClick={() => setPage(page + 1)}
                        >
                          Next
                        </button>
                      </div>
                    </div>
                  </section>
                  <div className="estimate-note">
                    <CircleHelp size={15} />
                    <span>
                      Estimates, not a timesheet. Hours include implementation, testing, and
                      deployment allowances. Git dates are evidence, not proof of work time.
                    </span>
                  </div>
                </>
              )}
            </>
          )}
          {data && view === 'projects' && (
            <>
              <section className="panel">
                <div className="section-heading">
                  <div>
                    <h2>Discovery folders</h2>
                    <p>
                      Nested repositories and worktrees are discovered up to {data.settings.depth}{' '}
                      levels deep.
                    </p>
                  </div>
                  <button
                    className="button"
                    onClick={() =>
                      action('Adding folders', async () => {
                        const folders = await api.chooseFolders();
                        if (folders.length)
                          await api.saveSettings({
                            ...data.settings,
                            roots: [...new Set([...data.settings.roots, ...folders])],
                          });
                      })
                    }
                  >
                    <Plus size={15} />
                    Add folder
                  </button>
                </div>
                {data.settings.roots.map((root) => (
                  <div className="folder-line" key={root}>
                    <FolderGit2 size={18} />
                    <code>{root}</code>
                    <button
                      aria-label={`Remove ${root}`}
                      onClick={() =>
                        action('Updating folders', () =>
                          api.saveSettings({
                            ...data.settings,
                            roots: data.settings.roots.filter((r) => r !== root),
                          }),
                        )
                      }
                    >
                      <X size={15} />
                    </button>
                  </div>
                ))}
                {!data.settings.roots.length && (
                  <p className="muted">Add a folder to discover repositories.</p>
                )}
              </section>
              <div className="section-heading projects-heading">
                <div>
                  <h2>{data.projects.length} local projects</h2>
                  <p>
                    {data.projects.filter((p) => p.included).length} selected. Excluded projects
                    keep their existing ledger entries.
                  </p>
                </div>
                <div className="button-row">
                  <button
                    className="button"
                    disabled={!!busy || progress.running || data.projects.every((p) => p.included)}
                    onClick={() =>
                      action('Selecting all projects', () => api.setProjectsIncluded(true))
                    }
                  >
                    Select all
                  </button>
                  <button
                    className="button"
                    disabled={!!busy || progress.running || !data.projects.some((p) => p.included)}
                    onClick={() =>
                      action('Unselecting all projects', () => api.setProjectsIncluded(false))
                    }
                  >
                    Unselect all
                  </button>
                </div>
              </div>
              <div className="projects-list">
                {data.projects.map((p) => (
                  <ProjectCard
                    key={p.id}
                    project={p}
                    rules={data.settings.rules}
                    defaultAuthors={data.settings.defaultAuthors}
                    busy={!!busy}
                    save={(value) => action('Saving project', () => api.saveProject(value))}
                  />
                ))}
                {!data.projects.length && (
                  <div className="empty">
                    <FolderGit2 size={30} />
                    <h3>Your projects belong here.</h3>
                    <p>Add a parent folder, then discover projects.</p>
                  </div>
                )}
              </div>
            </>
          )}
          {data && view === 'settings' && (
            <SettingsView
              snapshot={data}
              action={action}
              busy={!!busy}
              exportBackup={() => exporting('json')}
              onReset={() =>
                action('Resetting task ledger', async () => {
                  const result = await api.resetLedger();
                  if (result !== false) {
                    setSelected(new Set());
                    setEditing(undefined);
                    setReportId('');
                    setKimaiScope(undefined);
                    setPage(0);
                  }
                  return result;
                })
              }
              onKimaiPreview={setKimaiScope}
            />
          )}
          {data && (
            <footer className="app-footer">
              <span>
                <span className="dot" />
                {data.settings.schedule.enabled
                  ? `${data.settings.schedule.weekdays.map((d) => ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][d]).join(', ')} at ${String(data.settings.schedule.hour).padStart(2, '0')}:${String(data.settings.schedule.minute).padStart(2, '0')} · ${data.backgroundEnabled ? 'Background enabled' : 'While app is open'}`
                  : 'Scheduled scans paused'}
              </span>
              <button onClick={() => setView('settings')}>
                Manage settings
                <ArrowRight size={13} />
              </button>
            </footer>
          )}
        </div>
      </main>
      {kimaiScope && (
        <KimaiExportDialog
          scope={kimaiScope}
          api={api}
          onClose={() => setKimaiScope(undefined)}
          onRefresh={refresh}
          onSettings={() => {
            setKimaiScope(undefined);
            setView('settings');
          }}
        />
      )}
      {activeTask && data && (
        <TaskEditor
          key={activeTask.id + ':' + activeTask.proposal?.createdAt}
          task={activeTask}
          zone={data.settings.timezone}
          aiEnabled={data.settings.ai.enabled}
          busy={!!busy}
          close={() => setEditing(undefined)}
          save={(patch) => action('Saving task', () => api.editTask(activeTask.id, patch))}
          propose={() => aiReview([activeTask.id])}
          apply={() => action('Applying proposal', () => api.applyProposal(activeTask.id))}
          split={(summaries) =>
            action('Splitting task', () => api.splitTask(activeTask.id, summaries))
          }
          reuse={() => action('Saving project preset', () => api.reuseCorrection(activeTask.id))}
        />
      )}
      {mergeSummary !== null && (
        <div className="modal-backdrop">
          <div className="modal">
            <button
              className="modal-close"
              aria-label="Close merge"
              onClick={() => setMergeSummary(null)}
            >
              <X size={19} />
            </button>
            <h2>One task, clearer scope.</h2>
            <p>
              The selected tasks must belong to one project. Original rows remain available as
              excluded tasks; report snapshots stay unchanged.
            </p>
            <label>
              Merged task summary
              <textarea value={mergeSummary} onChange={(e) => setMergeSummary(e.target.value)} />
            </label>
            <button
              className="button primary"
              disabled={!mergeSummary.trim() || !!busy}
              onClick={() =>
                action('Merging tasks', async () => {
                  await api.mergeTasks([...selected], mergeSummary);
                  setMergeSummary(null);
                  setSelected(new Set());
                })
              }
            >
              Merge selected tasks
            </button>
          </div>
        </div>
      )}
      {backfill && (
        <div className="modal-backdrop">
          <div className="modal">
            <button className="modal-close" aria-label="Close" onClick={() => setBackfill(false)}>
              <X size={19} />
            </button>
            <CalendarDays size={26} />
            <h2>Bring earlier work into view.</h2>
            <p>
              Choose a start date, or leave it empty for the previous{' '}
              {data?.settings.historyMonths ?? 3} calendar months. Existing tasks and edits remain
              intact.
            </p>
            <label>
              Start date
              <input
                type="date"
                value={backfillStart}
                onChange={(e) => setBackfillStart(e.target.value)}
              />
            </label>
            <button
              className="button primary"
              disabled={!!busy}
              onClick={() => {
                setBackfill(false);
                action('Backfilling history', async () => {
                  const r = await api.scan({
                    backfill: true,
                    ...(backfillStart ? { start: backfillStart } : {}),
                  });
                  if (r.errors.length)
                    setError(r.errors.map((e) => `${e.project}: ${e.message}`).join('\n'));
                  return `${r.count} new historical tasks. Existing work preserved.`;
                });
              }}
            >
              Generate historical report
              <ArrowRight size={16} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
function ProjectCard({
  project: p,
  rules,
  defaultAuthors,
  busy,
  save,
}: {
  project: Project;
  rules: Settings['rules'];
  defaultAuthors: string[];
  busy: boolean;
  save: (p: Project) => Promise<unknown>;
}) {
  const [name, setName] = useState(p.name),
    [branches, setBranches] = useState(p.branches.join('\n')),
    [category, setCategory] = useState<Category>('small-ui'),
    [projectRule, setProjectRule] = useState<Rule>(
      structuredClone(p.rules?.['small-ui'] ?? rules['small-ui']),
    );
  const [authors, setAuthors] = useState<GitAuthor[]>();
  const [selectedAuthors, setSelectedAuthors] = useState<string[]>(p.authors ?? []);
  const [authorMode, setAuthorMode] = useState(
    p.authors == null ? 'inherit' : p.authors.length ? 'selected' : 'all',
  );
  const [loadingAuthors, setLoadingAuthors] = useState(false),
    [authorError, setAuthorError] = useState('');
  const savedAuthors = JSON.stringify(p.authors ?? null);
  useEffect(() => {
    setSelectedAuthors(p.authors ?? []);
    setAuthorMode(p.authors == null ? 'inherit' : p.authors.length ? 'selected' : 'all');
  }, [savedAuthors]);
  return (
    <article
      data-project-id={p.id}
      className={'project-card ' + (!p.included ? 'project-disabled' : '')}
    >
      <div className="project-main">
        <div className="project-icon">
          <FolderGit2 size={23} />
        </div>
        <div>
          <input
            aria-label="Project display name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name && name !== p.name && save({ ...p, name })}
          />
          <span>
            {p.lastScan
              ? `Last scanned ${new Date(p.lastScan).toLocaleString()}`
              : 'Ready for first scan'}
          </span>
        </div>
        <label className="switch-label">
          <input
            type="checkbox"
            checked={p.included}
            disabled={busy}
            onChange={(e) => save({ ...p, included: e.target.checked })}
          />
          Included
        </label>
      </div>
      {p.error && (
        <p className="project-error">
          <AlertTriangle size={15} />
          {p.error}
        </p>
      )}
      <details>
        <summary>Project details & estimation</summary>
        <code>{p.path}</code>
        <section className="project-authors" aria-label="Git author filter">
          <h3>Git authors</h3>
          <p>
            {p.authors == null
              ? `Uses app default: ${defaultAuthors.length ? defaultAuthors.join(', ') : 'All Git authors'}.`
              : p.authors.length
                ? `Project override: ${p.authors.join(', ')}.`
                : 'Project override: All Git authors.'}{' '}
            Choose author emails to limit future scans and backfills. Existing tasks stay in the
            ledger.
          </p>
          <button
            className="button"
            disabled={busy || loadingAuthors}
            onClick={async () => {
              setLoadingAuthors(true);
              setAuthorError('');
              try {
                setAuthors(await api.projectAuthors(p.id));
              } catch (e) {
                setAuthorError(String(e).replace(/^Error: /, ''));
              } finally {
                setLoadingAuthors(false);
              }
            }}
          >
            {loadingAuthors
              ? 'Loading Git authors…'
              : authors
                ? 'Refresh Git authors'
                : 'Load Git authors'}
          </button>
          {authorError && (
            <p role="alert" className="project-error">
              {authorError}
            </p>
          )}
          {
            <>
              <label>
                Author filter
                <select
                  aria-label="Project author filter mode"
                  disabled={busy}
                  value={authorMode}
                  onChange={(e) => {
                    setAuthorMode(e.target.value);
                    if (e.target.value === 'selected' && !selectedAuthors.length)
                      setSelectedAuthors(defaultAuthors);
                  }}
                >
                  <option value="inherit">Use app default</option>
                  <option value="all">All authors for this project</option>
                  <option value="selected">Selected authors for this project</option>
                </select>
              </label>
              <div className="project-author-list">
                {[...new Set([...(authors ?? []).map((a) => a.email), ...selectedAuthors])].map(
                  (email) => {
                    const author = authors?.find((a) => a.email === email);
                    return (
                      <label className="check-label" key={email}>
                        <input
                          type="checkbox"
                          disabled={busy || authorMode !== 'selected'}
                          checked={selectedAuthors.includes(email)}
                          onChange={(e) =>
                            setSelectedAuthors(
                              e.target.checked
                                ? [...selectedAuthors, email]
                                : selectedAuthors.filter((v) => v !== email),
                            )
                          }
                        />
                        <span>
                          {author?.name ? `${author.name} <${email}>` : email}
                          {author
                            ? ` · ${author.commits} commit${author.commits === 1 ? '' : 's'}`
                            : ' · saved identity'}
                        </span>
                      </label>
                    );
                  },
                )}
              </div>
              {authors?.length === 0 && <p>No authors found in the selected Git history.</p>}
              <button
                className="button"
                disabled={
                  busy ||
                  (authorMode === 'selected' &&
                    (!selectedAuthors.length || selectedAuthors.length > 100))
                }
                onClick={() =>
                  save({
                    ...p,
                    authors:
                      authorMode === 'inherit' ? null : authorMode === 'all' ? [] : selectedAuthors,
                  })
                }
              >
                Save author filter
              </button>
              <small>
                The filter uses the commit author, not the committer or co-author trailers. Refresh
                after saving branch changes.
              </small>
            </>
          }
        </section>
        <label>
          Additional branches (full refs, one per line)
          <textarea
            value={branches}
            onChange={(e) => setBranches(e.target.value)}
            placeholder="refs/heads/release"
          />
        </label>
        <button
          className="button"
          onClick={() =>
            save({
              ...p,
              branches: branches
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean),
            })
          }
        >
          Save branches
        </button>
        <p>Project preset applies to future tasks. Current estimates are preserved.</p>
        <div className="inline-fields">
          <select
            value={category}
            onChange={(e) => {
              const c = e.target.value as Category;
              setCategory(c);
              setProjectRule(structuredClone(p.rules?.[c] ?? rules[c]));
            }}
          >
            {categories.map((c) => (
              <option key={c} value={c}>
                {categoryNames[c]}
              </option>
            ))}
          </select>
        </div>
        <RuleEditor value={projectRule} onChange={setProjectRule} />
        <div>
          <button
            className="button"
            onClick={() => save({ ...p, rules: { ...p.rules, [category]: projectRule } })}
          >
            Save project preset
          </button>
        </div>
      </details>
    </article>
  );
}
function TaskEditor({
  task,
  zone,
  aiEnabled,
  busy,
  close,
  save,
  propose,
  apply,
  split,
  reuse,
}: {
  task: TaskView;
  zone: string;
  aiEnabled: boolean;
  busy: boolean;
  close: () => void;
  save: (p: Partial<Task>) => Promise<unknown>;
  propose: () => unknown;
  apply: () => unknown;
  split: (s: string[]) => unknown;
  reuse: () => unknown;
}) {
  const [summary, setSummary] = useState(task.summary),
    [category, setCategory] = useState(task.category),
    [workDate, setWorkDate] = useState(task.workDate ?? ''),
    [implementation, setImplementation] = useState(task.estimate.implementation),
    [testing, setTesting] = useState(task.estimate.testing),
    [deployment, setDeployment] = useState(task.estimate.deployment),
    [override, setOverride] = useState(
      task.estimate.override === null ? '' : String(task.estimate.override),
    ),
    [notes, setNotes] = useState(task.notes ?? ''),
    [splitText, setSplitText] = useState('');
  const allowancesUnchanged =
    implementation === task.estimate.implementation &&
    testing === task.estimate.testing &&
    deployment === task.estimate.deployment;
  const rounded = allowancesUnchanged
    ? task.estimate.rounded
    : Math.ceil(implementation + testing + deployment);
  const finalOverride =
    override === ''
      ? null
      : override === String(task.estimate.override)
        ? task.estimate.override
        : Math.ceil(Number(override));
  const patch = (approved = false): Partial<Task> => ({
    summary,
    category,
    workDate: workDate || undefined,
    notes,
    status: approved ? 'approved' : 'review',
    estimate: {
      ...task.estimate,
      implementation,
      testing,
      deployment,
      rounded,
      override: finalOverride,
      source: 'manual-review',
    },
  });
  return (
    <div
      className="drawer-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Review task">
        <div className="drawer-header">
          <div className="eyebrow">REVIEW THE WORK</div>
          <button aria-label="Close task editor" onClick={close}>
            <X size={21} />
          </button>
        </div>
        <div className="drawer-body">
          <span className="project-chip">
            <span />
            {task.projectName}
          </span>
          <h2>Make the estimate yours.</h2>
          <label>
            Task summary
            <textarea value={summary} onChange={(e) => setSummary(e.target.value)} rows={3} />
          </label>
          <div className="inline-fields">
            <label>
              Category
              <select value={category} onChange={(e) => setCategory(e.target.value as Category)}>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {categoryNames[c]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Work date (optional)
              <input type="date" value={workDate} onChange={(e) => setWorkDate(e.target.value)} />
            </label>
          </div>
          <section className="estimate-card">
            <div className="section-heading">
              <h3>Estimated effort</h3>
              <span>
                {finalOverride ?? rounded} <small>hours</small>
              </span>
            </div>
            <div className="estimate-inputs">
              {[
                ['Implementation', implementation, setImplementation],
                ['Testing', testing, setTesting],
                ['Deployment', deployment, setDeployment],
              ].map(([label, value, setter]: any) => (
                <label key={label}>
                  {label}
                  <div>
                    <input
                      type="number"
                      min="0"
                      max="1000"
                      step=".25"
                      value={value}
                      onChange={(e) => setter(Number(e.target.value))}
                    />
                    <span>h</span>
                  </div>
                </label>
              ))}
            </div>
            <p>
              {allowancesUnchanged && rounded !== Math.ceil(implementation + testing + deployment)
                ? `Shared allocation: ${rounded} hours`
                : `ceil(${implementation} + ${testing} + ${deployment}) = ${rounded} hours`}
            </p>
            <label>
              Manual final override (whole hours)
              <input
                type="number"
                min="0"
                max="30000"
                step="1"
                placeholder="Use calculated estimate"
                value={override}
                onChange={(e) => setOverride(e.target.value)}
              />
            </label>
            <small>
              Source: {task.estimate.source} · {task.estimate.version}
            </small>
            <p>{task.estimate.rationale}</p>
          </section>
          <div className="ai-section">
            <div className="section-heading">
              <h3>
                <Sparkles size={17} />A second look, locally.
              </h3>
              <button className="button" disabled={!aiEnabled || busy} onClick={propose}>
                {task.proposal ? 'Refresh proposal' : 'Ask local AI'}
              </button>
            </div>
            <p>
              {aiEnabled
                ? 'Only relevant commit metadata and non-sensitive paths are shared with your configured model.'
                : 'Enable LM Studio in Settings to propose a clearer description and scope estimate.'}
            </p>
            {task.proposal && (
              <div className="proposal">
                <span className="pill">PROPOSED · {task.proposal.model}</span>
                <h4>{task.proposal.summary}</h4>
                <strong>
                  {task.proposal.implementation} implementation hours ·{' '}
                  {categoryNames[task.proposal.category]}
                </strong>
                <p>{task.proposal.rationale}</p>
                {task.proposal.splitSuggestions.length > 0 && (
                  <p>Suggested separate tasks: {task.proposal.splitSuggestions.join('; ')}</p>
                )}
                <button className="button primary" disabled={busy} onClick={apply}>
                  Apply this proposal
                  <Check size={15} />
                </button>
                <small>
                  Applying replaces current description and estimate. Review before approving.
                </small>
              </div>
            )}
          </div>
          {task.followUpOf && (
            <p className="followup-note">
              Follow-up to task {task.followUpOf}. This estimate covers incremental scope.
            </p>
          )}
          <details className="evidence" open>
            <summary>
              <GitCommitHorizontal size={17} />
              Commit evidence <span>{task.evidence.length}</span>
            </summary>
            <p className="muted">
              Committer dates in {zone}. Git dates do not prove when all work occurred.
            </p>
            {task.evidence.map((c) => (
              <div className="commit" key={c.hash}>
                <strong>{c.subject}</strong>
                <small>
                  {new Date(c.committerDate).toLocaleString('en-US', { timeZone: zone })}
                </small>
                <details>
                  <summary>Technical details · {c.hash.slice(0, 9)}</summary>
                  <code>{c.hash}</code>
                  <p>
                    Author: {c.authorName ? `${c.authorName} <${c.authorEmail}> · ` : ''}
                    {c.authorDate}
                    <br />
                    Committer: {c.committerDate}
                    <br />
                    Discovered: {c.discoveredAt}
                  </p>
                  <pre>{c.body}</pre>
                  <ul>
                    {c.files.map((f) => (
                      <li key={f.path}>
                        <code>{f.path}</code>
                        <span>
                          +{f.added} −{f.deleted}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              </div>
            ))}
          </details>
          <label>
            Review notes
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} />
          </label>
          <details className="task-tools">
            <summary>Split, exclude & reuse estimates</summary>
            <label>
              Separate task descriptions (one per line)
              <textarea value={splitText} onChange={(e) => setSplitText(e.target.value)} rows={3} />
            </label>
            <p>
              Splitting shares evidence and divides the hours and allowances equally. The combined
              hours stay the same. Each task needs review.
            </p>
            <button
              className="button"
              disabled={splitText.split('\n').filter((s) => s.trim()).length < 2 || busy}
              onClick={() =>
                split(
                  splitText
                    .split('\n')
                    .map((s) => s.trim())
                    .filter(Boolean),
                )
              }
            >
              Split into tasks
            </button>
            <button
              className="button"
              disabled={busy}
              onClick={() => save({ excluded: !task.excluded })}
            >
              {task.excluded ? <RotateCcw size={14} /> : <Ban size={14} />}
              {task.excluded ? 'Restore task' : 'Exclude task'}
            </button>
            <button className="button" disabled={busy} onClick={reuse}>
              Reuse saved implementation as project preset
            </button>
            <p>
              Reusing a correction changes only future estimates for this project and category. Save
              your edits first.
            </p>
          </details>
        </div>
        <div className="drawer-footer">
          <button
            className="button"
            disabled={busy || !summary.trim()}
            onClick={() => save(patch())}
          >
            Save changes
          </button>
          <button
            className="button primary"
            disabled={busy || !summary.trim()}
            onClick={async () => {
              const result = await save(patch(true));
              if (result !== false) close();
            }}
          >
            <Check size={16} />
            Save & approve
          </button>
        </div>
      </aside>
    </div>
  );
}
function RuleEditor({ value, onChange }: { value: Rule; onChange: (r: Rule) => void }) {
  return (
    <div className="rule-controls">
      <label>
        Implementation
        <input
          type="number"
          min="0"
          step=".25"
          value={value.implementation}
          onChange={(e) => onChange({ ...value, implementation: Number(e.target.value) })}
        />
      </label>
      {(['testing', 'deployment'] as const).map((key) => (
        <div key={key}>
          <label>
            {key === 'testing' ? 'Testing' : 'Deployment'}
            <div className="allowance">
              <input
                aria-label={`${key} allowance`}
                type="number"
                min="0"
                step=".25"
                value={value[key].value}
                onChange={(e) =>
                  onChange({ ...value, [key]: { ...value[key], value: Number(e.target.value) } })
                }
              />
              <select
                aria-label={`${key} mode`}
                value={value[key].mode}
                onChange={(e) =>
                  onChange({
                    ...value,
                    [key]: { ...value[key], mode: e.target.value as 'fixed' | 'percent' },
                  })
                }
              >
                <option value="fixed">hours</option>
                <option value="percent">%</option>
              </select>
            </div>
          </label>
          <label>
            Minimum hours
            <input
              type="number"
              min="0"
              step=".25"
              value={value[key].minimum}
              onChange={(e) =>
                onChange({ ...value, [key]: { ...value[key], minimum: Number(e.target.value) } })
              }
            />
          </label>
        </div>
      ))}
    </div>
  );
}
function SettingsView({
  snapshot,
  action,
  busy,
  exportBackup,
  onKimaiPreview,
  onReset,
}: {
  snapshot: Snapshot;
  busy: boolean;
  action: (label: string, fn: () => Promise<unknown>) => Promise<unknown>;
  exportBackup: () => unknown;
  onReset: () => unknown;
  onKimaiPreview: (scope: ExportScope) => void;
}) {
  const [settings, setSettings] = useState<Settings>(structuredClone(snapshot.settings)),
    [key, setKey] = useState(''),
    [modelIds, setModelIds] = useState<string[]>([]),
    [ruleCategory, setRuleCategory] = useState<Category>('small-ui'),
    [preview, setPreview] = useState<{ id: string; before: number; after: number }[]>();
  const save = () =>
    action('Saving settings', () =>
      api.saveSettings({
        ...settings,
        theme: snapshot.settings.theme,
        defaultAuthors: snapshot.settings.defaultAuthors,
      }),
    );
  const updateAI = (patch: Partial<Settings['ai']>) =>
    setSettings({ ...settings, ai: { ...settings.ai, ...patch } });
  return (
    <div className="settings-layout">
      <section className="panel appearance-panel" aria-labelledby="appearance-heading">
        <div className="section-heading">
          <div>
            <h2 id="appearance-heading">
              <Moon size={20} />
              Appearance
            </h2>
            <p>Choose a light or dark theme. Your choice is saved automatically.</p>
          </div>
          <label className="theme-toggle">
            <input
              type="checkbox"
              role="switch"
              checked={snapshot.settings.theme === 'dark'}
              disabled={busy}
              onChange={(e) => {
                const theme = e.target.checked ? 'dark' : 'light';
                action('Saving appearance', () =>
                  api.saveSettings({ ...snapshot.settings, theme }),
                );
              }}
            />
            <span className="toggle-track" aria-hidden="true" />
            <span>Dark mode</span>
          </label>
        </div>
      </section>
      <section className="panel">
        <div className="section-heading">
          <div>
            <h2>
              <Sparkles size={20} />
              Local AI
            </h2>
            <p>LM Studio, or another OpenAI-compatible server. No subscription required.</p>
          </div>
          <label className="switch-label">
            <input
              type="checkbox"
              checked={settings.ai.enabled}
              onChange={(e) => updateAI({ enabled: e.target.checked })}
            />
            Enabled
          </label>
        </div>
        <div className="inline-fields">
          <label>
            API base URL
            <input
              value={settings.ai.baseUrl}
              placeholder="http://127.0.0.1:1234/v1"
              onChange={(e) => updateAI({ baseUrl: e.target.value })}
            />
          </label>
          <label>
            Model ID
            <input
              value={settings.ai.model}
              list="model-options"
              placeholder="Choose or enter a chat model"
              onChange={(e) => updateAI({ model: e.target.value })}
            />
            <datalist id="model-options">
              {modelIds.map((id) => (
                <option key={id} value={id} />
              ))}
            </datalist>
          </label>
        </div>
        <p>
          Start the server in LM Studio’s Developer tab and load a chat model. Save the endpoint,
          then refresh models. HTTP and HTTPS work on your local network, for example{' '}
          http://192.168.1.50:1234/v1 or http://studio.local:1234/v1.
        </p>
        <div className="inline-fields">
          <label>
            API token (optional)
            <input
              type="password"
              autoComplete="off"
              value={key}
              placeholder={
                snapshot.hasCredential
                  ? 'A token is stored securely'
                  : 'Not required for most local servers'
              }
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          <button
            className="button"
            onClick={() =>
              action('Saving token', async () => {
                await api.setCredential(key);
                setKey('');
                return key ? 'Token stored using OS secure storage.' : 'Token removed.';
              })
            }
          >
            Save / remove token
          </button>
        </div>
        <label className="check-label">
          <input
            type="checkbox"
            checked={settings.ai.remoteAllowed}
            onChange={(e) => updateAI({ remoteAllowed: e.target.checked })}
          />
          Allow evidence to be sent to a remote HTTPS AI endpoint
        </label>
        <label className="check-label">
          <input
            type="checkbox"
            checked={settings.ai.autoPropose}
            onChange={(e) => updateAI({ autoPropose: e.target.checked })}
          />
          Automatically propose improvements for new tasks after manual scans
        </label>
        <div className="button-row">
          <button className="button primary" onClick={save}>
            Save AI settings
          </button>
          <button
            className="button"
            onClick={() =>
              action('Connecting to model server', async () => {
                const models = await api.models();
                setModelIds(models);
                if (!settings.ai.model && models[0]) updateAI({ model: models[0] });
                return `${models.length} model(s) available. Choose a model and save.`;
              })
            }
          >
            Connect & refresh models
          </button>
        </div>
        <small>
          AI suggests; you decide. Proposals never advance checkpoints or overwrite a task until you
          apply them.
        </small>
      </section>
      <AuthorSettings snapshot={snapshot} api={api} action={action} busy={busy} />
      <section className="panel" aria-labelledby="history-range-heading">
        <h2 id="history-range-heading">
          <CalendarDays size={20} />
          History range
        </h2>
        <p>
          Choose how many calendar months to include in the first scan and in backfills without an
          explicit start date.
        </p>
        <label>
          Default history range (months)
          <input
            type="number"
            min="1"
            max="120"
            step="1"
            value={settings.historyMonths}
            disabled={busy}
            onChange={(e) => setSettings({ ...settings, historyMonths: Number(e.target.value) })}
          />
        </label>
        <button
          className="button primary"
          disabled={
            busy ||
            !Number.isInteger(settings.historyMonths) ||
            settings.historyMonths < 1 ||
            settings.historyMonths > 120
          }
          onClick={() =>
            action('Saving history range', async () => {
              await api.saveSettings({
                ...snapshot.settings,
                historyMonths: settings.historyMonths,
              });
              return 'Default history range saved. Use Backfill history to include older work in an existing ledger.';
            })
          }
        >
          Save history range
        </button>
        <p>
          Existing scan checkpoints stay intact. To include older work, save the range, then select
          Backfill history and leave the start date empty.
        </p>
      </section>
      <section className="panel">
        <h2>
          <CalendarDays size={20} />
          Schedule & discovery
        </h2>
        <div className="inline-fields">
          <label>
            Timezone
            <input
              value={settings.timezone}
              onChange={(e) => setSettings({ ...settings, timezone: e.target.value })}
            />
          </label>
          <label>
            Scan time
            <input
              type="time"
              value={`${String(settings.schedule.hour).padStart(2, '0')}:${String(settings.schedule.minute).padStart(2, '0')}`}
              onChange={(e) => {
                const [hour, minute] = e.target.value.split(':').map(Number);
                setSettings({ ...settings, schedule: { ...settings.schedule, hour, minute } });
              }}
            />
          </label>
          <label>
            Discovery depth
            <input
              type="number"
              min="0"
              max="12"
              value={settings.depth}
              onChange={(e) => setSettings({ ...settings, depth: Number(e.target.value) })}
            />
          </label>
        </div>
        <div className="weekdays">
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day, i) => (
            <label key={day}>
              <input
                type="checkbox"
                checked={settings.schedule.weekdays.includes(i + 1)}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    schedule: {
                      ...settings.schedule,
                      weekdays: e.target.checked
                        ? [...settings.schedule.weekdays, i + 1].sort()
                        : settings.schedule.weekdays.filter((d) => d !== i + 1),
                    },
                  })
                }
              />
              {day}
            </label>
          ))}
        </div>
        <label className="check-label">
          <input
            type="checkbox"
            checked={settings.schedule.enabled}
            onChange={(e) =>
              setSettings({
                ...settings,
                schedule: { ...settings.schedule, enabled: e.target.checked },
              })
            }
          />
          Run scheduled scans while the app is open
        </label>
        <button className="button primary" onClick={save}>
          Save schedule
        </button>
        <div className="background-option">
          <h3>Keep scanning when the app is closed</h3>
          <p>
            Background scans check the schedule every five minutes. Close the window to keep Time in
            the macOS menu bar. Click the clock icon and select Open Time to return to the app.
          </p>
          <p>Move Time to Applications before you enable background scans.</p>
          <button
            className="button"
            disabled={busy}
            onClick={() =>
              action('Updating background scans', () => api.background(!snapshot.backgroundEnabled))
            }
          >
            {snapshot.backgroundEnabled
              ? 'Disable & uninstall background scanner'
              : 'Enable macOS background scans'}
          </button>
          <small>
            {snapshot.backgroundEnabled
              ? 'Background scans are enabled. Scans continue on schedule after you quit Time.'
              : 'Background scans are disabled.'}
          </small>
        </div>
      </section>
      <section className="panel">
        <h2>
          <Clock3 size={20} />
          Estimation rules
        </h2>
        <p>
          Estimates use scope presets, with separate testing and deployment allowances. Final hours
          always round up.
        </p>
        <label>
          Category
          <select
            value={ruleCategory}
            onChange={(e) => setRuleCategory(e.target.value as Category)}
          >
            {categories.map((c) => (
              <option key={c} value={c}>
                {categoryNames[c]}
              </option>
            ))}
          </select>
        </label>
        <RuleEditor
          value={settings.rules[ruleCategory]}
          onChange={(rule) =>
            setSettings({ ...settings, rules: { ...settings.rules, [ruleCategory]: rule } })
          }
        />
        <div className="button-row">
          <button className="button primary" onClick={save}>
            Save rules for future tasks
          </button>
          <button
            className="button"
            onClick={() =>
              action('Previewing estimates', async () => {
                setPreview(
                  await api.estimatePreview(
                    snapshot.tasks.filter((t) => !t.excluded).map((t) => t.id),
                  ),
                );
              })
            }
          >
            Preview recalculation using saved rules
          </button>
        </div>
        {preview && (
          <div className="recalculation">
            <p>
              {preview.length} tasks · {preview.reduce((n, t) => n + t.before, 0)} →{' '}
              {preview.reduce((n, t) => n + t.after, 0)} estimated hours. Applying resets overrides
              and marks tasks for review. Saved report snapshots stay unchanged.
            </p>
            <button
              className="button"
              onClick={() =>
                action('Recalculating', async () => {
                  await api.recalculate(preview.map((p) => p.id));
                  setPreview(undefined);
                })
              }
            >
              Apply preview to these tasks
            </button>
          </div>
        )}
      </section>
      <KimaiSettings
        snapshot={snapshot}
        api={api}
        action={action}
        busy={busy}
        onPreview={onKimaiPreview}
      />
      <section className="panel">
        <h2>
          <ArrowDownToLine size={20} />
          Your data belongs to you.
        </h2>
        <p>
          Import an existing backfill or merge a validated JSON backup. Existing task edits are
          preserved. Complete backups include evidence, report snapshots, settings, and reporting
          checkpoints.
        </p>
        <div className="button-row">
          <button className="button" onClick={exportBackup}>
            Export complete JSON backup
          </button>
          <button
            className="button"
            onClick={() => action('Importing backup', () => api.importData('backup'))}
          >
            Import JSON backup
          </button>
          <button
            className="button"
            onClick={() => action('Importing backfill', () => api.importData('legacy'))}
          >
            Import legacy backfill & state
          </button>
        </div>
        <div className="background-option">
          <h3>Reset task ledger</h3>
          <p>
            Delete all tasks, edits, AI proposals, evidence, reports, scan history, checkpoints, and
            local Kimai export history. Projects and settings stay saved. The next manual or
            scheduled scan rebuilds tasks using your saved history range.
          </p>
          <p>
            Export a complete JSON backup first to keep a copy. Entries already sent to Kimai stay
            there; re-exporting rebuilt tasks can create duplicates.
          </p>
          <button className="button" disabled={busy || snapshot.progress.running} onClick={onReset}>
            <RotateCcw size={16} />
            Reset task ledger…
          </button>
        </div>
        <details>
          <summary>Data location & recent scan diagnostics</summary>
          <code>{snapshot.dataPath}</code>
          <p>Provider tokens are encrypted with OS-backed storage and excluded from backups.</p>
          {snapshot.scans.slice(0, 10).map((s) => (
            <div className="scan-diagnostic" key={s.id}>
              <strong>
                {new Date(s.startedAt).toLocaleString()} · {s.status}
              </strong>
              <span>{s.count} new tasks</span>
              {s.errors.map((e, i) => (
                <p key={i}>
                  {e.project}: {e.message}
                </p>
              ))}
            </div>
          ))}
        </details>
      </section>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
