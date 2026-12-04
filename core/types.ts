export const categories = [
  'dependencies',
  'small-ui',
  'ui-feature',
  'backend',
  'integration',
  'bugfix',
  'documentation',
  'setup',
  'testing',
  'deployment',
  'maintenance',
] as const;
export type Category = (typeof categories)[number];
export interface Allowance {
  mode: 'fixed' | 'percent';
  value: number;
  minimum: number;
}
export interface Rule {
  implementation: number;
  testing: Allowance;
  deployment: Allowance;
}
export interface Settings {
  theme: 'light' | 'dark';
  roots: string[];
  depth: number;
  historyMonths: number;
  defaultAuthors: string[];
  timezone: string;
  schedule: { enabled: boolean; hour: number; minute: number; weekdays: number[] };
  rules: Record<Category, Rule>;
  ai: {
    enabled: boolean;
    baseUrl: string;
    model: string;
    remoteAllowed: boolean;
    autoPropose: boolean;
  };
}
export interface Project {
  id: string;
  path: string;
  commonDir: string;
  name: string;
  included: boolean;
  branches: string[];
  authors?: string[] | null;
  discoveredAt: string;
  lastScan?: string;
  error?: string;
  rules?: Partial<Record<Category, Rule>>;
}
export interface FileChange {
  path: string;
  added: number;
  deleted: number;
}
export interface Commit {
  hash: string;
  parents: string[];
  authorDate: string;
  committerDate: string;
  authorName?: string;
  authorEmail?: string;
  subject: string;
  body: string;
  files: FileChange[];
  fingerprint: string;
  tree: string;
  discoveredAt: string;
}
export interface Estimate {
  implementation: number;
  testing: number;
  deployment: number;
  rounded: number;
  override: number | null;
  source: string;
  version: string;
  rationale: string;
}
export interface Proposal {
  summary: string;
  category: Category;
  implementation: number;
  rationale: string;
  relatedTaskIds: string[];
  splitSuggestions: string[];
  model: string;
  createdAt: string;
}
export interface Task {
  id: string;
  projectId: string;
  summary: string;
  category: Category;
  dates: string[];
  workDate?: string;
  commits: string[];
  paths: string[];
  estimate: Estimate;
  status: 'review' | 'approved';
  excluded: boolean;
  followUpOf?: string;
  replaces?: string[];
  createdAt: string;
  proposal?: Proposal;
  importedId?: string;
  notes?: string;
}
export interface TaskView extends Task {
  projectName: string;
  evidence: Commit[];
}
export interface Report {
  id: string;
  title: string;
  kind: 'backfill' | 'incremental' | 'import';
  from: string;
  to: string;
  createdAt: string;
  revision: number;
  previousRevision?: string;
  tasks: TaskView[];
}
export interface Scan {
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: 'pending' | 'complete' | 'partial' | 'cancelled' | 'interrupted';
  errors: { project: string; message: string }[];
  count: number;
  reportId?: string;
}
export interface Progress {
  running: boolean;
  phase: string;
  project?: string;
  current: number;
  total: number;
  message?: string;
}
export interface Snapshot {
  settings: Settings;
  projects: Project[];
  tasks: TaskView[];
  reports: Report[];
  scans: Scan[];
  progress: Progress;
  dataPath: string;
  hasCredential: boolean;
  backgroundEnabled: boolean;
  kimai: KimaiSnapshot;
}
export interface ScanOptions {
  backfill?: boolean;
  start?: string;
}
export interface ExportScope {
  reportId?: string;
  taskIds?: string[];
}
export interface TimeApi {
  projectAuthors(id: string): Promise<GitAuthor[]>;
  allProjectAuthors(): Promise<WorkspaceAuthors>;
  kimaiSaveConfig(config: KimaiConfig): Promise<void>;
  kimaiSetCredential(value: string): Promise<void>;
  kimaiConnect(): Promise<void>;
  kimaiSaveMappings(mappings: KimaiMapping[]): Promise<void>;
  kimaiPreview(scope: ExportScope, allocations?: KimaiAllocation[]): Promise<KimaiPreview>;
  kimaiExport(previewId: string): Promise<string>;
  kimaiReconcile(taskId: string, confirmMissing?: boolean): Promise<string>;
  kimaiDiscardDraft(taskId: string): Promise<string>;
  snapshot(): Promise<Snapshot>;
  discover(): Promise<number>;
  chooseFolders(): Promise<string[]>;
  scan(options?: ScanOptions): Promise<Scan>;
  setMenuBarScanAvailable(available: boolean): Promise<void>;
  onMenuBarScan(callback: () => void): () => void;
  cancel(): Promise<void>;
  saveSettings(settings: Settings): Promise<void>;
  saveProject(project: Project): Promise<void>;
  setProjectsIncluded(included: boolean): Promise<void>;
  editTask(id: string, patch: Partial<Task>): Promise<void>;
  mergeTasks(ids: string[], summary: string): Promise<void>;
  splitTask(id: string, summaries: string[]): Promise<void>;
  models(): Promise<string[]>;
  setCredential(value: string): Promise<void>;
  propose(ids: string[]): Promise<{ success: number; errors: string[] }>;
  applyProposal(id: string): Promise<void>;
  approveAiEstimates(): Promise<number>;
  resetLedger(): Promise<string | false>;
  estimatePreview(ids: string[]): Promise<{ id: string; before: number; after: number }[]>;
  recalculate(ids: string[]): Promise<void>;
  reuseCorrection(id: string): Promise<void>;
  exportData(format: 'csv' | 'html' | 'json', scope: ExportScope): Promise<string | null>;
  importData(kind: 'legacy' | 'backup'): Promise<string | null>;
  reviseReport(id: string): Promise<void>;
  background(enabled: boolean): Promise<void>;
  onProgress(callback: (p: Progress) => void): () => void;
}
export interface GitAuthor {
  name: string;
  email: string;
  commits: number;
}
export interface WorkspaceAuthors {
  authors: (GitAuthor & { projects: string[] })[];
  projectCount: number;
  errors: { projectId: string; projectName: string; message: string }[];
}

