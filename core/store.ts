import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, copyFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { defaults, settingsSchema } from './config.js';
import type {
  Settings,
  Project,
  Commit,
  Task,
  TaskView,
  Report,
  Scan,
  KimaiExportRecord,
} from './types.js';
export class Store {
  db: DatabaseSync;
  constructor(public path: string) {
    mkdirSync(dirname(path), { recursive: true });
    const existed = existsSync(path);
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
    const version = Number((this.db.prepare('PRAGMA user_version').get() as any).user_version);
    if (version > 2)
      throw new Error('This database was created by a newer version of transformable.app.');
    if (version < 1) {
      if (existed) copyFileSync(path, `${path}.before-v1-${Date.now()}.bak`);
      this.db.exec(`BEGIN IMMEDIATE;
   CREATE TABLE settings (key TEXT PRIMARY KEY, data TEXT NOT NULL);
   CREATE TABLE projects (id TEXT PRIMARY KEY, common_dir TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
   CREATE TABLE commits (project_id TEXT NOT NULL REFERENCES projects(id), hash TEXT NOT NULL, fingerprint TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(project_id,hash));
   CREATE INDEX commit_equivalents ON commits(project_id,fingerprint);
   CREATE TABLE processed (project_id TEXT NOT NULL REFERENCES projects(id), hash TEXT NOT NULL, PRIMARY KEY(project_id,hash));
   CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), data TEXT NOT NULL);
   CREATE TABLE task_commits (task_id TEXT NOT NULL REFERENCES tasks(id), project_id TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(task_id,hash));
   CREATE TABLE reports (id TEXT PRIMARY KEY, data TEXT NOT NULL);
   CREATE TABLE scans (id TEXT PRIMARY KEY, data TEXT NOT NULL);
   CREATE TABLE ai_cache (key TEXT PRIMARY KEY, data TEXT NOT NULL);
   CREATE TABLE occurrences (key TEXT PRIMARY KEY, data TEXT NOT NULL);
   PRAGMA user_version=1; COMMIT;`);
    }
    if (version < 2) {
      this.db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE kimai_exports (destination TEXT NOT NULL, task_id TEXT NOT NULL REFERENCES tasks(id), data TEXT NOT NULL, PRIMARY KEY(destination,task_id));
        PRAGMA user_version=2; COMMIT;`);
    }
    this.db.exec('PRAGMA journal_mode=WAL;');
  }
  transaction<T>(f: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = f();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  resetLedger() {
    this.transaction(() => {
      this.db.exec(`
        DELETE FROM kimai_exports;
        DELETE FROM task_commits;
        DELETE FROM tasks;
        DELETE FROM processed;
        DELETE FROM commits;
        DELETE FROM reports;
        DELETE FROM scans;
        DELETE FROM ai_cache;
        DELETE FROM occurrences;
        DELETE FROM settings WHERE key NOT IN ('config', 'scanLease', 'scheduleEnabledAt')
          AND key NOT LIKE 'kimai%';
      `);
      for (const project of this.projects())
        this.saveProject({ ...project, lastScan: undefined, error: undefined });
      this.setSetting('scheduleEnabledAt', new Date().toISOString());
    });
  }
  close() {
    this.db.close();
  }
  getSetting<T>(key: string, fallback: T): T {
    const r = this.db.prepare('SELECT data FROM settings WHERE key=?').get(key) as any;
    return r ? JSON.parse(r.data) : fallback;
  }
  setSetting(key: string, value: unknown) {
    this.db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(key, JSON.stringify(value));
  }
  settings(): Settings {
    return settingsSchema.parse(this.getSetting('config', defaults()));
  }
  saveSettings(value: Settings) {
    this.setSetting('config', settingsSchema.parse(value));
  }
  all<T>(table: 'projects' | 'tasks' | 'reports' | 'scans'): T[] {
    return (this.db.prepare(`SELECT data FROM ${table}`).all() as any[]).map((r) =>
      JSON.parse(r.data),
    );
  }
  projects() {
    return this.all<Project>('projects');
  }
  tasks() {
    return this.all<Task>('tasks');
  }
  project(id: string) {
    const p = this.projects().find((x) => x.id === id);
    if (!p) throw new Error('Project no longer exists.');
    return p;
  }
  saveProject(p: Project) {
    this.db
      .prepare(
        'INSERT INTO projects VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET common_dir=excluded.common_dir,data=excluded.data',
      )
      .run(p.id, p.commonDir, JSON.stringify(p));
  }
  task(id: string) {
    const row = this.db.prepare('SELECT data FROM tasks WHERE id=?').get(id) as any;
    if (!row) throw new Error('Task no longer exists.');
    return JSON.parse(row.data) as Task;
  }
  saveTask(task: Task) {
    this.db
      .prepare('INSERT INTO tasks VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(task.id, task.projectId, JSON.stringify(task));
    this.db.prepare('DELETE FROM task_commits WHERE task_id=?').run(task.id);
    const stmt = this.db.prepare('INSERT INTO task_commits VALUES (?,?,?)');
    for (const hash of new Set(task.commits)) stmt.run(task.id, task.projectId, hash);
  }
  commit(project: string, hash: string): Commit | undefined {
    const row = this.db
      .prepare('SELECT data FROM commits WHERE project_id=? AND hash=?')
      .get(project, hash) as any;
    return row ? JSON.parse(row.data) : undefined;
  }
  saveCommit(project: string, c: Commit) {
    this.db
      .prepare('INSERT OR IGNORE INTO commits VALUES (?,?,?,?)')
      .run(project, c.hash, c.fingerprint, JSON.stringify(c));
  }
  known(project: string) {
    return new Set(
      (this.db.prepare('SELECT hash FROM processed WHERE project_id=?').all(project) as any[]).map(
        (r) => String(r.hash),
      ),
    );
  }
  mark(project: string, hashes: string[]) {
    const st = this.db.prepare('INSERT OR IGNORE INTO processed VALUES (?,?)');
    for (const h of hashes) st.run(project, h);
  }
  equivalents(project: string, fingerprint: string) {
    return (
      this.db
        .prepare('SELECT data FROM commits WHERE project_id=? AND fingerprint=?')
        .all(project, fingerprint) as any[]
    ).map((r) => JSON.parse(r.data) as Commit);
  }
  views(tasks = this.tasks()): TaskView[] {
    const projects = new Map(this.projects().map((p) => [p.id, p]));
    return tasks.map((t) => ({
      ...t,
      projectName: projects.get(t.projectId)?.name ?? 'Unknown project',
      evidence: t.commits.map((h) => this.commit(t.projectId, h)).filter((c): c is Commit => !!c),
    }));
  }
  report(r: Report) {
    this.db.prepare('INSERT INTO reports VALUES (?,?)').run(r.id, JSON.stringify(r));
  }
  scan(s: Scan) {
    this.db.prepare('INSERT OR REPLACE INTO scans VALUES (?,?)').run(s.id, JSON.stringify(s));
  }
  cache(key: string) {
    const r = this.db.prepare('SELECT data FROM ai_cache WHERE key=?').get(key) as any;
    return r ? JSON.parse(r.data) : undefined;
  }
  cachePut(key: string, v: unknown) {
    this.db.prepare('INSERT OR REPLACE INTO ai_cache VALUES (?,?)').run(key, JSON.stringify(v));
  }
  kimaiExports(): KimaiExportRecord[] {
    return (this.db.prepare('SELECT data FROM kimai_exports').all() as { data: string }[]).map(
      (r) => JSON.parse(r.data),
    );
  }
  saveKimaiExport(record: KimaiExportRecord) {
    record.updatedAt = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO kimai_exports VALUES (?,?,?) ON CONFLICT(destination,task_id) DO UPDATE SET data=excluded.data',
      )
      .run(record.destination, record.taskId, JSON.stringify(record));
  }
  claimOccurrence(key: string, now: string) {
    return (
      this.db
        .prepare('INSERT OR IGNORE INTO occurrences VALUES (?,?)')
        .run(key, JSON.stringify({ claimedAt: now })).changes === 1
    );
  }
  backup() {
    return {
      format: 'transformable-time',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: this.settings(),
      projects: this.projects(),
      tasks: this.tasks(),
      commits: this.db
        .prepare('SELECT project_id,hash,fingerprint,data FROM commits')
        .all()
        .map((r: any) => ({ projectId: r.project_id, commit: JSON.parse(r.data) })),
      processed: this.db.prepare('SELECT project_id,hash FROM processed').all(),
      state: this.db
        .prepare(
          "SELECT key,data FROM settings WHERE key NOT IN ('config','scanLease') AND key NOT LIKE 'kimai%'",
        )
        .all(),
      kimai: {
        config: this.getSetting('kimaiConfig', undefined),
        mappings: this.db
          .prepare("SELECT key,data FROM settings WHERE key LIKE 'kimaiMappings:%'")
          .all(),
        exports: this.kimaiExports(),
      },
      reports: this.all<Report>('reports'),
      scans: this.all<Scan>('scans'),
      occurrences: this.db.prepare('SELECT key,data FROM occurrences').all(),
    };
  }
}
export const id = () => randomUUID();
