// Work tracker: indexes every Claude Code, Codex and Gemini (Antigravity) session on this Mac, plus git activity,
// into the harness database, grouped by project. Only files that changed since the
// last scan are re-read, so rescans are fast.
import { spawnSync } from "node:child_process";
import { createReadStream, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { DATA_DIR } from "./config.ts";
import { db } from "./db.ts";
import { parseReset } from "./providers.ts";

db.exec(`
CREATE TABLE IF NOT EXISTS sessions (
  key           TEXT PRIMARY KEY,   -- source:sessionId
  source        TEXT NOT NULL,      -- claude | codex | gemini | harness
  session_id    TEXT NOT NULL,
  cwd           TEXT,
  project       TEXT,               -- repo root (worktrees folded in) or cwd
  title         TEXT,
  first_prompt  TEXT,
  last_prompt   TEXT,
  last_reply    TEXT,
  branch        TEXT,
  pr_url        TEXT,
  started       INTEGER,
  last_activity INTEGER,
  turns         INTEGER,
  lines_added   INTEGER,
  lines_removed INTEGER,
  state         TEXT,               -- finished | limit | error | open
  reset_at      INTEGER,
  file          TEXT,
  file_mtime    INTEGER
);
CREATE TABLE IF NOT EXISTS git_projects (
  root        TEXT PRIMARY KEY,
  branch      TEXT,
  dirty       INTEGER,
  commits_7d  INTEGER,
  last_commit INTEGER,
  last_subject TEXT,
  scanned_at  INTEGER
);
-- Kept apart from git_projects so an older Orrery that's still running can keep writing its seven columns.
CREATE TABLE IF NOT EXISTS git_backup (
  root     TEXT PRIMARY KEY,
  unpushed INTEGER,               -- commits on any local branch that no remote has
  remote   INTEGER                -- 0 = no remote, so this Mac holds the only copy
);
`);

export type Session = {
  key: string; source: string; session_id: string; cwd: string | null; project: string | null;
  title: string | null; first_prompt: string | null; last_prompt: string | null; last_reply: string | null;
  branch: string | null; pr_url: string | null; started: number; last_activity: number; turns: number;
  lines_added: number; lines_removed: number; state: string; reset_at: number | null; file: string; file_mtime: number;
};

const LIMIT_RE = /hit your .{0,20}limit|usage limit|limit reached|out of usage|rate.?limit|quota exceeded|resource_exhausted/i;
const HARNESS_MARK = "## Your memory (from the harness)";
const clip = (s: unknown, n = 300) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, n) : null);

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content.map((c: any) => (c?.type === "text" || c?.type === "input_text" || c?.type === "output_text" ? c.text : "")).join(" ");
  return "";
}

/** Skip the harness's injected context and system-ish wrappers to get what the person actually asked. */
function cleanPrompt(t: string): string {
  if (t.startsWith(HARNESS_MARK)) t = t.split("## Task").pop() ?? t;
  // Drop wrapper blocks that tools inject (<system-reminder>, <openbot_saved_memories>, <environment_context>, …).
  return t.replace(/<([a-z][a-z0-9_-]*)>[\s\S]*?<\/\1>/gi, "").trim();
}

// ---------- project roots (fold worktrees into their main repo) ----------
const rootCache = new Map<string, string>();
export function projectRoot(cwd: string): string {
  if (rootCache.has(cwd)) return rootCache.get(cwd)!;
  let root = cwd;
  if (existsSync(cwd)) {
    const r = spawnSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) {
      const common = r.stdout.trim();
      root = basename(common) === ".git" ? dirname(common) : common;
    }
  } else {
    // Deleted worktree: …/<repo>/.claude/worktrees/<name> → <repo>
    const m = cwd.match(/^(.*?)\/\.claude\/worktrees\//);
    if (m) root = m[1];
  }
  rootCache.set(cwd, root);
  return root;
}

