import { createHash, randomUUID } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import type { Store } from './store.js';
import { hours } from './config.js';
import { localDate } from './dates.js';
import { selectScope } from './transfer.js';
import { categories } from './types.js';
import type {
  ExportScope,
  Task,
  KimaiConfig,
  KimaiMapping,
  KimaiSnapshot,
  KimaiAccount,
  KimaiCatalogItem,
  KimaiAllocation,
  KimaiPayload,
  KimaiPreview,
  KimaiExportRecord,
} from './types.js';

const positiveId = z.number().int().positive();
const zone = z.string().refine((v) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: v });
    return true;
  } catch {
    return false;
  }
}, 'Invalid Kimai timezone');
export function kimaiBaseUrl(value: string) {
  const url = new URL(value.trim());
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
  )
    throw new Error(
      'Use HTTPS for Kimai (HTTP is allowed only on this computer), without URL credentials, query, or fragment.',
    );
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/api$/, '');
  return url.href.replace(/\/$/, '');
}
export const kimaiConfigSchema = z
  .object({
    baseUrl: z.string().max(4096).transform(kimaiBaseUrl),
    version: z.enum(['v1', 'v2']),
    auth: z.enum(['legacy', 'bearer']),
    username: z
      .string()
      .max(200)
      .regex(/^[^\r\n]*$/)
      .transform((v) => v.trim()),
  })
  .strict()
  .superRefine((v, ctx) => {
    if ((v.version === 'v1' && v.auth !== 'legacy') || (v.auth === 'legacy' && !v.username))
      ctx.addIssue({
        code: 'custom',
        message:
          'Kimai v1 requires legacy authentication. Legacy authentication requires a username.',
      });
  });
export const kimaiMappingsSchema = z
  .array(
    z
      .object({
        projectId: z.string().min(1).max(200),
        project: positiveId,
        activity: positiveId,
        categories: z.partialRecord(z.enum(categories), positiveId).optional(),
      })
      .strict(),
  )
  .max(10000)
  .refine((v) => new Set(v.map((m) => m.projectId)).size === v.length, 'Duplicate project mapping');
