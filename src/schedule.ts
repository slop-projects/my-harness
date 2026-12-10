// Scheduled tasks and auto-resume.
//
// Schedules live in a note you can edit from your phone (vault: Harness/Schedules.md,
// otherwise ./schedules.md). One line per schedule:
//
//   - [x] daily 08:00 — Morning brief: write my brief from {work} and {unfinished}
//
// [x] = on, [ ] = off. When: "daily 08:00", "weekdays 18:30", "mon,thu 09:00", "every 3h", "every 30m".
// Same @folder and via:provider options as the Inbox. A schedule is identified by its name,
// so you can reword the task without it firing again.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { AUTO_RESUME, HOME, INBOX_WORKDIR, VAULT_HARNESS } from "./config.ts";
import { addTask, cooldownUntil, db, updateTask } from "./db.ts";
import { localDay, recentJournal } from "./memory.ts";
import { SKILL_FORMAT, SKILLS_DIR, skillsIndex } from "./skills.ts";
import { projectLabel, summary } from "./tracker.ts";

db.exec(`
CREATE TABLE IF NOT EXISTS schedule_state (name TEXT PRIMARY KEY, last_run INTEGER NOT NULL, last_task INTEGER);
CREATE TABLE IF NOT EXISTS auto_resumed (session_key TEXT PRIMARY KEY, task_id INTEGER, at INTEGER NOT NULL);
`);

export const SCHEDULES_FILE = VAULT_HARNESS ? join(VAULT_HARNESS, "Schedules.md") : join(HOME, "schedules.md");

const DEFAULT_SCHEDULES = `# Schedules

Tick a box to turn a schedule on, untick to pause it. One per line:

\`- [x] <when> — <name>: <what to do>\`

- **When:** \`daily 08:00\`, \`weekdays 18:30\`, \`mon,thu 09:00\`, \`every 3h\`, \`every 30m\` (24-hour clock, your Mac's time zone)
- **Options:** \`@~/folder\` to run in a project (otherwise a sandbox folder), \`via:claude\` / \`via:codex\` / \`via:gemini\`
- **Fill-ins:** \`{work}\` = what you did in the last 2 days, \`{unfinished}\` = sessions left hanging, \`{date}\` = today

Results land in Harness/Briefs and are linked from today's daily note. Runs only while your Mac is awake and the harness daemon is on; a run missed by more than 12 hours is skipped.

## My schedules

- [x] daily 08:00 — Morning brief: It's {date}. From my recent work below, write my morning brief: what I finished yesterday, what's unfinished or blocked, and the 3 most useful things to do today, each with the project name. Be short and specific. {work} {unfinished}
- [x] daily 21:30 — Evening wrap: From my work today below, write a 5-line wrap-up of what got done across projects. If you notice a durable fact about my projects or preferences, add one line for it to MEMORY.md. {work}
- [ ] weekdays 12:00 — Uncommitted check: From the work summary below, list projects with uncommitted git changes and suggest a commit message for each. Don't commit or change anything. {work}
- [x] daily 22:00 — Skill review: Look at what I did today (journal and work below). If a procedure came up that will clearly recur, or one of my existing skills was used and could be sharper, write or update a skill. Most days the right answer is no change; then just say so. Existing skills: {skills} {journal} {work}
- [ ] mon 09:00 — Weekly review: Review my last week from the summary below: what moved, what stalled, and what to drop or prioritise this week. {work} {unfinished}
`;

export function ensureSchedulesFile() {
  if (!existsSync(SCHEDULES_FILE)) {
    mkdirSync(join(SCHEDULES_FILE, ".."), { recursive: true });
    writeFileSync(SCHEDULES_FILE, DEFAULT_SCHEDULES);
    return;
  }
  // Schedules added in later versions: append once to an existing file (yours stays as you edited it).
  const cur = readFileSync(SCHEDULES_FILE, "utf8");
  if (!/—\s*Skill review:/.test(cur) && !cur.includes("<!-- harness:skill-review -->")) {
    const line = DEFAULT_SCHEDULES.split("\n").find((l) => l.includes("— Skill review:"))!;
    writeFileSync(SCHEDULES_FILE, cur.replace(/\n*$/, "\n") + line + "\n<!-- harness:skill-review -->\n");
  }
}

// ---------- parsing ----------
type Spec = { kind: "at"; days: Set<number>; h: number; m: number } | { kind: "every"; ms: number };
export type Schedule = { name: string; on: boolean; when: string; spec: Spec; prompt: string; cwd: string; via?: string };

const DAY = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 } as Record<string, number>;