// ---------- Claude Code sessions ----------
async function scanClaudeFile(file: string, mtime: number): Promise<Session | undefined> {
  const s: Partial<Session> & { turns: number } = { turns: 0, lines_added: 0, lines_removed: 0 } as any;
  let lastAssistantErr: string | null = null, lastWasUser = false, lastTs = 0, firstTs = 0, harness = false, stopped = false;
  const rl = createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity });
  for await (const line of rl) {
    // Big request/snapshot records carry nothing we need — skip before parsing.
    if (line.startsWith('{"type":"api-request') || line.startsWith('{"type":"data-flow') || line.startsWith('{"type":"file-history')) continue;
    let j: any;
    try { j = JSON.parse(line); } catch { continue; }
    if (j.sessionId) s.session_id ??= j.sessionId;
    const ts = j.timestamp ? Date.parse(j.timestamp) : 0;
    switch (j.type) {
      case "custom-title": s.title = clip(j.customTitle, 120); break;
      case "agent-name": s.title ??= clip(j.agentName, 120); break;
      case "pr-link": s.pr_url = j.prUrl; break;
      case "cost-state": s.lines_added = j.totalLinesAdded ?? 0; s.lines_removed = j.totalLinesRemoved ?? 0; break;
      case "user": {
        if (j.isSidechain || j.isMeta) break;
        const t = textOf(j.message?.content);
        if (!t || Array.isArray(j.message?.content) && j.message.content.every((c: any) => c.type === "tool_result")) break;
        if (t.startsWith(HARNESS_MARK)) harness = true;
        const p = cleanPrompt(t);
        if (!p) break;
        if (p.startsWith("[Request interrupted")) { stopped = true; lastWasUser = false; break; }
        stopped = false;
        s.cwd = j.cwd ?? s.cwd; s.branch = j.gitBranch ?? s.branch;
        s.first_prompt ??= clip(p); s.last_prompt = clip(p);
        s.turns++; lastWasUser = true; lastAssistantErr = null;
        if (ts) { firstTs ||= ts; lastTs = ts; }
        break;
      }
      case "assistant": {
        if (j.isSidechain) break;
        s.cwd ??= j.cwd;
        const t = textOf(j.message?.content);
        if (j.isApiErrorMessage) lastAssistantErr = t;
        else if (t.trim()) { s.last_reply = clip(t, 400); lastAssistantErr = null; }
        lastWasUser = false;
        if (ts) { firstTs ||= ts; lastTs = ts; }
        break;
      }
    }
  }
  if (!s.session_id || !s.turns) return undefined;
  let state = "finished", reset_at: number | null = null;
  if (lastAssistantErr) {
    state = LIMIT_RE.test(lastAssistantErr) ? "limit" : "error";
    s.last_reply = clip(lastAssistantErr, 400);
    if (state === "limit") reset_at = parseReset(lastAssistantErr, new Date(lastTs || mtime)) ?? null;
  } else if (stopped) state = "stopped";  // you pressed stop mid-task
  else if (lastWasUser) state = "open";   // a prompt with no reply: cut off, or still running
  const source = harness ? "harness" : "claude";
  return {
    ...(s as any), key: `${source}:${s.session_id}`, source, project: s.cwd ? projectRoot(s.cwd) : null,
    started: firstTs || mtime, last_activity: lastTs || mtime, state, reset_at, file, file_mtime: mtime,
  };
}

