import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, CheckCircle2, Link2, X } from 'lucide-react';
import type {
  ExportScope,
  KimaiAllocation,
  KimaiConfig,
  KimaiMapping,
  KimaiPreview,
  Snapshot,
  TimeApi,
} from '../core/types';
import { categories } from '../core/types';
import { suggestKimaiActivities, suggestKimaiMappings } from '../core/kimaiMapping';
import { KimaiProjectPicker } from './KimaiProjectPicker';

type Action = (label: string, fn: () => Promise<unknown>) => Promise<unknown>;
export function KimaiSettings({
  snapshot,
  api,
  action,
  busy,
  onPreview,
}: {
  snapshot: Snapshot;
  api: TimeApi;
  action: Action;
  busy: boolean;
  onPreview: (scope: ExportScope) => void;
}) {
  const state = snapshot.kimai;
  const [config, setConfig] = useState<KimaiConfig>(state.config);
  const [credential, setCredential] = useState('');
  const [mappings, setMappings] = useState<KimaiMapping[]>(state.mappings);
  const [missing, setMissing] = useState<Record<string, boolean>>({});
  const configKey = JSON.stringify(state.config),
    mappingKey = JSON.stringify(state.mappings);
  const destination = state.account?.destination;
  const catalogKey = JSON.stringify([state.projects, state.activities]);
  const repositoryKey = JSON.stringify(snapshot.projects.map((p) => [p.id, p.name]));
  useEffect(() => {
    setConfig(state.config);
  }, [configKey]);
  useEffect(() => {
    setMappings(state.mappings);
  }, [mappingKey, destination]);
  useEffect(() => {
    if (state.account)
      setMappings((current) =>
        suggestKimaiMappings(snapshot.projects, state.projects, state.activities, current),
      );
  }, [mappingKey, destination, catalogKey, repositoryKey]);
  const dirty = JSON.stringify(config) !== configKey;
  const connected = !!state.account && !dirty;
  const update = (patch: Partial<KimaiConfig>) => setConfig({ ...config, ...patch });
  const mapProject = (projectId: string, patch: Partial<KimaiMapping>) => {
    const previous = mappings.find((m) => m.projectId === projectId) ?? {
      projectId,
      project: 0,
      activity: 0,
    };
    setMappings([...mappings.filter((m) => m.projectId !== projectId), { ...previous, ...patch }]);
  };
  return (
    <section className="panel kimai-panel" aria-labelledby="kimai-heading">
      <div className="section-heading">
        <div>
          <h2 id="kimai-heading">
            <Link2 size={20} /> Kimai
          </h2>
          <p>Send approved work to your own Kimai instance. Every upload starts with a review.</p>
        </div>
        <span className="pill">MANUAL EXPORT · V1 / V2</span>
      </div>
      <fieldset disabled={busy} className="kimai-fields">
        <label>
          Instance URL
          <input
            type="url"
            placeholder="https://time.example.com"
            value={config.baseUrl}
            onChange={(e) => update({ baseUrl: e.target.value })}
          />
        </label>
        <div className="inline-fields">
          <label>
            Kimai version
            <select
              value={config.version}
              onChange={(e) =>
                update({
                  version: e.target.value as 'v1' | 'v2',
                  ...(e.target.value === 'v1' ? { auth: 'legacy' as const } : {}),
                })
              }
            >
              <option value="v1">Kimai v1</option>
              <option value="v2">Kimai v2</option>
            </select>
          </label>
          <label>
            Authentication
            <select
              value={config.auth}
              disabled={config.version === 'v1'}
              onChange={(e) => update({ auth: e.target.value as 'legacy' | 'bearer' })}
            >
              <option value="legacy">Username + API password (v1 / older v2)</option>
              <option value="bearer">Bearer token (newer v2)</option>
            </select>
          </label>
        </div>
        {config.auth === 'legacy' && (
          <label>
            Kimai username or email
            <input
              autoComplete="off"
              value={config.username}
              onChange={(e) => update({ username: e.target.value })}
            />
          </label>
        )}
        <label>
          {config.auth === 'legacy' ? 'API password' : 'API token'}
          <input
            type="password"
            autoComplete="new-password"
            value={credential}
            placeholder={
              state.hasCredential && !dirty
                ? 'Saved securely · leave empty to keep'
                : 'Create an API credential in your Kimai profile'
            }
            onChange={(e) => setCredential(e.target.value)}
          />
        </label>
        <small>
          Use your API credential, separate from your login password. Credentials stay in encrypted
          local storage and are excluded from backups.
        </small>
        <div className="button-row">
          <button
            className="button primary"
            onClick={() =>
              action('Saving Kimai connection', async () => {
                await api.kimaiSaveConfig(config);
                if (credential) {
                  await api.kimaiSetCredential(credential);
                  setCredential('');
                }
                return 'Kimai settings saved. Test the connection to load your projects.';
              })
            }
          >
            Save Kimai connection
          </button>
          <button
            className="button"
            disabled={dirty || !!credential || !state.hasCredential}
            onClick={() =>
              action('Connecting to Kimai', async () => {
                await api.kimaiConnect();
                return 'Kimai connected. Review your project mappings.';
              })
            }
          >
            Test connection & refresh
          </button>
          {state.hasCredential && (
            <button
              className="button"
              disabled={dirty}
              onClick={() =>
                action('Removing Kimai credential', async () => {
                  await api.kimaiSetCredential('');
                  return 'Kimai credential removed from this computer.';
                })
              }
            >
              Forget credential
            </button>
          )}
        </div>
      </fieldset>
      {connected ? (
        <>
          <div className="kimai-connected">
            <CheckCircle2 size={18} />
            <div>
              <strong>{state.account!.name}</strong>
              <small>
                {state.config.baseUrl} · {state.account!.timezone}
              </small>
            </div>
          </div>
          <h3>Project mappings</h3>
          <p>
            Project and activity name matches are filled in automatically, including task
            categories. Unmatched categories use the default activity. Review the selections, then
            save your mappings.
          </p>
          <fieldset className="kimai-fields" disabled={busy}>
            <button
              className="button"
              onClick={() =>
                setMappings((current) =>
                  suggestKimaiMappings(
                    snapshot.projects,
                    state.projects,
                    state.activities,
                    current,
                  ),
                )
              }
            >
              Match unmapped projects and activities
            </button>
            {snapshot.projects.map((p) => {
              const m = mappings.find((m) => m.projectId === p.id);
              const activities = state.activities.filter(
                (a) => !a.parent || a.parent === m?.project,
              );
              return (
                <div className="kimai-mapping" key={p.id}>
                  <strong>{p.name}</strong>
                  <div className="inline-fields">
                    <KimaiProjectPicker
                      repository={p.name}
                      projects={state.projects}
                      customers={state.customers}
                      value={m?.project}
                      onChange={(project) => {
                        if (!project) setMappings(mappings.filter((m) => m.projectId !== p.id));
                        else
                          mapProject(
                            p.id,
                            suggestKimaiActivities(
                              { projectId: p.id, project, activity: 0, categories: {} },
                              state.activities,
                              [
                                p.name,
                                state.projects.find((item) => item.id === project)?.name ?? '',
                              ],
                            ),
                          );
                      }}
                    />
                    <label>
                      Default activity
                      <select
                        value={m?.activity || ''}
                        disabled={!m?.project}
                        onChange={(e) => {
                          const activity = Number(e.target.value);
                          const next = { ...m?.categories };
                          for (const category of categories)
                            if (next[category] === m?.activity) next[category] = activity;
                          mapProject(p.id, { activity, categories: next });
                        }}
                      >
                        <option value="">Choose an activity</option>
                        {activities.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                            {!a.parent ? ' · global' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {!!m?.project && (
                    <details>
                      <summary>Activities by task category (optional)</summary>
                      <div className="kimai-category-grid">
                        {categories.map((c) => (
                          <label key={c}>
                            {c}
                            <select
                              value={
                                m.categories?.[c] === m.activity ? '' : (m.categories?.[c] ?? '')
                              }
                              onChange={(e) => {
                                const next = { ...m.categories };
                                if (e.target.value) next[c] = Number(e.target.value);
                                else next[c] = m.activity;
                                mapProject(p.id, { categories: next });
                              }}
                            >
                              <option value="">Use default</option>
                              {activities.map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              );
            })}
            <button
              className="button primary"
              disabled={mappings.some((m) => !m.project || !m.activity)}
              onClick={() =>
                action('Saving Kimai mappings', async () => {
                  await api.kimaiSaveMappings(mappings);
                  return 'Kimai project mappings saved.';
                })
              }
            >
              Save Kimai mappings
            </button>
            {mappings.some((m) => !m.activity) && (
              <small>
                Choose a default activity where no name match, Dev, or single activity is available.
              </small>
            )}
          </fieldset>
        </>
      ) : (
        <p className="kimai-hint">
          Save your settings and test the connection to load mappings. Test again after each app
          launch.
        </p>
      )}
      {!!state.history.length && (
        <details className="kimai-history">
          <summary>Export history · {state.history.length} tasks</summary>
          {state.history
            .slice()
            .reverse()
            .map((r) => {
              const task = snapshot.tasks.find((t) => t.id === r.taskId);
              const uncertain = r.pieces.some((p) => p.state === 'uncertain');
              const changed = state.changedTaskIds.includes(r.taskId);
              return (
                <div className="kimai-history-item" key={`${r.destination}:${r.taskId}`}>
                  <strong>{task?.summary ?? r.pieces[0].payload.description.split('\n')[0]}</strong>
                  {changed && (
                    <p className="kimai-error">
                      Changed since export. Review existing Kimai entries before exporting related
                      work.
                    </p>
                  )}
                  {r.pieces.map((p, i) => (
                    <p key={i}>
                      <span className="pill">
                        {p.state === 'uncertain'
                          ? 'Needs reconciliation'
                          : p.state === 'pending'
                            ? 'Not sent'
                            : p.state === 'sent'
                              ? 'Sent'
                              : 'Failed'}
                      </span>{' '}
                      {p.remoteId ? `Kimai #${p.remoteId} · ` : ''}
                      {p.payload.begin.replace('T', ' ')} → {p.payload.end.replace('T', ' ')}
                      {p.error && <small className="kimai-error">{p.error}</small>}
                    </p>
                  ))}
                  <div className="button-row">
                    <button
                      className="button"
                      disabled={busy || !connected || r.destination !== state.account?.destination}
                      onClick={() =>
                        action('Checking Kimai entries', () => api.kimaiReconcile(r.taskId))
                      }
                    >
                      Check Kimai
                    </button>
                    <button
                      className="button"
                      disabled={
                        busy || !connected || changed || r.pieces.every((p) => p.state === 'sent')
                      }
                      onClick={() => onPreview({ taskIds: [r.taskId] })}
                    >
                      Review / retry
                    </button>
                    {r.pieces.every(
                      (p) => !p.remoteId && ['failed', 'pending'].includes(p.state),
                    ) && (
                      <button
                        className="button"
                        disabled={busy || !connected}
                        onClick={() =>
                          action('Discarding unsent Kimai draft', () =>
                            api.kimaiDiscardDraft(r.taskId),
                          )
                        }
                      >
                        Discard unsent draft
                      </button>
                    )}
                  </div>
                  {uncertain && connected && r.destination === state.account?.destination && (
                    <div className="kimai-recovery">
                      <label className="check-label">
                        <input
                          type="checkbox"
                          checked={!!missing[r.taskId]}
                          onChange={(e) => setMissing({ ...missing, [r.taskId]: e.target.checked })}
                        />
                        I checked Kimai and confirmed the unresolved entries are absent.
                      </label>
                      <button
                        className="button"
                        disabled={busy || !missing[r.taskId]}
                        onClick={() =>
                          action('Confirming missing Kimai entries', async () => {
                            const result = await api.kimaiReconcile(r.taskId, true);
                            setMissing({ ...missing, [r.taskId]: false });
                            return result;
                          })
                        }
                      >
                        Confirm missing & allow retry
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
        </details>
      )}
    </section>
  );
}

export function KimaiExportDialog({
  scope,
  api,
  onClose,
  onRefresh,
  onSettings,
}: {
  scope: ExportScope;
  api: TimeApi;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onSettings: () => void;
}) {
  const [preview, setPreview] = useState<KimaiPreview>();
  const [allocations, setAllocations] = useState<KimaiAllocation[]>([]);
  const [prepared, setPrepared] = useState(false),
    [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [result, setResult] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    api
      .kimaiPreview(scope)
      .then((p) => {
        if (active) {
          setPreview(p);
          setAllocations(p.rows.flatMap((r) => r.allocations));
        }
      })
      .catch((e) => {
        if (active) setError(String(e));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    const previous = document.activeElement as HTMLElement;
    dialog.current?.focus();
    return () => {
      active = false;
      previous?.focus();
    };
  }, []);
  const change = (values: KimaiAllocation[]) => {
    setAllocations(values);
    setPrepared(false);
    setConfirmed(false);
    setError('');
  };
  const attempt = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ''));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-backdrop">
      <div
        className="modal kimai-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="kimai-export-title"
        tabIndex={-1}
        ref={dialog}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !busy) onClose();
          if (e.key === 'Tab') {
            const elements = Array.from(
              dialog.current?.querySelectorAll<HTMLElement>(
                'button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]',
              ) ?? [],
            );
            const first = elements[0],
              last = elements.at(-1);
            if (
              e.shiftKey &&
              (document.activeElement === first || document.activeElement === dialog.current)
            ) {
              e.preventDefault();
              last?.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <button
          className="modal-close"
          aria-label="Close Kimai export"
          disabled={busy}
          onClick={onClose}
        >
          <X size={19} />
        </button>
        <div className="eyebrow">REVIEWED WORK → YOUR KIMAI</div>
        <h2 id="kimai-export-title">Send work with confidence.</h2>
        <p>
          Only approved, included tasks are eligible. Review dates, durations, and billing before
          creating completed timesheets. Suggested hours come from estimates.
        </p>
        {preview && (
          <div className="kimai-export-meta">
            <strong>
              {preview.rows.length} approved task{preview.rows.length === 1 ? '' : 's'}
            </strong>
            <span>
              {preview.skipped} skipped · Kimai timezone: {preview.timezone}
            </span>
          </div>
        )}
        {preview && (
          <p className="kimai-destination">
            {preview.accountName} · {preview.baseUrl}
          </p>
        )}
        {error && (
          <div className="message error" role="alert">
            {error}
          </div>
        )}
        {result && (
          <div className="message" role="status">
            {result}
          </div>
        )}
        {!preview && !busy && (
          <button className="button" onClick={onSettings}>
            Open Kimai settings
          </button>
        )}
        {busy && (
          <p role="status">{prepared ? 'Sending reviewed entries…' : 'Preparing Kimai export…'}</p>
        )}
        {preview && !result && (
          <>
            <fieldset disabled={busy} className="kimai-fields kimai-export-rows">
              {preview.rows.map((row) => {
                const own = allocations
                  .map((a, i) => ({ a, i }))
                  .filter((v) => v.a.taskId === row.taskId);
                const total = own.reduce((n, v) => n + v.a.hours, 0);
                return (
                  <article className="kimai-export-task" key={row.taskId}>
                    <div className="kimai-task-heading">
                      <div>
                        <small>{row.projectName}</small>
                        <h3>{row.summary}</h3>
                      </div>
                      <span className="pill">{row.estimatedHours} EST. H</span>
                    </div>
                    <small>
                      Evidence dates: {row.dates.join(', ')}.{' '}
                      {row.dates.length > 1 &&
                        'Allocate the reviewed effort to explicit work dates below.'}
                    </small>
                    {row.error && (
                      <p className="kimai-error" role="alert">
                        {row.error}
                      </p>
                    )}
                    {row.existing ? (
                      <p>
                        {row.existing.pieces.every((p) => p.state === 'sent')
                          ? 'Already sent. This task will be skipped.'
                          : 'Saved entries will be retried only when their status allows it. Reconcile uncertain entries in Settings → Kimai.'}
                      </p>
                    ) : (
                      <>
                        {own.map(({ a, i }, index) => (
                          <div className="kimai-allocation" key={index}>
                            <label>
                              Work date & start time
                              <input
                                aria-label={`Start time for ${row.summary}, entry ${index + 1}`}
                                type="datetime-local"
                                step="1"
                                value={a.begin}
                                onChange={(e) =>
                                  change(
                                    allocations.map((v, j) =>
                                      j === i ? { ...v, begin: e.target.value } : v,
                                    ),
                                  )
                                }
                              />
                            </label>
                            <label>
                              Reviewed hours
                              <input
                                type="number"
                                min="0.01"
                                max="24"
                                step="0.25"
                                value={a.hours}
                                onChange={(e) =>
                                  change(
                                    allocations.map((v, j) =>
                                      j === i ? { ...v, hours: Number(e.target.value) } : v,
                                    ),
                                  )
                                }
                              />
                            </label>
                            <label className="check-label">
                              <input
                                type="checkbox"
                                checked={a.billable}
                                onChange={(e) =>
                                  change(
                                    allocations.map((v, j) =>
                                      j === i ? { ...v, billable: e.target.checked } : v,
                                    ),
                                  )
                                }
                              />
                              Billable
                            </label>
                            <button
                              className="button"
                              disabled={own.length === 1}
                              aria-label={`Remove entry ${index + 1} for ${row.summary}`}
                              onClick={() => change(allocations.filter((_, j) => j !== i))}
                            >
                              <X size={14} />
                            </button>
                          </div>
                        ))}
                        <div className="button-row">
                          <button
                            className="button"
                            onClick={() =>
                              change([
                                ...allocations,
                                {
                                  taskId: row.taskId,
                                  begin: '',
                                  hours: Math.min(24, Math.max(0.25, row.estimatedHours - total)),
                                  billable: false,
                                },
                              ])
                            }
                          >
                            Add work date
                          </button>
                          <span>
                            {total} reviewed hours / {row.estimatedHours} estimated
                          </span>
                        </div>
                      </>
                    )}
                    {prepared && !!row.payloads.length && (
                      <div className="kimai-payloads">
                        {row.payloads.map((p, i) => (
                          <div key={i}>
                            <strong>{row.destinationLabel}</strong>
                            <span>
                              {p.begin.replace('T', ' ')} → {p.end.replace('T', ' ')} ·{' '}
                              {p.billable ? 'Billable' : 'Non-billable'}
                            </span>
                            <small>{p.description}</small>
                          </div>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </fieldset>
            {!preview.rows.length && (
              <p>
                No approved tasks in this selection. Approve tasks in the ledger, or create a report
                revision after approving them.
              </p>
            )}
            <div className="kimai-dialog-footer">
              <button className="button" disabled={busy} onClick={onSettings}>
                Open Kimai settings
              </button>
              <button
                className="button"
                disabled={busy || !preview.rows.length}
                onClick={() =>
                  attempt(async () => {
                    const p = await api.kimaiPreview(scope, allocations);
                    setPreview(p);
                    setPrepared(true);
                    setConfirmed(false);
                  })
                }
              >
                Preview entries
              </button>
              {prepared && preview.ready && (
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    disabled={busy}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  I reviewed the dates, durations, destinations, and billable settings.
                </label>
              )}
              <button
                className="button primary"
                disabled={busy || !prepared || !preview.ready || !confirmed}
                onClick={() =>
                  attempt(async () => {
                    const message = await api.kimaiExport(preview.id);
                    setResult(message);
                    setPrepared(false);
                    setConfirmed(false);
                    await onRefresh();
                  })
                }
              >
                <ArrowUpRight size={16} />
                Send reviewed entries to Kimai
              </button>
            </div>
          </>
        )}
        {result && (
          <button className="button primary" onClick={onClose}>
            Done
          </button>
        )}
      </div>
    </div>
  );
}