export function parseSpec(when: string): Spec | undefined {
  const w = when.trim().toLowerCase();
  const ev = w.match(/^every\s+(\d+)\s*(h|hours?|m|mins?|minutes?)$/);
  if (ev) {
    const ms = Number(ev[1]) * (ev[2].startsWith("h") ? 3600e3 : 60e3);
    return ms >= 15 * 60e3 ? { kind: "every", ms } : undefined; // no faster than every 15 min
  }
  const at = w.match(/^(daily|every ?day|weekdays|weekends|[a-z]{3}(?:\s*,\s*[a-z]{3})*)\s+(\d{1,2}):(\d{2})$/);
  if (!at) return undefined;
  let days: number[];
  if (at[1] === "daily" || at[1].startsWith("every")) days = [0, 1, 2, 3, 4, 5, 6];
  else if (at[1] === "weekdays") days = [1, 2, 3, 4, 5];
  else if (at[1] === "weekends") days = [0, 6];
  else { days = at[1].split(",").map((d) => DAY[d.trim()]); if (days.some((d) => d === undefined)) return undefined; }
  const h = Number(at[2]), m = Number(at[3]);
  if (h > 23 || m > 59) return undefined;
  return { kind: "at", days: new Set(days), h, m };
}

/** First time strictly after t that the schedule fires. */
export function nextAfter(spec: Spec, t: number): number {
  if (spec.kind === "every") return t + spec.ms;
  const d = new Date(t);
  for (let i = 0; i < 8; i++) {
    const c = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i, spec.h, spec.m, 0, 0);
    if (c.getTime() > t && spec.days.has(c.getDay())) return c.getTime();
  }
  return Infinity;
}

export function readSchedules(): { schedules: Schedule[]; errors: string[] } {
  ensureSchedulesFile();
  const schedules: Schedule[] = [], errors: string[] = [];
  for (const line of readFileSync(SCHEDULES_FILE, "utf8").split("\n")) {
    const m = line.match(/^\s*- \[( |x|X)\] (.+?)\s+[—–-]{1,2}\s+([^:]{1,60}):\s*(.+)$/);
    if (!m) continue;
    const spec = parseSpec(m[2]);
    if (!spec) { errors.push(`can't read when "${m[2]}" in: ${m[3]}`); continue; }
    let rest = m[4], cwd = INBOX_WORKDIR, via: string | undefined;
    rest = rest.replace(/@"([^"]+)"|@(~?\/\S+)/, (_x, q, p) => { cwd = resolve((q ?? p).replace(/^~(?=\/|$)/, homedir())); return ""; });
    rest = rest.replace(/\bvia:(claude|codex|gemini|copilot|cursor|grok|ollama)\b/i, (_x, v) => { via = v.toLowerCase(); return ""; });
    schedules.push({ name: m[3].trim(), on: m[1] !== " ", when: m[2].trim(), spec, prompt: rest.trim(), cwd, via });
  }
  return { schedules, errors };
}

// ---------- fill-ins ----------
const fmtAgo = (ms: number) => { const h = (Date.now() - ms) / 3600e3; return h < 1 ? "just now" : h < 24 ? `${Math.round(h)}h ago` : `${Math.round(h / 24)}d ago`; };

export function workText(days = 2): string {
  const { projects } = summary(days);
  const since = Date.now() - days * 86400e3;
  const sessions = db.prepare("SELECT * FROM sessions WHERE last_activity >= ? AND source != 'harness' ORDER BY last_activity DESC LIMIT 40").all(since) as any[];
  const lines = [`## My work in the last ${days} days`];
  for (const p of projects) {
    if (p.label === "Temp folders") continue;
    const g = p.git ? `; git ${p.git.branch}, ${p.git.commits_7d} commits/7d${p.git.dirty ? `, ${p.git.dirty} uncommitted files` : ""}` : "";
    lines.push(`- ${p.label}: ${p.sessions} sessions, +${p.lines_added} lines, last ${fmtAgo(p.last_activity)}${g}`);
    for (const s of sessions.filter((s) => projectLabel(s.project) === p.label).slice(0, 5))
      lines.push(`  - ${s.state === "finished" ? "done" : s.state}: ${(s.title ?? s.first_prompt ?? "").slice(0, 100)}${s.last_prompt && s.last_prompt !== s.first_prompt ? ` (last ask: ${s.last_prompt.slice(0, 100)})` : ""}`);
  }
  if (lines.length === 1) lines.push("- No sessions recorded.");
  return lines.join("\n");
}

export function unfinishedText(): string {
  const { unfinished } = summary(14);
  if (!unfinished.length) return "## Left unfinished\n- Nothing.";
  return ["## Left unfinished", ...unfinished.map((s) =>
    `- ${projectLabel(s.project)} — ${s.title ?? s.first_prompt?.slice(0, 80)} (${s.state === "limit" ? "usage limit" : s.state}, ${fmtAgo(s.last_activity)}); last ask: ${s.last_prompt?.slice(0, 140)}`)].join("\n");
}