// ---------- Codex sessions ----------
async function scanCodexFile(file: string, mtime: number): Promise<Session | undefined> {
  const s: any = { turns: 0, lines_added: 0, lines_removed: 0 };
  let lastErr: string | null = null, complete = false, firstTs = 0, lastTs = 0, harness = false;
  const rl = createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity });
  for await (const line of rl) {
    let j: any;
    try { j = JSON.parse(line); } catch { continue; }
    const p = j.payload ?? {}, ts = j.timestamp ? Date.parse(j.timestamp) : 0;
    if (ts) { firstTs ||= ts; lastTs = ts; }
    if (j.type === "session_meta") { s.session_id = p.id ?? p.session_id; s.cwd = p.cwd; s.branch = p.git?.branch ?? null; }
    else if (j.type === "response_item" && p.type === "message") {
      const t = textOf(p.content);
      if (p.role === "user") {
        if (t.includes(HARNESS_MARK)) harness = true;
        const q = cleanPrompt(t);
        if (!q || q.startsWith("<")) continue;
        s.first_prompt ??= clip(q); s.last_prompt = clip(q); s.turns++; complete = false; lastErr = null;
      } else if (p.role === "assistant" && t.trim()) s.last_reply = clip(t, 400);
    } else if (j.type === "event_msg") {
      if (p.type === "task_complete") complete = true;
      if (p.type === "error" || p.type === "stream_error") lastErr = p.message ?? JSON.stringify(p);
    }
  }
  if (!s.session_id || !s.turns) return undefined;
  let state = complete ? "finished" : "open", reset_at = null;
  if (lastErr) {
    state = LIMIT_RE.test(lastErr) ? "limit" : "error";
    s.last_reply = clip(lastErr, 400);
    if (state === "limit") reset_at = parseReset(lastErr, new Date(lastTs || mtime)) ?? null;
  }
  const source = harness ? "harness" : "codex";
  return { ...s, title: null, pr_url: null, key: `${source}:${s.session_id}`, source,
    project: s.cwd ? projectRoot(s.cwd) : null, started: firstTs || mtime, last_activity: lastTs || mtime,
    state, reset_at, file, file_mtime: mtime };
}

// ---------- Gemini (Antigravity) conversations ----------
// agy keeps a summary database per app (CLI, IDE, ACP): title, first message, step count, status, workspace,
// plus a search index holding the text of every user and agent step. Read-only; we never write to it.
const AGY_DIRS = ["antigravity-cli", "antigravity", "antigravity-acp"];
const agyTime = (s: unknown) => { const t = Date.parse(String(s ?? "").replace(" ", "T")); return t > 0 ? t : 0; };

/** The text of each step, cut out of a chunk's body using its [[step, byteOffset], …] list. */
function steps(body: string | null, offsets: string | null): string[] {
  if (!body) return [];
  let offs: number[] = [];
  try { offs = (JSON.parse(offsets ?? "[]") as [number, number][]).map((o) => o[1]); } catch {}
  if (!offs.length) return [body];
  const buf = Buffer.from(body, "utf8");
  return offs.map((o, i) => buf.subarray(o, offs[i + 1] ?? buf.length).toString("utf8"));
}

export function scanGemini(): Session[] {
  const out: Session[] = [];
  for (const app of AGY_DIRS) {
    const file = join(homedir(), ".gemini", app, "conversation_summaries.db");
    if (!existsSync(file)) continue;
    let g: DatabaseSync;
    try { g = new DatabaseSync(file, { readOnly: true }); } catch { continue; }
    try {
      const convs = g.prepare(`SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status,
        killed, last_user_input_time FROM conversation_summaries WHERE nesting_depth = 0`).all() as any[];
      const chunks = g.prepare(`SELECT chunk_index, user_body, agent_body, user_step_byte_offsets AS uo, agent_step_byte_offsets AS ao
        FROM conversations_fts WHERE conversation_id = ? AND chunk_index >= 0 ORDER BY chunk_index`);
      for (const c of convs) {
        const parts = chunks.all(c.conversation_id) as any[];
        const users = parts.flatMap((p) => steps(p.user_body, p.uo)).map((t) => t.trim()).filter(Boolean);
        const replies = parts.flatMap((p) => steps(p.agent_body, p.ao)).map((t) => t.trim()).filter(Boolean);
        const firstRaw = users[0] ?? c.preview ?? "";
        if (!firstRaw && !c.step_count) continue;
        const harness = String(c.preview ?? firstRaw).startsWith(HARNESS_MARK);
        let uris: string[] = [];
        try { uris = JSON.parse(c.workspace_uris || "[]"); } catch {}
        const dirs = uris.filter((u) => u.startsWith("file://")).map((u) => { try { return fileURLToPath(u); } catch { return ""; } })
          .filter((d) => d && !d.endsWith("/data/agent-memory")); // the harness's memory folder rides along on every run
        const last = agyTime(c.last_modified_time), asked = agyTime(c.last_user_input_time);
        const reply = replies.at(-1) ?? null;
        let state = c.killed ? "stopped" : /RUNNING|BUSY/i.test(c.status ?? "") ? "open" : /ERROR|FAIL/i.test(c.status ?? "") ? "error" : "finished";
        let reset_at: number | null = null;
        if (reply && LIMIT_RE.test(reply.slice(-400))) { state = "limit"; reset_at = parseReset(reply, new Date(last || Date.now())) ?? null; }
        const source = harness ? "harness" : "gemini";
        out.push({
          key: `${source}:${c.conversation_id}`, source, session_id: c.conversation_id, cwd: dirs[0] ?? null,
          project: dirs[0] ? projectRoot(dirs[0]) : null, title: clip(c.title, 120) || null,
          first_prompt: clip(cleanPrompt(firstRaw)), last_prompt: clip(cleanPrompt(users.at(-1) ?? firstRaw)), last_reply: clip(reply, 400),
          branch: null, pr_url: null, started: asked && asked < last ? asked : last, last_activity: last || asked,
          turns: Math.max(1, users.length), lines_added: 0, lines_removed: 0, state, reset_at, file, file_mtime: last,
        });
      }
    } catch { /* a newer agy changed its schema: skip rather than break the scan */ }
    finally { g.close(); }
  }
  return out;
}

