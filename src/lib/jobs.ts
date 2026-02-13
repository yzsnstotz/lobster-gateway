import initSqlJs from 'sql.js';
import { nanoid } from 'nanoid';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

const DATA_DIR = join(process.cwd(), 'data');
const DB_PATH = join(DATA_DIR, 'jobs.sqlite');

let db: import('sql.js').Database | null = null;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS jobs (
    job_id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'done', 'failed')),
    provider TEXT NOT NULL,
    action TEXT NOT NULL,
    req_key TEXT NOT NULL,
    prompt TEXT NOT NULL,
    frames INTEGER NOT NULL,
    seed INTEGER NOT NULL,
    image_urls_json TEXT NOT NULL,
    submitted_at INTEGER NULL,
    provider_task_id TEXT NULL,
    video_url TEXT NULL,
    video_local_path TEXT NULL,
    completed_at INTEGER NULL,
    last_error_code TEXT NULL,
    last_error_message TEXT NULL,
    job_notes TEXT NULL,
    logs_json TEXT DEFAULT '[]',
    next_poll_at INTEGER DEFAULT 0,
    poll_attempts INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    archived_at INTEGER NULL,
    hidden_from_recent INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_status_next_poll ON jobs(status, next_poll_at);
  CREATE INDEX IF NOT EXISTS idx_created_at ON jobs(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_completed_at ON jobs(completed_at DESC);
  CREATE INDEX IF NOT EXISTS idx_archived ON jobs(archived, archived_at DESC);
  CREATE INDEX IF NOT EXISTS idx_hidden_from_recent ON jobs(hidden_from_recent);
`;

/** Persist in-memory DB to file (call after every write) */
function persist(): void {
  if (!db) return;
  const data = db.export();
  if (!existsSync(DATA_DIR)) {
    mkdirSync(DATA_DIR, { recursive: true });
  }
  writeFileSync(DB_PATH, Buffer.from(data));
}

/**
 * Initialize DB (async). Call once at server startup before using any job functions.
 */
export async function initDb(): Promise<void> {
  if (db) return;
  const SQL = await initSqlJs();
  if (existsSync(DB_PATH)) {
    const buffer = readFileSync(DB_PATH);
    db = new SQL.Database(buffer);
    ensureMigrations();
  } else {
    if (!existsSync(DATA_DIR)) {
      mkdirSync(DATA_DIR, { recursive: true });
    }
    db = new SQL.Database();
    db.run(SCHEMA);
    persist();
  }
}

/** Add missing columns (migration for existing DBs) */
function ensureMigrations(): void {
  if (!db) return;
  const info = db.exec("PRAGMA table_info(jobs)");
  if (info.length === 0) return;
  const columns = (info[0].values as (string | number | null)[][]).map((r) => String(r[1]));
  const add = (col: string, sql: string) => {
    if (!columns.includes(col)) {
      db!.run(sql);
      persist();
    }
  };
  add('submitted_at', 'ALTER TABLE jobs ADD COLUMN submitted_at INTEGER NULL');
  add('video_local_path', 'ALTER TABLE jobs ADD COLUMN video_local_path TEXT NULL');
  add('completed_at', 'ALTER TABLE jobs ADD COLUMN completed_at INTEGER NULL');
  add('job_notes', 'ALTER TABLE jobs ADD COLUMN job_notes TEXT NULL');
  add('archived', 'ALTER TABLE jobs ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
  add('archived_at', 'ALTER TABLE jobs ADD COLUMN archived_at INTEGER NULL');
  add('hidden_from_recent', 'ALTER TABLE jobs ADD COLUMN hidden_from_recent INTEGER NOT NULL DEFAULT 0');
}

function getDb(): import('sql.js').Database {
  if (!db) throw new Error('Database not initialized. Call initDb() at startup.');
  return db;
}

/** Convert sql.js row array to Job object (columns from schema order) */
function rowToJob(columns: string[], values: (string | number | null)[]): Job {
  const o: Record<string, unknown> = {};
  columns.forEach((c, i) => { o[c] = values[i]; });
  return {
    job_id: o.job_id as string,
    created_at: o.created_at as number,
    status: o.status as Job['status'],
    provider: o.provider as string,
    action: o.action as string,
    req_key: o.req_key as string,
    prompt: o.prompt as string,
    frames: o.frames as number,
    seed: o.seed as number,
    image_urls_json: (o.image_urls_json as string) ?? '[]',
    submitted_at: (o.submitted_at as number | null) ?? null,
    provider_task_id: (o.provider_task_id as string | null) ?? null,
    video_url: (o.video_url as string | null) ?? null,
    video_local_path: (o.video_local_path as string | null) ?? null,
    completed_at: (o.completed_at as number | null) ?? null,
    last_error_code: (o.last_error_code as string | null) ?? null,
    last_error_message: (o.last_error_message as string | null) ?? null,
    job_notes: (o.job_notes as string | null) ?? null,
    logs_json: (o.logs_json as string) ?? '[]',
    next_poll_at: (o.next_poll_at as number) ?? 0,
    poll_attempts: (o.poll_attempts as number) ?? 0,
    archived: (o.archived as number) ?? 0,
    archived_at: (o.archived_at as number | null) ?? null,
    hidden_from_recent: (o.hidden_from_recent as number) ?? 0,
  };
}

export interface CreateJobParams {
  provider: string;
  action: string;
  req_key: string;
  prompt: string;
  frames: number;
  seed: number;
  image_urls: string[];
}

export interface Job {
  job_id: string;
  created_at: number;
  status: 'queued' | 'running' | 'done' | 'failed';
  provider: string;
  action: string;
  req_key: string;
  prompt: string;
  frames: number;
  seed: number;
  image_urls_json: string;
  submitted_at: number | null;
  provider_task_id: string | null;
  video_url: string | null;
  video_local_path: string | null;
  completed_at: number | null;
  last_error_code: string | null;
  last_error_message: string | null;
  job_notes: string | null;
  logs_json: string;
  next_poll_at: number;
  poll_attempts: number;
  archived: number;
  archived_at: number | null;
  hidden_from_recent: number;
}

export function createJob(params: CreateJobParams): string {
  const jobId = `job_${nanoid()}`;
  const now = Date.now();
  getDb().run(
    `INSERT INTO jobs (job_id, created_at, status, provider, action, req_key, prompt, frames, seed, image_urls_json, next_poll_at)
     VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [jobId, now, params.provider, params.action, params.req_key, params.prompt, params.frames, params.seed, JSON.stringify(params.image_urls), now]
  );
  persist();
  return jobId;
}