export const kimaiRecordSchema = z
  .object({
    destination: z.string().regex(/^[a-f0-9]{64}$/),
    baseUrl: z.string().transform(kimaiBaseUrl),
    userId: positiveId,
    timezone: zone,
    taskId: z.string().min(1).max(200),
    sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
    updatedAt: z.string().datetime(),
    pieces: z
      .array(
        z
          .object({
            payload: z
              .object({
                project: positiveId,
                activity: positiveId,
                begin: z.string(),
                end: z.string(),
                description: z.string().max(10000),
                billable: z.boolean(),
              })
              .strict(),
            state: z.enum(['pending', 'sent', 'failed', 'uncertain']),
            remoteId: positiveId.optional(),
            error: z.string().max(1000).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
export const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const kimaiCredentialScope = (config: KimaiConfig) =>
  digest([config.baseUrl, config.version, config.auth, config.username]);
export const kimaiDestination = (baseUrl: string, userId: number) => digest([baseUrl, userId]);
export const taskExportHash = (t: Task) =>
  digest([
    t.id,
    t.projectId,
    t.summary,
    t.category,
    t.dates,
    t.workDate,
    hours(t),
    t.status,
    t.excluded,
    t.replaces,
  ]);
const marker = (taskId: string, index: number) => `[transformable-task:${taskId}:${index}]`;
const exportDescription = (description: string) =>
  description.replace(
    /\n\nEstimated effort reviewed for export\. \[transformable-task:[^:\]\r\n]+:\d+\]$/,
    '',
  );
function cleanUnsentDescriptions(record: KimaiExportRecord) {
  for (const piece of record.pieces)
    if (piece.state === 'pending' || piece.state === 'failed')
      piece.payload.description = exportDescription(piece.payload.description);
}
class ApiError extends Error {
  constructor(
    message: string,
    public rejected = false,
  ) {
    super(message);
  }
}

export class KimaiClient {
  constructor(
    public config: KimaiConfig,
    private token: string,
    private fetcher: typeof fetch = fetch,
  ) {
    this.config = kimaiConfigSchema.parse(config);
    if (!token || /[\r\n]/.test(token)) throw new Error('Save a valid Kimai API credential first.');
  }
  async request(path: string, payload?: KimaiPayload): Promise<unknown> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.config.auth === 'bearer') headers.Authorization = `Bearer ${this.token}`;
    else {
      headers['X-AUTH-USER'] = this.config.username;
      headers['X-AUTH-TOKEN'] = this.token;
    }
    if (payload) headers['Content-Type'] = 'application/json';
    let response: Response;
    try {
      response = await this.fetcher(`${this.config.baseUrl}/api/${path}`, {
        method: payload ? 'POST' : 'GET',
        headers,
        body: payload ? JSON.stringify(payload) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw new ApiError(
        'Kimai could not be reached. Check its URL, TLS certificate, and network connection.',
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ApiError(
        response.status === 401
          ? 'Kimai rejected the API credential (401).'
          : response.status === 403
            ? 'Kimai denied this operation (403). Check the user permissions.'
            : `Kimai returned HTTP ${response.status}. Check the instance API documentation and timesheet rules.`,
        [400, 401, 403, 404, 405, 409, 422, 429].includes(response.status),
      );
    }
    const reader = response.body?.getReader();
    if (!reader) throw new ApiError('Kimai returned an empty response.');
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.length;
        if (bytes > 8 * 1024 * 1024) {
          await reader.cancel();
          throw new Error();
        }
        chunks.push(chunk.value);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new ApiError(
        'Kimai returned invalid or oversized JSON. An upload may still have succeeded.',
      );
    }
  }
  async collection(path: string, paginated = false): Promise<Record<string, any>[]> {
    const result: Record<string, any>[] = [];
    for (let page = 1; page <= 1000; page++) {
      const data = await this.request(
        path + (paginated ? `${path.includes('?') ? '&' : '?'}page=${page}&size=100` : ''),
      );
      if (
        !Array.isArray(data) ||
        data.some((v) => !v || typeof v !== 'object' || !Number.isInteger(v.id) || v.id < 1)
      )
        throw new Error('Kimai returned an invalid collection.');
      result.push(...data);
      if (!paginated || data.length < 100) return result;
    }
    throw new Error('Kimai pagination exceeded the safety limit. Narrow the selection.');
  }
  async account(): Promise<Omit<KimaiAccount, 'destination'>> {
    const data = (await this.request('users/me')) as any;
    const id = positiveId.parse(data?.id);
    const timezone =
      data?.preferences?.find?.((p: any) => p.name === 'timezone')?.value ?? data?.timezone;
    if (!zone.safeParse(timezone).success)
      throw new Error(
        'Kimai did not return the user timezone. Set the timezone in your Kimai profile.',
      );
    return { id, timezone, name: String(data.alias || data.username || `User ${id}`) };
  }
  async find(
    taskId: string,
    index: number,
    payload: KimaiPayload,
    timezone: string,
    userId: number,
  ) {
    const tag = marker(taskId, index);
    // Keep finding older marked exports, and recover new entries by their reviewed values.
    const results = await Promise.all(
      [...new Set([taskId, exportDescription(payload.description)])].map((term) =>
        this.collection(`timesheets?term=${encodeURIComponent(term)}`, true),
      ),
    );
    const data = [...new Map(results.flat().map((v) => [v.id, v])).values()];
    return data.filter((v) => {
      if (typeof v.description !== 'string') return false;
      if (v.description.includes(tag)) return true;
      // A changed duration or billable flag must still block an automatic retry.
      return matchesRemote(v, payload, timezone, userId, false);
    });
  }
}

function catalog(data: Record<string, any>[], parent?: string): KimaiCatalogItem[] {
  return data
    .filter((v) => v.visible !== false)
    .map((v) => ({
      id: v.id,
      name: String(v.name),
      ...(parent
        ? { parent: typeof v[parent] === 'object' ? v[parent]?.id : v[parent] || undefined }
        : {}),
    }));
}
export function allocationPayload(
  a: KimaiAllocation,
  mapping: KimaiMapping,
  t: Task,
  timezone: string,
  _index: number,
): KimaiPayload {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(a.begin))
    throw new Error('Choose a work date and start time for every entry.');
  const begin = Temporal.PlainDateTime.from(a.begin).toZonedDateTime(timezone, {
    disambiguation: 'reject',
  });
  const seconds = Math.round(a.hours * 3600);
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 24 * 3600)
    throw new Error(
      'Each entry must have a duration greater than zero and no more than 24 hours. Add entries to allocate longer tasks.',
    );
  const end = begin.add({ seconds });
  // Kimai cannot represent ambiguous local times with an offset. Reject both ends of a DST fold.
  end.toPlainDateTime().toZonedDateTime(timezone, { disambiguation: 'reject' });
  return {
    project: mapping.project,
    activity: mapping.categories?.[t.category] ?? mapping.activity,
    begin: begin.toPlainDateTime().toString({ smallestUnit: 'second' }),
    end: end.toPlainDateTime().toString({ smallestUnit: 'second' }),
    billable: a.billable,
    description: t.summary,
  };
}
function remoteWallTime(value: string, timezone: string) {
  try {
    return Temporal.Instant.from(value)
      .toZonedDateTimeISO(timezone)
      .toPlainDateTime()
      .toString({ smallestUnit: 'second' });
  } catch {
    return '';
  }
}
function matchesRemote(
  remote: any,
  payload: KimaiPayload,
  timezone: string,
  userId: number,
  completed = true,
) {
  try {
    const foreignId = (v: any) => (typeof v === 'object' ? v?.id : v);
    return (
      Number.isInteger(remote.id) &&
      remote.id > 0 &&
      foreignId(remote.project) === payload.project &&
      foreignId(remote.activity) === payload.activity &&
      foreignId(remote.user) === userId &&
      typeof remote.description === 'string' &&
      exportDescription(remote.description) === exportDescription(payload.description) &&
      remoteWallTime(remote.begin, timezone) === payload.begin &&
      (!completed ||
        (remote.billable === payload.billable &&
          remoteWallTime(remote.end, timezone) === payload.end))
    );
  } catch {
    return false;
  }
}

export class KimaiService {
  private connection?: { client: KimaiClient; account: KimaiAccount; signature: string };
  private catalogs = {
    customers: [] as KimaiCatalogItem[],
    projects: [] as KimaiCatalogItem[],
    activities: [] as KimaiCatalogItem[],
  };
  private preview?: { value: KimaiPreview; createdAt: number; signature: string };
  private busy = false;
  constructor(
    private store: Store,
    private fetcher: typeof fetch = fetch,
  ) {}
  config(): KimaiConfig {
    return this.store.getSetting('kimaiConfig', {
      baseUrl: '',
      version: 'v2',
      auth: 'bearer',
      username: '',
    });
  }
  snapshot(): KimaiSnapshot {
    const account = this.connection?.account;
    const history = this.store
      .kimaiExports()
      .filter(
        (r) =>
          r.baseUrl === this.config().baseUrl &&
          (!account || r.destination === account.destination),
      );
    const tasks = new Map(this.store.tasks().map((t) => [t.id, t]));
    return {
      config: this.config(),
      account,
      ...this.catalogs,
      mappings: account ? this.store.getSetting(`kimaiMappings:${account.destination}`, []) : [],
      history,
      changedTaskIds: history
        .filter(
          (r) => !tasks.has(r.taskId) || taskExportHash(tasks.get(r.taskId)!) !== r.sourceHash,
        )
        .map((r) => r.taskId),
    };
  }
  private assertIdle() {
    if (this.busy) throw new Error('Wait for the Kimai operation to finish.');
  }
  saveConfig(input: unknown) {
    this.assertIdle();
    this.store.setSetting('kimaiConfig', kimaiConfigSchema.parse(input));
    this.invalidate();
  }
  invalidate() {
    this.assertIdle();
    this.connection = undefined;
    this.preview = undefined;
    this.catalogs = { customers: [], projects: [], activities: [] };
  }
  private signature(token: string) {
    return digest([this.config(), token]);
  }
  private connected(token: string) {
    if (!this.connection || this.connection.signature !== this.signature(token))
      throw new Error('Test the Kimai connection first.');
    return this.connection;
  }
  async connect(token: string) {
    this.assertIdle();
    this.invalidate();
    this.busy = true;
    try {
      const client = new KimaiClient(kimaiConfigSchema.parse(this.config()), token, this.fetcher);
      const user = await client.account();
      const [customers, projects, activities] = await Promise.all([
        client.collection('customers?visible=1'),
        client.collection('projects?visible=1'),
        client.collection('activities?visible=1'),
      ]);
      this.catalogs = {
        customers: catalog(customers),
        projects: catalog(projects, 'customer'),
        activities: catalog(activities, 'project'),
      };
      this.connection = {
        client,
        account: { ...user, destination: kimaiDestination(client.config.baseUrl, user.id) },
        signature: this.signature(token),
      };
    } finally {
      this.busy = false;
    }
  }
  saveMappings(input: unknown) {
    this.assertIdle();
    const account = this.connection?.account;
    if (!account) throw new Error('Test the Kimai connection first.');
    const mappings = kimaiMappingsSchema.parse(input);
    for (const m of mappings) {
      this.store.project(m.projectId);
      this.validateMapping(m);
    }
    this.store.setSetting(`kimaiMappings:${account.destination}`, mappings);
    this.preview = undefined;
  }
  private validateMapping(m: KimaiMapping) {
    if (!this.catalogs.projects.some((p) => p.id === m.project))
      throw new Error(
        'The mapped Kimai project is unavailable. Refresh the connection and mapping.',
      );
    for (const activity of [m.activity, ...Object.values(m.categories ?? {})]) {
      if (
        !this.catalogs.activities.some(
          (a) => a.id === activity && (!a.parent || a.parent === m.project),
        )
      )
        throw new Error('The mapped activity is unavailable for this Kimai project.');
    }
  }
  private hasExportedRelative(task: Task, history: KimaiExportRecord[]) {
    const tasks = new Map(this.store.tasks().map((t) => [t.id, t]));
    const ancestors = (id: string) => {
      const seen = new Set<string>(),
        todo = [...(tasks.get(id)?.replaces ?? [])];
      while (todo.length) {
        const parent = todo.pop()!;
        if (seen.has(parent)) continue;
        seen.add(parent);
        todo.push(...(tasks.get(parent)?.replaces ?? []));
      }
      return seen;
    };
    const parents = ancestors(task.id);
    return history.some(
      (r) => r.taskId !== task.id && (parents.has(r.taskId) || ancestors(r.taskId).has(task.id)),
    );
  }
  makePreview(scopeInput: unknown, allocationsInput: unknown, token: string): KimaiPreview {
    this.assertIdle();
    const { account, signature } = this.connected(token);
    const scope = z
      .object({
        reportId: z.string().min(1).optional(),
        taskIds: z.array(z.string().min(1)).max(50000).optional(),
      })
      .strict()
      .parse(scopeInput);
    const allocations = z
      .array(
        z
          .object({
            taskId: z.string(),
            begin: z.string().max(30),
            hours: z.number().min(0).max(10000),
            billable: z.boolean(),
          })
          .strict(),
      )
      .max(2000)
      .optional()
      .parse(allocationsInput);
    const source = selectScope(this.store, scope).tasks;
    const tasks = source.filter((t) => !t.excluded && t.status === 'approved');
    if (tasks.length > 500) throw new Error('Export at most 500 approved tasks at a time.');
    const state = this.snapshot();
    const destinationLabel = (payload?: KimaiPayload) => {
      if (!payload) return 'Project mapping required';
      const project = state.projects.find((p) => p.id === payload.project);
      return [
        state.customers.find((c) => c.id === project?.parent)?.name,
        project?.name ?? `Project #${payload.project}`,
        state.activities.find((a) => a.id === payload.activity)?.name ??
          `Activity #${payload.activity}`,
      ]
        .filter(Boolean)
        .join(' / ');
    };
    const history = this.store.kimaiExports().filter((r) => r.destination === account.destination);
    const rows = tasks.map((t) => {
      const existing = history.find((r) => r.taskId === t.id);
      const dates = [...new Set(t.dates.map((d) => localDate(d, account.timezone)))].sort();
      const selected: KimaiAllocation[] = allocations
        ? allocations.filter((a) => a.taskId === t.id)
        : [
            {
              taskId: t.id,
              begin: t.workDate
                ? `${t.workDate}T09:00`
                : dates.length === 1
                  ? `${dates[0]}T09:00`
                  : '',
              hours: hours(t),
              billable: false,
            },
          ];
      const row = {
        taskId: t.id,
        summary: t.summary,
        projectName: t.projectName,
        estimatedHours: hours(t),
        dates,
        allocations: selected,
        payloads: [] as KimaiPayload[],
        sourceHash: taskExportHash(t),
        destinationLabel: '',
        existing,
        error: undefined as string | undefined,
      };
      if (existing) {
        cleanUnsentDescriptions(existing);
        row.payloads = existing.pieces.map((p) => p.payload);
        row.destinationLabel = destinationLabel(row.payloads[0]);
        if (existing.sourceHash !== row.sourceHash)
          row.error =
            'Changed since export. Review the existing Kimai entries before making further changes.';
        const current = this.store.task(t.id);
        if (taskExportHash(current) !== row.sourceHash)
          row.error =
            'This snapshot differs from the current task. Export the current approved ledger or create a report revision.';
        if (existing.timezone !== account.timezone)
          row.error =
            'The Kimai timezone changed since this export. Review the existing entries in Kimai.';
        return row;
      }
      try {
        const current = this.store.task(t.id);
        if (
          current.excluded ||
          current.status !== 'approved' ||
          taskExportHash(current) !== row.sourceHash
        )
          throw new Error(
            'This snapshot differs from the current approved task. Create a report revision or export the ledger.',
          );
        if (this.hasExportedRelative(current, history))
          throw new Error(
            'This task replaces work already exported to Kimai. Review its existing entries first.',
          );
        const m = state.mappings.find((m) => m.projectId === t.projectId);
        if (!m) throw new Error('Map this project in Settings → Kimai first.');
        this.validateMapping(m);
        if (!selected.length || selected.length > 100)
          throw new Error('Allocate between 1 and 100 entries per task.');
        row.payloads = selected.map((a, index) =>
          allocationPayload(a, m, t, account.timezone, index),
        );
        row.destinationLabel = destinationLabel(row.payloads[0]);
      } catch (e) {
        row.error =
          e instanceof RangeError
            ? 'This local time is invalid or ambiguous. Choose a time outside the daylight-saving transition.'
            : (e as Error).message;
      }
      return row;
    });
    const ready =
      rows.some(
        (r) =>
          !r.error &&
          (!r.existing ||
            r.existing.pieces.some((p) => p.state === 'pending' || p.state === 'failed')),
      ) && rows.every((r) => !r.error || !!r.existing);
    const value = {
      id: randomUUID(),
      scope,
      destination: account.destination,
      timezone: account.timezone,
      baseUrl: this.config().baseUrl,
      accountName: account.name,
      rows,
      skipped: source.length - tasks.length,
      ready,
    };
    this.preview = { value: structuredClone(value), createdAt: Date.now(), signature };
    return value;
  }
  private async freshAccount(token: string) {
    const connection = this.connected(token);
    const user = await connection.client.account();
    if (user.id !== connection.account.id || user.timezone !== connection.account.timezone)
      throw new Error(
        'The Kimai account or timezone changed. Test the connection and preview again.',
      );
    return connection;
  }
  private async lease<T>(fn: () => Promise<T>): Promise<T> {
    this.assertIdle();
    this.busy = true;
    const owner = randomUUID();
    try {
      this.store.transaction(() => {
        const lease = this.store.getSetting('kimaiExportLease', { owner: '', until: 0 });
        if (lease.until > Date.now()) throw new Error('Another Kimai export is running.');
        this.store.setSetting('kimaiExportLease', { owner, until: Date.now() + 120000 });
      });
      this.leaseOwner = owner;
      return await fn();
    } finally {
      if (this.store.getSetting('kimaiExportLease', { owner: '' }).owner === owner)
        this.store.setSetting('kimaiExportLease', { owner: '', until: 0 });
      this.leaseOwner = '';
      this.busy = false;
    }
  }
  private leaseOwner = '';
  private heartbeat() {
    this.store.transaction(() => {
      if (this.store.getSetting('kimaiExportLease', { owner: '' }).owner !== this.leaseOwner)
        throw new Error('Kimai export lease was lost. Preview again.');
      this.store.setSetting('kimaiExportLease', {
        owner: this.leaseOwner,
        until: Date.now() + 120000,
      });
    });
  }
  async send(previewId: string, token: string) {
    return this.lease(async () => {
      const preview = this.preview;
      if (
        !preview ||
        preview.value.id !== previewId ||
        Date.now() - preview.createdAt > 15 * 60000 ||
        preview.signature !== this.signature(token) ||
        !preview.value.ready
      )
        throw new Error('Create a fresh, valid Kimai preview first.');
      this.preview = undefined;
      const { client, account } = await this.freshAccount(token);
      // Revalidate the entire selection before the first remote write.
      for (const row of preview.value.rows) {
        if (row.error || row.existing?.pieces.every((p) => p.state === 'sent')) continue;
        const task = this.store.task(row.taskId);
        if (taskExportHash(task) !== row.sourceHash || task.status !== 'approved' || task.excluded)
          throw new Error('A task changed after preview. Preview the export again.');
      }
      for (const row of preview.value.rows) {
        if (row.error) continue;
        this.heartbeat();
        let record = this.store
          .kimaiExports()
          .find((r) => r.destination === account.destination && r.taskId === row.taskId);
        if (!record) {
          record = {
            destination: account.destination,
            baseUrl: client.config.baseUrl,
            userId: account.id,
            timezone: account.timezone,
            taskId: row.taskId,
            sourceHash: row.sourceHash,
            pieces: row.payloads.map((payload) => ({ payload, state: 'pending' })),
            updatedAt: new Date().toISOString(),
          };
          this.store.saveKimaiExport(record);
        }
        for (const [index, piece] of record.pieces.entries()) {
          if (piece.state === 'sent' || piece.state === 'uncertain') continue;
          cleanUnsentDescriptions(record);
          this.heartbeat();
          try {
            const found = await client.find(
              record.taskId,
              index,
              piece.payload,
              account.timezone,
              account.id,
            );
            this.heartbeat();
            if (found.length) {
              if (
                found.length === 1 &&
                matchesRemote(found[0], piece.payload, account.timezone, account.id)
              ) {
                piece.state = 'sent';
                piece.remoteId = found[0].id;
                piece.error = undefined;
              } else {
                piece.state = 'uncertain';
                piece.error =
                  'Kimai has matching entries with different or duplicate values. Review the remote entries.';
              }
              this.store.saveKimaiExport(record);
              continue;
            }
          } catch (e) {
            piece.error = (e as Error).message;
            this.store.saveKimaiExport(record);
            continue;
          }
          if (taskExportHash(this.store.task(row.taskId)) !== record.sourceHash)
            throw new Error(
              'A task changed during export. Review the export history and preview again.',
            );
          this.heartbeat();
          // Persist uncertainty BEFORE POST so crashes never trigger an automatic repeat.
          piece.state = 'uncertain';
          piece.error = 'Upload interrupted or not yet reconciled. Check Kimai before retrying.';
          this.store.saveKimaiExport(record);
          try {
            const remote = (await client.request('timesheets', piece.payload)) as any;
            if (!matchesRemote(remote, piece.payload, account.timezone, account.id))
              throw new ApiError(
                'Kimai did not confirm the exact entry. Check for rounding, tracking-mode restrictions, or validation errors.',
              );
            piece.state = 'sent';
            piece.remoteId = remote.id;
            piece.error = undefined;
          } catch (e) {
            piece.state = e instanceof ApiError && e.rejected ? 'failed' : 'uncertain';
            piece.error = (e as Error).message;
          }
          this.store.saveKimaiExport(record);
        }
      }
      const history = this.store
        .kimaiExports()
        .filter(
          (r) =>
            r.destination === account.destination &&
            preview.value.rows.some((row) => row.taskId === r.taskId),
        );
      const sent = history.flatMap((r) => r.pieces).filter((p) => p.state === 'sent').length;
      const attention = history.flatMap((r) => r.pieces).filter((p) => p.state !== 'sent').length;
      return `${sent} Kimai entries confirmed. ${attention} need attention. Open Settings → Kimai for export history.`;
    });
  }
  async reconcile(taskId: string, confirmMissing: boolean, token: string) {
    return this.lease(async () => {
      const { client, account } = await this.freshAccount(token);
      const record = this.store
        .kimaiExports()
        .find((r) => r.destination === account.destination && r.taskId === taskId);
      if (!record) throw new Error('No Kimai export found for this task.');
      for (const [index, piece] of record.pieces.entries()) {
        this.heartbeat();
        const found = await client.find(taskId, index, piece.payload, record.timezone, account.id);
        if (
          found.length === 1 &&
          matchesRemote(found[0], piece.payload, record.timezone, account.id)
        ) {
          piece.state = 'sent';
          piece.remoteId = found[0].id;
          piece.error = undefined;
        } else if (!found.length && confirmMissing && piece.state !== 'sent') {
          piece.state = 'failed';
          piece.error =
            'You confirmed this entry is absent. Preview again to retry the saved entry.';
        } else {
          piece.state = 'uncertain';
          piece.error = found.length
            ? 'Matching entries found, but values differ or duplicates exist. Review Kimai.'
            : 'No matching entry found. Verify Kimai manually before confirming the entry is absent.';
        }
        this.store.saveKimaiExport(record);
      }
      this.preview = undefined;
      return record.pieces.every((p) => p.state === 'sent')
        ? 'Kimai entries confirmed.'
        : 'Reconciliation finished. Review the entry status before retrying.';
    });
  }
  async discardDraft(taskId: string, token: string) {
    return this.lease(async () => {
      const { client, account } = await this.freshAccount(token);
      const record = this.store
        .kimaiExports()
        .find((r) => r.destination === account.destination && r.taskId === taskId);
      if (
        !record ||
        record.pieces.some((p) => p.remoteId || !['failed', 'pending'].includes(p.state))
      )
        throw new Error(
          'Only an unsent or rejected draft can be discarded. Reconcile uncertain entries first.',
        );
      for (const [index, piece] of record.pieces.entries()) {
        this.heartbeat();
        if ((await client.find(taskId, index, piece.payload, record.timezone, account.id)).length)
          throw new Error(
            'Kimai contains a matching entry. Reconcile the entry before changing the draft.',
          );
      }
      this.heartbeat();
      this.store.db
        .prepare('DELETE FROM kimai_exports WHERE destination=? AND task_id=?')
        .run(account.destination, taskId);
      this.preview = undefined;
      return 'Unsent draft discarded. Correct the mapping or task, then create a new reviewed export.';
    });
  }
}
