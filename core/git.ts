import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, realpath, access } from 'node:fs/promises';
import { join, basename, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import type { Commit, Project, FileChange, GitAuthor } from './types.js';
const exec = promisify(execFile);
export async function git(
  repo: string,
  args: string[],
  signal?: AbortSignal,
  maxBuffer = 64 * 1024 * 1024,
) {
  try {
    return (
      await exec(
        'git',
        [
          '--no-optional-locks',
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'core.fsmonitor=false',
          '-C',
          repo,
          ...args,
        ],
        {
          encoding: 'utf8',
          maxBuffer,
          timeout: 120000,
          signal,
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: '0',
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_NO_REPLACE_OBJECTS: '1',
          },
        },
      )
    ).stdout;
  } catch (e: any) {
    if (e.name === 'AbortError') throw e;
    if (e.code === 'ENOENT')
      throw new Error('Git is not installed. Install the Xcode Command Line Tools or Git.');
    throw new Error(
      `Git could not read ${basename(repo)}. ${String(e.stderr || e.message).slice(0, 350)}`,
    );
  }
}
const skip = new Set([
  '.git',
  'node_modules',
  'vendor',
  'dist',
  'build',
  'out',
  'coverage',
  'Pods',
  'DerivedData',
  '.build',
  '.cache',
  '.next',
  '.nuxt',
  '.turbo',
  'target',
  '.venv',
  'venv',
]);
export async function discover(roots: string[], depth: number, signal?: AbortSignal) {
  const found: { path: string; commonDir: string }[] = [];
  const errors: { path: string; message: string }[] = [];
  const seen = new Set<string>();
  async function walk(path: string, level: number) {
    signal?.throwIfAborted();
    let entries;
    try {
      const canonical = await realpath(path);
      if (seen.has(canonical)) return;
      seen.add(canonical);
      entries = await readdir(path, { withFileTypes: true });
    } catch (e) {
      errors.push({ path, message: 'Folder is missing or inaccessible.' });
      return;
    }
    if (entries.some((e) => e.name === '.git'))
      try {
        const common = (
          await git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir'], signal)
        ).trim();
        found.push({ path: await realpath(path), commonDir: await realpath(common) });
      } catch (e) {
        errors.push({ path, message: String(e) });
      }
    if (level >= depth) return;
    for (const entry of entries)
      if (entry.isDirectory() && !skip.has(entry.name) && !entry.name.startsWith('.'))
        await walk(join(path, entry.name), level + 1);
  }
  for (const root of roots) await walk(resolve(root), 0);
  return { found, errors };
}
function projectRefs(p: Project) {
  const refs = ['HEAD', ...p.branches.filter((b) => !/(^|\/)(dependabot|renovate)\//.test(b))];
  for (const ref of refs) {
    if (!/^(HEAD|refs\/(heads|remotes)\/[a-zA-Z0-9_./-]+)$/.test(ref) || ref.includes('..'))
      throw new Error(
        'Additional branches must be explicit refs/heads/... or refs/remotes/... names.',
      );
  }
  return refs;
}
export async function reachable(p: Project, signal?: AbortSignal) {
  const refs = projectRefs(p);
  try {
    return (await git(p.path, ['rev-list', '--reverse', '--topo-order', ...refs, '--'], signal))
      .trim()
      .split('\n')
      .filter(Boolean);
  } catch (e) {
    if ((await git(p.path, ['rev-parse', '--is-inside-work-tree'], signal)).trim() === 'true') {
      const heads = await git(
        p.path,
        ['for-each-ref', '--format=%(refname)', 'refs/heads'],
        signal,
      );
      if (!heads.trim()) return [];
    }
    throw e;
  }
}
export async function projectAuthors(p: Project): Promise<GitAuthor[]> {
  if (!(await reachable(p)).length) return [];
  const output = await git(p.path, ['log', '--format=%an%x00%ae', ...projectRefs(p), '--']);
  const authors = new Map<string, GitAuthor>();
  for (const line of output.trimEnd().split('\n')) {
    const [name, originalEmail] = line.split('\0');
    const email = originalEmail?.trim().toLowerCase();
    if (!email) continue;
    const previous = authors.get(email);
    if (previous) previous.commits++;
    else authors.set(email, { name, email, commits: 1 });
  }
  return [...authors.values()].sort(
    (a, b) => b.commits - a.commits || a.email.localeCompare(b.email),
  );
}
export async function commitAuthor(repo: string, hash: string, signal?: AbortSignal) {
  if (!/^[a-f0-9]{40,64}$/.test(hash)) throw new Error('Invalid commit identity.');
  const [authorName, authorEmail] = (
    await git(repo, ['show', '-s', '--format=%an%x00%ae', hash, '--'], signal)
  )
    .trimEnd()
    .split('\0');
  return { authorName, authorEmail };
}
export async function readCommit(
  repo: string,
  hash: string,
  signal?: AbortSignal,
): Promise<Commit> {
  if (!/^[a-f0-9]{40,64}$/.test(hash)) throw new Error('Invalid commit identity.');
  const [meta, stats] = await Promise.all([
    git(
      repo,
      ['show', '-s', '--format=%H%x00%P%x00%aI%x00%cI%x00%s%x00%b%x00%T%x00%an%x00%ae', hash, '--'],
      signal,
    ),
    git(
      repo,
      [
        'diff-tree',
        '--root',
        '--no-commit-id',
        '--numstat',
        '--no-renames',
        '-r',
        '-z',
        hash,
        '--',
      ],
      signal,
    ),
  ]);
  const [sha, parents, authorDate, committerDate, subject, body, tree, authorName, authorEmail] =
    meta.trimEnd().split('\0');
  const files: FileChange[] = stats
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const [a, d, ...path] = line.split('\t');
      return { path: path.join('\t'), added: Number(a) || 0, deleted: Number(d) || 0 };
    });
  // Git patch-id uses content rather than timestamps/messages. Stable within a project only.
  const meaningful = files
    .filter((f) => !ignoredPath(f.path))
    .slice(0, 300)
    .map((f) => f.path);
  let patch =
    files.filter((f) => !ignoredPath(f.path)).length > 300 ? `wide-change-tree:${tree}` : '';
  if (!patch && meaningful.length && parents.split(' ').length < 2) {
    try {
      patch = await git(
        repo,
        [
          '--literal-pathspecs',
          'show',
          '--format=',
          '--no-ext-diff',
          '--no-textconv',
          '--no-renames',
          '--binary',
          hash,
          '--',
          ...meaningful,
        ],
        signal,
        8 * 1024 * 1024,
      );
    } catch (e) {
      signal?.throwIfAborted();
      if (!String(e).includes('maxBuffer')) throw e;
      patch = `large-change-tree:${tree}`;
    }
  }
  const normalized = patch
    .replace(/^index .*$/gm, '')
    .replace(/^@@.*@@/gm, '@@')
    .replace(/\s+/g, '');
  return {
    hash: sha,
    parents: parents ? parents.split(' ') : [],
    authorDate,
    committerDate,
    authorName,
    authorEmail,
    subject,
    body,
    files,
    fingerprint: createHash('sha256').update(normalized).digest('hex'),
    tree,
    discoveredAt: new Date().toISOString(),
  };
}
export const secretPath = (path: string) =>
  /(^|\/)(\.env(?:\..*)?|\.aws|\.ssh|\.npmrc|\.pypirc|\.netrc|service-account(?:\..*)?|credentials?(?:\..*)?|secrets?(?:\..*)?|id_rsa|id_ed25519)(\/|$)|\.(pem|key|p12|pfx)$/i.test(
    path,
  );
export const ignoredPath = (path: string) =>
  /(^|\/)(node_modules|vendor|dist|build|coverage|\.git|\.next|\.cache|\.turbo|\.codex|\.agents|Pods|DerivedData|reference-docs)(\/|$)|(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|Cargo\.lock|composer\.lock|\.DS_Store|.*\.tsbuildinfo|.*\.log|.*\.min\.(js|css)|.*\.map)$|browser.*(console|log)|\.phpunit.*cache/i.test(
    path,
  ) || secretPath(path);