/**
 * Atomically claim a queued job for submit. Only one caller can succeed per job.
 * Returns true iff the job was updated (status -> running, submitted_at, next_poll_at set).
 */
export function claimForSubmit(jobId: string): boolean {
  const now = Date.now();
  getDb().run(
    `UPDATE jobs SET status = 'running', submitted_at = ?, next_poll_at = ?, poll_attempts = 0
     WHERE job_id = ? AND status = 'queued' AND (provider_task_id IS NULL OR provider_task_id = '')`,
    [now, now + 3000, jobId]
  );
  const res = getDb().exec('SELECT changes() AS c');
  const changed = res.length > 0 && res[0].values.length > 0 && Number(res[0].values[0][0]) === 1;
  persist();
  return changed;
}

/**
 * Set provider task_id after successful Submit. Clears error fields and keeps status=running.
 */
export function setProviderTaskId(jobId: string, taskId: string): void {
  getDb().run(
    `UPDATE jobs SET provider_task_id = ?, status = 'running', last_error_code = NULL, last_error_message = NULL WHERE job_id = ?`,
    [taskId, jobId]
  );
  persist();
}

/**
 * Requeue job after submit failure (e.g. fetch failed). Job can be claimed again after next_poll_at.
 */
export function requeueJob(jobId: string, nextPollAtMs: number): void {
  getDb().run(
    `UPDATE jobs SET status = 'queued', next_poll_at = ?, submitted_at = NULL, last_error_code = NULL, last_error_message = NULL WHERE job_id = ?`,
    [nextPollAtMs, jobId]
  );
  persist();
}