function* walk(dir: string, depth: number): Generator<string> {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory() && depth > 0) yield* walk(p, depth - 1);
    else if (e.isFile() && e.name.endsWith(".jsonl")) yield p;
  }
}

const upsert = db.prepare(`INSERT OR REPLACE INTO sessions
  (key, source, session_id, cwd, project, title, first_prompt, last_prompt, last_reply, branch, pr_url,
   started, last_activity, turns, lines_added, lines_removed, state, reset_at, file, file_mtime)
  VALUES (@key, @source, @session_id, @cwd, @project, @title, @first_prompt, @last_prompt, @last_reply, @branch, @pr_url,
   @started, @last_activity, @turns, @lines_added, @lines_removed, @state, @reset_at, @file, @file_mtime)`);
const known = db.prepare("SELECT file_mtime FROM sessions WHERE file = ?");

/** Scan all session logs and git repos. Returns how many sessions were (re)indexed. */
export async function scan(log: (m: string) => void = () => {}): Promise<{ indexed: number; total: number }> {
  const home = homedir();
  const jobs: [string, (f: string, m: number) => Promise<Session | undefined>][] = [
    ...[...walk(join(home, ".claude/projects"), 1)].map((f) => [f, scanClaudeFile] as [string, typeof scanClaudeFile]),
    ...[...walk(join(home, ".codex/sessions"), 4)].map((f) => [f, scanCodexFile] as [string, typeof scanCodexFile]),
  ];
  let indexed = 0;
  for (const [file, fn] of jobs) {
    const mtime = Math.round(statSync(file).mtimeMs);
    const k = known.get(file) as { file_mtime: number } | undefined;
    if (k && k.file_mtime === mtime) continue;
    const s = await fn(file, mtime);
    if (s) { upsert.run(s as any); indexed++; }
  }
  // Gemini: one small database per app, so just re-read it (only changed rows are written).
  const geminiKnown = db.prepare("SELECT file_mtime FROM sessions WHERE key = ?");
  const gem = scanGemini();
  for (const s of gem) {
    const k = geminiKnown.get(s.key) as { file_mtime: number } | undefined;
    if (k && k.file_mtime === s.file_mtime) continue;
    upsert.run(s as any); indexed++;
  }
  log(`indexed ${indexed} changed session(s) of ${jobs.length + gem.length}`);
  scanGit();
  return { indexed, total: jobs.length + gem.length };
}

function scanGit() {
  const roots = (db.prepare("SELECT DISTINCT project FROM sessions WHERE project IS NOT NULL").all() as { project: string }[]).map((r) => r.project);
  for (const root of roots) if (existsSync(join(root, ".git"))) saveGit(root);
}

/** What git says about one repo right now. Read-only, and never touches the network. */
export function gitState(root: string) {
  const g = (...a: string[]) => spawnSync("git", ["-C", root, ...a], { encoding: "utf8" }).stdout.trim();
  const count = (t: string) => t.split("\n").filter(Boolean).length;
  const [at, ...subj] = g("log", "-1", "--format=%at %s").split(" ");
  const remote = !!g("remote");
  return {
    branch: g("branch", "--show-current"), dirty: count(g("status", "--porcelain")),
    commits_7d: count(g("log", "--all", "--since=7.days", "--oneline")),
    last_commit: at ? Number(at) * 1000 : null, last_subject: subj.join(" ") || null,
    remote, unpushed: remote ? Number(g("rev-list", "--count", "--branches", "--not", "--remotes")) || 0 : 0,
  };
}