export interface KimaiConfig {
  baseUrl: string;
  version: 'v1' | 'v2';
  auth: 'legacy' | 'bearer';
  username: string;
}
export interface KimaiMapping {
  projectId: string;
  project: number;
  activity: number;
  categories?: Partial<Record<Category, number>>;
}
export interface KimaiCatalogItem {
  id: number;
  name: string;
  parent?: number;
}
export interface KimaiAccount {
  id: number;
  name: string;
  timezone: string;
  destination: string;
}
export interface KimaiPayload {
  project: number;
  activity: number;
  begin: string;
  end: string;
  description: string;
  billable: boolean;
}
export interface KimaiAllocation {
  taskId: string;
  begin: string;
  hours: number;
  billable: boolean;
}
export interface KimaiExportPiece {
  payload: KimaiPayload;
  state: 'pending' | 'sent' | 'failed' | 'uncertain';
  remoteId?: number;
  error?: string;
}
export interface KimaiExportRecord {
  destination: string;
  baseUrl: string;
  userId: number;
  timezone: string;
  taskId: string;
  sourceHash: string;
  pieces: KimaiExportPiece[];
  updatedAt: string;
}
export interface KimaiSnapshot {
  config: KimaiConfig;
  hasCredential?: boolean;
  account?: KimaiAccount;
  customers: KimaiCatalogItem[];
  projects: KimaiCatalogItem[];
  activities: KimaiCatalogItem[];
  mappings: KimaiMapping[];
  history: KimaiExportRecord[];
  changedTaskIds: string[];
}
export interface KimaiPreviewRow {
  taskId: string;
  projectName: string;
  summary: string;
  estimatedHours: number;
  dates: string[];
  allocations: KimaiAllocation[];
  payloads: KimaiPayload[];
  sourceHash: string;
  destinationLabel: string;
  error?: string;
  existing?: KimaiExportRecord;
}
export interface KimaiPreview {
  id: string;
  destination: string;
  timezone: string;
  baseUrl: string;
  accountName: string;
  scope: ExportScope;
  rows: KimaiPreviewRow[];
  skipped: number;
  ready: boolean;
}