export function getJob(jobId: string): Job | null {
  const stmt = getDb().prepare('SELECT * FROM jobs WHERE job_id = ?');
  stmt.bind([jobId]);
  if (stmt.step()) {
    const row = stmt.getAsObject();
    stmt.free();
    return rowToJob(Object.keys(row) as string[], Object.values(row) as (string | number | null)[]);
  }
  stmt.free();
  return null;
}

export function updateJobStatus(
  jobId: string,
  status: 'queued' | 'running' | 'done' | 'failed',
  providerTaskId?: string
): void {
  if (providerTaskId !== undefined) {
    getDb().run('UPDATE jobs SET status = ?, provider_task_id = ? WHERE job_id = ?', [status, providerTaskId, jobId]);
  } else {
    getDb().run('UPDATE jobs SET status = ? WHERE job_id = ?', [status, jobId]);
  }
  persist();
}

export function updateJobResult(jobId: string, videoUrl: string, videoLocalPath?: string | null): void {
  const now = Date.now();
  if (videoLocalPath != null) {
    getDb().run(
      'UPDATE jobs SET status = ?, video_url = ?, video_local_path = ?, completed_at = ? WHERE job_id = ?',
      ['done', videoUrl, videoLocalPath, now, jobId]
    );
  } else {
    getDb().run(
      'UPDATE jobs SET status = ?, video_url = ?, completed_at = ? WHERE job_id = ?',
      ['done', videoUrl, now, jobId]
    );
  }
  persist();
}

/** Set only video_local_path (e.g. after manual download). */
export function updateJobVideoLocalPath(jobId: string, localPath: string): void {
  getDb().run('UPDATE jobs SET video_local_path = ? WHERE job_id = ?', [localPath, jobId]);
  persist();
}

/**
 * Force a job to done (e.g. fix state when provider_task_id was never saved but task actually succeeded).
 */
export function forceJobToDone(
  jobId: string,
  providerTaskId: string,
  videoUrl: string,
  videoLocalPath?: string | null
): void {
  const now = Date.now();
  if (videoLocalPath != null) {
    getDb().run(
      `UPDATE jobs SET status = 'done', provider_task_id = ?, video_url = ?, video_local_path = ?, completed_at = ?, last_error_code = NULL, last_error_message = NULL WHERE job_id = ?`,
      [providerTaskId, videoUrl, videoLocalPath, now, jobId]
    );
  } else {
    getDb().run(
      `UPDATE jobs SET status = 'done', provider_task_id = ?, video_url = ?, completed_at = ?, last_error_code = NULL, last_error_message = NULL WHERE job_id = ?`,
      [providerTaskId, videoUrl, now, jobId]
    );
  }
  persist();
}

/** Jobs that have provider_task_id and are running or failed — for status refresh. */
export function getJobsToRefreshStatus(): Job[] {
  const results = getDb().exec(
    `SELECT * FROM jobs WHERE provider_task_id IS NOT NULL AND status IN ('running', 'failed') ORDER BY created_at DESC`
  );
  if (results.length === 0) return [];
  const { columns, values } = results[0];
  return values.map((row: (string | number | null)[]) => rowToJob(columns, row));
}

export function deleteJob(jobId: string): boolean {
  getDb().run('DELETE FROM jobs WHERE job_id = ?', [jobId]);
  const res = getDb().exec('SELECT changes() AS c');
  const deleted = res.length > 0 && res[0].values.length > 0 && Number(res[0].values[0][0]) === 1;
  persist();
  return deleted;
}

export function updateJobNotes(jobId: string, notes: string): void {
  getDb().run('UPDATE jobs SET job_notes = ? WHERE job_id = ?', [notes, jobId]);
  persist();
}

/** Completed but not archived (shown in Completed Jobs tab). */
export function listCompletedJobs(limit: number = 50): Job[] {
  const results = getDb().exec(
    "SELECT * FROM jobs WHERE status = 'done' AND (archived = 0 OR archived IS NULL) ORDER BY COALESCE(completed_at, created_at) DESC LIMIT ?",
    [limit]
  );
  if (results.length === 0) return [];
  const { columns, values } = results[0];
  return values.map((row: (string | number | null)[]) => rowToJob(columns, row));
}

