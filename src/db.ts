import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { DATA_DIR, DB_PATH } from "./config.ts";

mkdirSync(DATA_DIR, { recursive: true });
export const db = new DatabaseSync(DB_PATH);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS tasks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  prompt        TEXT NOT NULL,
  cwd           TEXT NOT NULL,
  kind          TEXT,                 -- code | research | writing | quick | media
  via           TEXT,                 -- forced provider, or NULL to let the router pick
  status        TEXT NOT NULL DEFAULT 'queued', -- queued | running | waiting | done | failed
  provider      TEXT,                 -- provider of the latest attempt
  session_id    TEXT,                 -- provider session, used to resume after a limit
  attempts      INTEGER NOT NULL DEFAULT 0,
  not_before    INTEGER NOT NULL DEFAULT 0, -- epoch ms; task waits until then
  result        TEXT,
  error         TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id     INTEGER NOT NULL,
  provider    TEXT NOT NULL,
  outcome     TEXT NOT NULL,          -- ok | limit | error | timeout
  duration_ms INTEGER,
  detail      TEXT,
  at          INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cooldowns (
  provider TEXT PRIMARY KEY,
  until    INTEGER NOT NULL,
  reason   TEXT
);
`);

try { db.exec("ALTER TABLE tasks ADD COLUMN origin TEXT"); } catch { /* already there */ }
// profile: "make" = may run media/build tools in a sandbox. after: wait for that task to finish first.
try { db.exec("ALTER TABLE tasks ADD COLUMN profile TEXT"); } catch {}
try { db.exec("ALTER TABLE tasks ADD COLUMN after INTEGER"); } catch {}
// model: a specific model picked on the dashboard, used only when the task runs on its forced provider.
try { db.exec("ALTER TABLE tasks ADD COLUMN model TEXT"); } catch {}

export type Task = {
  id: number; prompt: string; cwd: string; kind: string | null; via: string | null;
  status: string; provider: string | null; session_id: string | null; attempts: number;
  not_before: number; result: string | null; error: string | null;
  created_at: number; updated_at: number; origin: string | null; profile: string | null; after: number | null; model: string | null;
};

export function addTask(t: { prompt: string; cwd: string; kind?: string; via?: string }): number {
  const now = Date.now();
  const r = db.prepare(
    "INSERT INTO tasks (prompt, cwd, kind, via, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(t.prompt, t.cwd, t.kind ?? null, t.via ?? null, now, now);
  return Number(r.lastInsertRowid);
}

export function getTask(id: number): Task | undefined {
  return db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Task | undefined;
}

export function listTasks(limit = 20): Task[] {
  return db.prepare("SELECT * FROM tasks ORDER BY id DESC LIMIT ?").all(limit) as Task[];
}

/** Atomically claim the oldest task that is ready to run. */
export function claimNext(): Task | undefined {
  const now = Date.now();
  const t = db.prepare(
    "SELECT * FROM tasks WHERE status IN ('queued','waiting') AND not_before <= ? " +
    "AND (after IS NULL OR after IN (SELECT id FROM tasks WHERE status IN ('done','failed'))) ORDER BY id LIMIT 1",
  ).get(now) as Task | undefined;
  if (!t) return undefined;
  const r = db.prepare(
    "UPDATE tasks SET status='running', attempts=attempts+1, updated_at=? WHERE id=? AND status IN ('queued','waiting')",
  ).run(now, t.id);
  return r.changes ? getTask(t.id) : undefined;
}

export function updateTask(id: number, fields: Partial<Task>) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  const sets = keys.map((k) => `${k} = ?`).join(", ");
  db.prepare(`UPDATE tasks SET ${sets}, updated_at = ? WHERE id = ?`)
    .run(...keys.map((k) => (fields as any)[k]), Date.now(), id);
}

/** Tasks left 'running' by a crashed or killed process go back in the queue. */
export function recoverStale() {
  return db.prepare("UPDATE tasks SET status='waiting', updated_at=? WHERE status='running'").run(Date.now()).changes;
}

export function logRun(r: { task_id: number; provider: string; outcome: string; duration_ms: number; detail?: string }) {
  db.prepare("INSERT INTO runs (task_id, provider, outcome, duration_ms, detail, at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(r.task_id, r.provider, r.outcome, r.duration_ms, r.detail ?? null, Date.now());
}

export function setCooldown(provider: string, until: number, reason: string) {
  db.prepare("INSERT INTO cooldowns (provider, until, reason) VALUES (?, ?, ?) ON CONFLICT(provider) DO UPDATE SET until=excluded.until, reason=excluded.reason")
    .run(provider, until, reason);
}

export function cooldownUntil(provider: string): number {
  const r = db.prepare("SELECT until FROM cooldowns WHERE provider = ?").get(provider) as { until: number } | undefined;
  return r && r.until > Date.now() ? r.until : 0;
}

export function clearCooldown(provider: string) {
  db.prepare("DELETE FROM cooldowns WHERE provider = ?").run(provider);
}