/** Expand {work}/{unfinished}/{date} at run time, so the data is fresh even if the task waited. */
export function expandFillIns(prompt: string): string {
  if (!/\{(work|unfinished|date|skills|journal)\}/.test(prompt)) return prompt;
  const parts: string[] = [];
  let p = prompt.replace(/\{date\}/g, new Date().toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" }));
  if (p.includes("{work}")) { parts.push(workText()); p = p.replace(/\{work\}/g, "").trim(); }
  if (p.includes("{unfinished}")) { parts.push(unfinishedText()); p = p.replace(/\{unfinished\}/g, "").trim(); }
  if (p.includes("{skills}")) { parts.push(`## My skills (in ${SKILLS_DIR}, read-only; save changes through your drop folder)\n${skillsIndex()}\n\n${SKILL_FORMAT}`); p = p.replace(/\{skills\}/g, "").trim(); }
  if (p.includes("{journal}")) { parts.push(`## Today's tasks (journal)\n${recentJournal(1, 6000) || "(none)"}`); p = p.replace(/\{journal\}/g, "").trim(); }
  return [p, ...parts].join("\n\n");
}

// ---------- running ----------
const getState = db.prepare("SELECT * FROM schedule_state WHERE name = ?");
const putState = db.prepare("INSERT INTO schedule_state (name, last_run, last_task) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET last_run = excluded.last_run, last_task = COALESCE(excluded.last_task, schedule_state.last_task)");
const STALE_MS = 12 * 3600e3;

/** Queue every schedule that's due. Returns log lines. */
export function runSchedules(now = Date.now()): string[] {
  const { schedules, errors } = readSchedules();
  const out = errors.map((e) => `schedules: ${e}`);
  for (const s of schedules) {
    if (!s.on) continue;
    const st = getState.get(s.name) as { last_run: number; last_task: number | null } | undefined;
    if (!st) { putState.run(s.name, now, null); continue; } // new schedule: first run at its next time, not right now
    const due = nextAfter(s.spec, st.last_run);
    if (now < due) continue;
    if (now - due > STALE_MS) { putState.run(s.name, now, null); out.push(`schedule "${s.name}" skipped (missed by ${Math.round((now - due) / 3600e3)}h)`); continue; }
    if (st.last_task) {
      const prev = db.prepare("SELECT status FROM tasks WHERE id = ?").get(st.last_task) as { status: string } | undefined;
      if (prev && ["queued", "running", "waiting"].includes(prev.status)) continue; // previous run still going
    }
    mkdirSync(s.cwd, { recursive: true });
    const id = addTask({ prompt: s.prompt, cwd: s.cwd, via: s.via, kind: "writing" });
    updateTask(id, { origin: `schedule:${s.name}` } as any);
    putState.run(s.name, now, id);
    out.push(`schedule "${s.name}" → queued #${id}`);
  }
  return out;
}

export function scheduleStatus(now = Date.now()) {
  const { schedules, errors } = readSchedules();
  return {
    errors,
    schedules: schedules.map((s) => {
      const st = getState.get(s.name) as { last_run: number } | undefined;
      return { ...s, next: s.on ? nextAfter(s.spec, st?.last_run ?? now) : null, last: st?.last_run ?? null };
    }),
  };
}

// ---------- auto-resume ----------
const ASSUMED_LIMIT_WINDOW = 5 * 3600e3; // Claude's limit window, used when the message gave no reset time

/** Queue sessions that stopped on a usage limit, once that limit has reset. */
export function autoResume(now = Date.now()): string[] {
  if (!AUTO_RESUME.enabled) return [];
  const out: string[] = [];
  const { unfinished } = summary(Math.ceil(AUTO_RESUME.withinHours / 24) + 1);
  for (const s of unfinished) {
    if (s.state !== "limit" || (s.source !== "claude" && s.source !== "codex") || !s.cwd) continue;
    if (now - s.last_activity > AUTO_RESUME.withinHours * 3600e3) continue;
    if (AUTO_RESUME.exclude.some((x) => s.cwd!.includes(x))) continue;
    const resetAt = s.reset_at ?? s.last_activity + ASSUMED_LIMIT_WINDOW;
    if (now < resetAt || cooldownUntil(s.source) > now) continue;
    if (db.prepare("SELECT 1 FROM auto_resumed WHERE session_key = ?").get(s.key)) continue;
    if (!existsSync(s.cwd)) continue;
    const id = addTask({
      prompt: "You were cut off by a usage limit, which has now reset. Continue the task from exactly where you stopped, then say what you finished and what's left.",
      cwd: s.cwd, via: s.source,
    });
    updateTask(id, { provider: s.source, session_id: s.session_id, origin: "auto-resume" } as any);
    db.prepare("INSERT INTO auto_resumed (session_key, task_id, at) VALUES (?, ?, ?)").run(s.key, id, now);
    out.push(`auto-resume: ${projectLabel(s.project)} — ${(s.title ?? s.first_prompt ?? "").slice(0, 50)} → queued #${id}`);
  }
  return out;
}

export const todayKey = localDay;