/** Archived done jobs (shown in Archive tab). */
export function listArchivedJobs(limit: number = 100): Job[] {
  const results = getDb().exec(
    "SELECT * FROM jobs WHERE status = 'done' AND archived = 1 ORDER BY COALESCE(archived_at, completed_at, created_at) DESC LIMIT ?",
    [limit]
  );
  if (results.length === 0) return [];
  const { columns, values } = results[0];
  return values.map((row: (string | number | null)[]) => rowToJob(columns, row));
}

export function archiveJob(jobId: string): boolean {
  const job = getJob(jobId);
  if (!job || job.status !== 'done') return false;
  const now = Date.now();
  getDb().run('UPDATE jobs SET archived = 1, archived_at = ? WHERE job_id = ?', [now, jobId]);
  persist();
  return true;
}

export function unarchiveJob(jobId: string): boolean {
  getDb().run('UPDATE jobs SET archived = 0, archived_at = NULL WHERE job_id = ?', [jobId]);
  const res = getDb().exec('SELECT changes() AS c');
  const ok = res.length > 0 && res[0].values.length > 0 && Number(res[0].values[0][0]) === 1;
  persist();
  return ok;
}

export function updateJobError(jobId: string, errorCode: string, errorMessage: string): void {
  getDb().run(
    'UPDATE jobs SET status = ?, last_error_code = ?, last_error_message = ? WHERE job_id = ?',
    ['failed', errorCode, errorMessage, jobId]
  );
  persist();
}

export function appendLog(jobId: string, logEntry: string): void {
  const job = getJob(jobId);
  if (!job) return;
  const logs = JSON.parse(job.logs_json || '[]');
  const sanitized = logEntry.length > 1000 ? logEntry.substring(0, 1000) + '...' : logEntry;
  logs.push({ timestamp: Date.now(), message: sanitized });
  getDb().run('UPDATE jobs SET logs_json = ? WHERE job_id = ?', [JSON.stringify(logs), jobId]);
  persist();
}

/** Recent jobs (excludes hidden and archived so list stays focused). */
export function listJobs(limit: number = 20): Job[] {
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 500);
  const results = getDb().exec(
    `SELECT * FROM jobs WHERE COALESCE(hidden_from_recent, 0) = 0 AND COALESCE(archived, 0) = 0 ORDER BY created_at DESC LIMIT ${safeLimit}`
  );
  if (results.length === 0) return [];
  const { columns, values } = results[0];
  return values.map((row: (string | number | null)[]) => rowToJob(columns, row));
}

/** Remove job from Recent list only; it stays in Completed Jobs and DB. */
export function hideFromRecent(jobId: string): boolean {
  getDb().run('UPDATE jobs SET hidden_from_recent = 1 WHERE job_id = ?', [jobId]);
  const res = getDb().exec('SELECT changes() AS c');
  const ok = res.length > 0 && res[0].values.length > 0 && Number(res[0].values[0][0]) === 1;
  persist();
  return ok;
}

export function countRunningJobs(): number {
  const results = getDb().exec('SELECT COUNT(*) as count FROM jobs WHERE status = ?', ['running']);
  if (results.length === 0 || results[0].values.length === 0) return 0;
  return (results[0].values[0][0] as number) ?? 0;
}

export function getJobsDueForPoll(limit: number = 2): Job[] {
  const now = Date.now();
  const results = getDb().exec(
    `SELECT * FROM jobs WHERE status = 'running' AND provider_task_id IS NOT NULL AND next_poll_at <= ? ORDER BY next_poll_at ASC LIMIT ?`,
    [now, limit]
  );
  if (results.length === 0) return [];
  const { columns, values } = results[0];
  return values.map((row: (string | number | null)[]) => rowToJob(columns, row));
}

export function setNextPollAt(jobId: string, nextPollAtMs: number, pollAttempts: number): void {
  getDb().run('UPDATE jobs SET next_poll_at = ?, poll_attempts = ? WHERE job_id = ?', [nextPollAtMs, pollAttempts, jobId]);
  persist();
}

export function getNextQueuedJob(): Job | null {
  const results = getDb().exec('SELECT * FROM jobs WHERE status = ? ORDER BY created_at ASC LIMIT 1', ['queued']);
  if (results.length === 0 || results[0].values.length === 0) return null;
  const { columns, values } = results[0];
  return rowToJob(columns, values[0]);
}