export function saveGit(root: string) {
  const s = gitState(root);
  db.prepare("INSERT OR REPLACE INTO git_projects VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(root, s.branch, s.dirty, s.commits_7d, s.last_commit, s.last_subject, Date.now());
  db.prepare("INSERT OR REPLACE INTO git_backup VALUES (?, ?, ?)").run(root, s.unpushed, s.remote ? 1 : 0);
}

// ---------- queries for the CLI and dashboard ----------
const SCRATCH_RE = /\/Library\/Application Support\/Claude\/scratch-workspaces\//;
// Friendly names: data/project-names.json maps a folder to a name (the dashboard's Rename writes it).
export const NAMES_FILE = join(DATA_DIR, "project-names.json");
let names: { at: number; map: Record<string, string> } = { at: -1, map: {} };
export function projectNames(): Record<string, string> {
  try {
    const at = statSync(NAMES_FILE).mtimeMs;
    if (at !== names.at) names = { at, map: JSON.parse(readFileSync(NAMES_FILE, "utf8")) ?? {} };
  } catch { names = { at: -1, map: {} }; }
  return names.map;
}
export function renameProject(root: string, name: string) {
  const map = { ...projectNames() };
  if (name) map[root] = name; else delete map[root];
  writeFileSync(NAMES_FILE, JSON.stringify(map, null, 2));
}
const title = (s: string) => s.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim().replace(/^./, (c) => c.toUpperCase());
export function projectLabel(root: string | null): string {
  if (!root) return "Unknown folder";
  const named = projectNames()[root];
  if (named) return named;
  if (SCRATCH_RE.test(root)) {
    const inside = /\/scratch-\d{4}-\d\d-\d\d-[^/]+\/([^/]+)$/.exec(root); // a project made inside a no-folder session
    return inside ? title(inside[1]) : "No-folder sessions";
  }
  if (/\/OpenBot\/Agents\//.test(root)) return "OpenBot agents";
  if (root.startsWith("/private/tmp") || root.startsWith("/tmp") || root.includes("/data/agent-memory/") || root.endsWith("/data/inbox-work")) return "Scratch and temp";
  const made = /\/Harness Projects\/\d{4}-\d\d-\d\d (\w+) (.+)$/.exec(root);
  if (made) return `${title(made[1])}: ${made[2]}`;
  if (root === homedir()) return "Home folder";
  return title(basename(root));
}

export type ProjectSummary = {
  label: string; roots: string[]; sessions: number; last_activity: number; turns: number;
  lines_added: number; lines_removed: number; unfinished: number;
  git?: { branch: string; dirty: number; commits_7d: number; last_commit: number | null; last_subject: string | null };
};

export function summary(days = 30): { projects: ProjectSummary[]; unfinished: Session[]; recent: Session[] } {
  const since = Date.now() - days * 86400e3;
  const rows = db.prepare("SELECT * FROM sessions WHERE last_activity >= ? ORDER BY last_activity DESC").all(since) as Session[];
  const git = new Map((db.prepare("SELECT * FROM git_projects").all() as any[]).map((g) => [g.root, g]));
  const byLabel = new Map<string, ProjectSummary>();
  for (const s of rows) {
    if (s.source === "harness") continue; // the harness's own runs show up as tasks instead
    const label = projectLabel(s.project);
    const p = byLabel.get(label) ?? { label, roots: [], sessions: 0, last_activity: 0, turns: 0, lines_added: 0, lines_removed: 0, unfinished: 0 };
    if (s.project && !p.roots.includes(s.project)) p.roots.push(s.project);
    p.sessions++; p.turns += s.turns; p.lines_added += s.lines_added ?? 0; p.lines_removed += s.lines_removed ?? 0;
    p.last_activity = Math.max(p.last_activity, s.last_activity);
    if (["limit", "error", "open", "stopped"].includes(s.state)) p.unfinished++;
    if (s.project && git.has(s.project)) p.git = git.get(s.project);
    byLabel.set(label, p);
  }
  // A session counts as unfinished only if nothing newer happened in the same folder since.
  const latestInCwd = new Map<string, number>();
  for (const s of rows) if (s.cwd) latestInCwd.set(s.cwd, Math.max(latestInCwd.get(s.cwd) ?? 0, s.last_activity));
  const unfinished = rows.filter((s) =>
    (s.state === "limit" || s.state === "error" || s.state === "stopped" || (s.state === "open" && Date.now() - s.last_activity > 15 * 60e3)) &&
    s.source !== "harness" && (!s.cwd || latestInCwd.get(s.cwd) === s.last_activity));
  return { projects: [...byLabel.values()].sort((a, b) => b.last_activity - a.last_activity), unfinished, recent: rows.filter((s) => s.source !== "harness").slice(0, 40) };
}

export type OpenWork = {
  label: string; root: string | null; last_activity: number;
  session: Session | null; more: number;             // the newest unfinished session, and how many others there are
  dirty: number; unpushed: number; remote: boolean | null; // remote: null = not a git repo
};

/** Everything still open, one row per project: sessions that stopped in the last month, uncommitted files,
 *  commits that aren't pushed, and repos with no copy outside this Mac. Doesn't depend on the page's date range. */
export function openWork(): OpenWork[] {
  const out = new Map<string, OpenWork>();
  const row = (label: string, root: string | null, at: number) => {
    const o = out.get(label) ?? { label, root, last_activity: 0, session: null, more: 0, dirty: 0, unpushed: 0, remote: null };
    o.last_activity = Math.max(o.last_activity, at); out.set(label, o);
    return o;
  };
  for (const s of summary(30).unfinished) {
    const o = row(projectLabel(s.project), s.project, s.last_activity);
    if (o.session) o.more++; else o.session = s;
  }
  const seen = new Map((db.prepare("SELECT project, MAX(last_activity) AS at FROM sessions WHERE project IS NOT NULL GROUP BY project").all() as { project: string; at: number }[]).map((r) => [r.project, r.at]));
  const repos = db.prepare("SELECT g.root, g.dirty, b.unpushed, b.remote FROM git_projects g JOIN git_backup b ON b.root = g.root").all() as { root: string; dirty: number; unpushed: number; remote: number }[];
  for (const r of repos) {
    if (!r.dirty && !r.unpushed && r.remote) continue;
    if (!existsSync(join(r.root, ".git"))) continue; // deleted since the last scan
    const o = row(projectLabel(r.root), r.root, seen.get(r.root) ?? 0);
    o.root = r.root; o.dirty += r.dirty; o.unpushed += r.unpushed; o.remote = o.remote === false ? false : !!r.remote;
  }
  return [...out.values()].sort((a, b) => Number(!!b.session) - Number(!!a.session) || b.last_activity - a.last_activity);
}

export type Day = { day: string; claude: number; codex: number; gemini: number };

/** Sessions per calendar day on this Mac's clock, oldest first. A session counts once, on the day it was last active. */
export function activity(days = 30): Day[] {
  const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - (days - 1));
  const out = new Map<string, Day>();
  for (let i = 0; i < days; i++) { // step with setDate so clock changes can't skip or repeat a day
    const d = new Date(start); d.setDate(start.getDate() + i);
    out.set(key(d), { day: key(d), claude: 0, codex: 0, gemini: 0 });
  }
  const rows = db.prepare("SELECT source, last_activity FROM sessions WHERE last_activity >= ? AND source IN ('claude','codex','gemini')").all(start.getTime()) as { source: "claude" | "codex" | "gemini"; last_activity: number }[];
  for (const r of rows) { const d = out.get(key(new Date(r.last_activity))); if (d) d[r.source]++; }
  return [...out.values()];
}

export function getSession(idOrPrefix: string): Session | undefined {
  return db.prepare("SELECT * FROM sessions WHERE session_id LIKE ? ORDER BY last_activity DESC LIMIT 1").get(idOrPrefix + "%") as Session | undefined;
}
