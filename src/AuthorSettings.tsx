import React, { useEffect, useState } from 'react';
import { GitCommitHorizontal } from 'lucide-react';
import type { Snapshot, TimeApi, WorkspaceAuthors } from '../core/types';

export function AuthorSettings({
  snapshot,
  api,
  action,
  busy,
}: {
  snapshot: Snapshot;
  api: TimeApi;
  action: (label: string, fn: () => Promise<unknown>) => Promise<unknown>;
  busy: boolean;
}) {
  const [catalog, setCatalog] = useState<WorkspaceAuthors>();
  const [selected, setSelected] = useState(snapshot.settings.defaultAuthors);
  const [limited, setLimited] = useState(!!selected.length);
  const [loading, setLoading] = useState(false),
    [error, setError] = useState(''),
    [search, setSearch] = useState('');
  const saved = JSON.stringify(snapshot.settings.defaultAuthors);
  useEffect(() => {
    setSelected(snapshot.settings.defaultAuthors);
    setLimited(!!snapshot.settings.defaultAuthors.length);
  }, [saved]);
  const emails = [...new Set([...(catalog?.authors ?? []).map((a) => a.email), ...selected])];
  return (
    <section className="panel global-author-settings" aria-labelledby="default-authors-heading">
      <h2 id="default-authors-heading">
        <GitCommitHorizontal size={20} />
        Default Git authors
      </h2>
      <p>
        Choose authors once for the whole app. Projects inherit this default unless you save a
        project override.
      </p>
      <p>
        Current default:{' '}
        {snapshot.settings.defaultAuthors.length
          ? snapshot.settings.defaultAuthors.join(', ')
          : 'All Git authors'}
        .
      </p>
      <button
        className="button"
        disabled={busy || loading}
        onClick={async () => {
          setLoading(true);
          setError('');
          try {
            setCatalog(await api.allProjectAuthors());
          } catch (e) {
            setError(String(e).replace(/^Error: /, ''));
          } finally {
            setLoading(false);
          }
        }}
      >
        {loading
          ? 'Reading authors across projects…'
          : catalog
            ? 'Refresh authors from all projects'
            : 'Load authors from all projects'}
      </button>
      <small>
        The list includes all discovered projects, including excluded projects, and follows each
        project’s saved branches.
      </small>
      {error && (
        <p className="project-error" role="alert">
          {error}
        </p>
      )}
      {catalog && (
        <p>
          {catalog.authors.length} author identities across {catalog.projectCount} discovered
          projects.
        </p>
      )}
      {!!catalog?.errors.length && (
        <div className="message error" role="alert">
          <span>
            {catalog.errors.length} projects could not be read. The author list is incomplete.
            {catalog.errors.map((e) => (
              <small key={e.projectId}>
                {e.projectName}: {e.message}
              </small>
            ))}
          </span>
        </div>
      )}
      {catalog?.projectCount === 0 && <p>Discover projects first, then refresh this list.</p>}
      <label className="check-label">
        <input
          type="checkbox"
          disabled={busy || loading}
          checked={limited}
          onChange={(e) => setLimited(e.target.checked)}
        />
        Limit scans to selected authors by default
      </label>
      {limited && (
        <>
          <label>
            Find an author
            <input
              type="search"
              placeholder="Name or email"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <div className="project-author-list">
            {emails
              .filter((email) => {
                const a = catalog?.authors.find((a) => a.email === email);
                return `${email} ${a?.name ?? ''}`.toLowerCase().includes(search.toLowerCase());
              })
              .map((email) => {
                const author = catalog?.authors.find((a) => a.email === email);
                return (
                  <label key={email} className="check-label">
                    <input
                      type="checkbox"
                      disabled={busy || loading}
                      checked={selected.includes(email)}
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? [...selected, email]
                            : selected.filter((v) => v !== email),
                        )
                      }
                    />
                    <span>
                      {author?.name ? `${author.name} <${email}>` : email}
                      <small>
                        {author
                          ? `${author.commits} commits · ${author.projects.length} project${author.projects.length === 1 ? '' : 's'} · ${author.projects.join(', ')}`
                          : 'Saved identity'}
                      </small>
                    </span>
                  </label>
                );
              })}
          </div>
          <p>{selected.length} selected. Select up to 100 email identities.</p>
        </>
      )}
      <button
        className="button primary"
        disabled={busy || loading || (limited && (!selected.length || selected.length > 100))}
        onClick={() =>
          action('Saving default Git authors', async () => {
            await api.saveSettings({
              ...snapshot.settings,
              defaultAuthors: limited ? selected : [],
            });
            return 'Default Git author filter saved. Projects without an override use it on their next scan or backfill.';
          })
        }
      >
        Save default authors
      </button>
      <p>
        The default applies to manual scans, scheduled scans, and backfills. Existing tasks and
        project overrides stay intact.
      </p>
    </section>
  );
}
