// Writes the tracker into the Obsidian vault and reads tasks from it.
//
//   Harness/Projects/<name>.md  one note per project (regenerated; your text under "My notes" is kept)
//   Harness/Daily/<date>.md     today's work summary (or your own daily note, append-only, if configured)
//   Harness/Inbox.md            "- [ ] task" lines become harness tasks; ticked off when done
//   Harness/Results/Task N.md   the full answer for each Inbox task
//
// Safety: every write goes through writeHarness(), which refuses any path outside Harness/.
// The only exception is appending one block per day to a daily note in your own daily-notes folder.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { INBOX_WORKDIR, VAULT, VAULT_HARNESS, VAULT_ON } from "./config.ts";
import { addTask, db, getTask } from "./db.ts";
import { localDay } from "./memory.ts";
import { PROVIDERS } from "./providers.ts";
import { projectLabel, summary, type Session } from "./tracker.ts";


export function writeHarness(path: string, content: string) {
  const full = resolve(path);
  if (!VAULT_HARNESS || !(full + sep).startsWith(resolve(VAULT_HARNESS) + sep) && full !== resolve(VAULT_HARNESS))
    throw new Error(`refusing to write outside Harness/: ${full}`);
  mkdirSync(dirname(full), { recursive: true });
  // Skip identical writes so iCloud doesn't sync (and Obsidian doesn't flicker) for nothing.
  if (existsSync(full) && readFileSync(full, "utf8") === content) return false;
  writeFileSync(full, content);
  return true;
}

const fileSafe = (s: string) => s.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Untitled";
const when = (ms: number) => new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const why = (s: Session) => ({ limit: "usage limit", stopped: "you stopped it", error: "stopped on an error", open: "no reply" } as Record<string, string>)[s.state] ?? s.state;
const isUnfinished = (s: Session) => ["limit", "stopped", "error", "open"].includes(s.state);
const cell = (s: string | null | undefined) => (s ?? "").replace(/\|/g, "∣").replace(/\s+/g, " ").slice(0, 90);

/** Short, stable note name for a project. */
function projectNoteName(label: string, root: string | undefined): string {
  if (!root || !label.startsWith("~")) return fileSafe(label);
  // Folder name, plus its parent when the name alone is too short to tell apart ("src", "re").
  let name = fileSafe(basename(root));
  if (name.replace(/[^a-z0-9]/gi, "").length < 4) name = fileSafe(`${basename(dirname(root))} ${basename(root)}`);
  return /[a-z]{2}/i.test(name) && dirname(root) !== homedir() ? name : fileSafe(`Home ${basename(root)}`).replace(/^Home\s*$/, "Home folder");
}

const KEEP = "<!-- harness: everything below this line is yours and is kept -->";

// ---------- project notes ----------
function writeProjectNotes(days = 30): string[] {
  const { projects, recent } = summary(days);
  const all = db.prepare("SELECT * FROM sessions WHERE last_activity >= ? ORDER BY last_activity DESC").all(Date.now() - days * 86400e3) as Session[];
  const written: string[] = [];
  for (const p of projects) {
    if (p.label === "Temp folders" || p.label === "(unknown)") continue;
    const name = projectNoteName(p.label, p.roots[0]);
    const path = join(VAULT_HARNESS!, "Projects", `${name}.md`);
    const sessions = all.filter((s) => s.source !== "harness" && projectLabel(s.project) === p.label);
    const unfinished = sessions.filter(isUnfinished);
    const old = existsSync(path) ? readFileSync(path, "utf8") : "";
    const mine = old.includes(KEEP) ? old.slice(old.indexOf(KEEP) + KEEP.length) : "\n";
    const g = p.git;
    const body = [
      "---",
      "tags: [harness/project]",
      `path: "${(p.roots[0] ?? "").replace(homedir(), "~").replace(/"/g, "'")}"`,
      `last_active: ${new Date(p.last_activity).toISOString().slice(0, 16)}`, // changes only when you work, so iCloud stays quiet
      "---",
      `# ${name}`,
      "",
      `Last active **${when(p.last_activity)}** · ${p.sessions} sessions · ${p.turns} prompts · +${p.lines_added} / −${p.lines_removed} lines (last ${days} days)`,
      g ? `Git: \`${g.branch || "detached"}\` · ${g.commits_7d} commits this week${g.dirty ? ` · **${g.dirty} uncommitted files**` : ""}${g.last_subject ? ` · last commit: “${g.last_subject}”` : ""}` : "",
      "",
      "## Left unfinished",
      unfinished.length
        ? unfinished.map((s) => `- [ ] **${cell(s.title ?? s.first_prompt)}** — ${why(s)}, ${when(s.last_activity)}\n  Last ask: ${cell(s.last_prompt)}\n  Resume: \`h resume ${s.session_id.slice(0, 8)}\``).join("\n")
        : "Nothing left hanging.",
      "",
      "## Recent sessions",
      "| When | Session | Tool | State | Lines |",
      "|---|---|---|---|---|",
      ...sessions.slice(0, 15).map((s) => `| ${when(s.last_activity)} | ${cell(s.title ?? s.first_prompt)} | ${s.source} | ${s.state === "finished" ? "done" : why(s)} | +${s.lines_added ?? 0} |`),
      "",
      "## My notes",
      KEEP,
    ].join("\n");
    if (writeHarness(path, body + mine)) written.push(`Projects/${name}.md`);
  }
  void recent;
  return written;
}

// ---------- daily note ----------
function dailyNotePath(day: string): { path: string; ours: boolean } {
  const cfgPath = join(VAULT!, ".obsidian", "daily-notes.json");
  if (existsSync(cfgPath)) {
    try {
      const cfg = JSON.parse(readFileSync(cfgPath, "utf8") || "{}");
      const fmt = cfg.format || "YYYY-MM-DD";
      if (fmt === "YYYY-MM-DD") {
        const path = join(VAULT!, cfg.folder ?? "", `${day}.md`);
        return { path, ours: resolve(path).startsWith(resolve(VAULT_HARNESS!) + sep) };
      }
    } catch { /* fall through */ }
  }
  return { path: join(VAULT_HARNESS!, "Daily", `${day}.md`), ours: true };
}

const DAY_START = "<!-- harness:work-summary:start -->";
const DAY_END = "<!-- harness:work-summary:end -->";

function writeDaily(): string | undefined {
  const day = localDay();
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const today = db.prepare("SELECT * FROM sessions WHERE last_activity >= ? ORDER BY last_activity").all(start.getTime()) as Session[];
  const tasks = db.prepare("SELECT * FROM tasks WHERE updated_at >= ? ORDER BY id").all(start.getTime()) as any[];
  if (!today.length && !tasks.length) return undefined;

  const byProject = new Map<string, Session[]>();
  for (const s of today) {
    if (s.source === "harness") continue;
    const l = projectLabel(s.project);
    if (l === "Temp folders") continue;
    byProject.set(l, [...(byProject.get(l) ?? []), s]);
  }
  const lines = [DAY_START, "## Work log (harness)", ""];
  for (const [label, ss] of byProject) {
    const name = projectNoteName(label, ss[0].project ?? undefined);
    const added = ss.reduce((a, s) => a + (s.lines_added ?? 0), 0);
    lines.push(`- [[Harness/Projects/${name}|${name}]] — ${ss.length} session${ss.length > 1 ? "s" : ""}${added ? `, +${added} lines` : ""}`);
    for (const s of ss) lines.push(`  - ${s.state === "finished" ? "✅" : "⏸"} ${cell(s.title ?? s.first_prompt)}${s.state === "finished" ? "" : ` (${why(s)})`}`);
  }
  if (tasks.length) {
    lines.push("", "**Harness tasks**");
    for (const t of tasks) {
      const icon = t.status === "done" ? "✅" : t.status === "failed" ? "❌" : "⏳";
      const by = t.provider ? ` (${t.provider})` : "";
      if (t.origin?.startsWith("schedule:")) {
        const name = t.origin.slice(9);
        lines.push(`- ${icon} 🕗 ${name}${t.status === "done" ? ` — [[Harness/Briefs/${briefName(t, name)}|read]]` : ""}${by}`);
      } else if (t.origin === "auto-resume") lines.push(`- ${icon} 🔁 Resumed after usage limit: ${cell(t.cwd.replace(homedir(), "~"))}${by}`);
      else lines.push(`- ${icon} #${t.id} ${cell(t.prompt)}${by}`);
    }
  }
  lines.push(DAY_END);
  const block = lines.join("\n");

  const { path, ours } = dailyNotePath(day);
  if (ours) {
    const old = existsSync(path) ? readFileSync(path, "utf8") : `# ${day}\n\n`;
    const next = old.includes(DAY_START) ? old.slice(0, old.indexOf(DAY_START)) + block + old.slice(old.indexOf(DAY_END) + DAY_END.length) : old.trimEnd() + "\n\n" + block + "\n";
    return writeHarness(path, next) ? `Daily/${day}.md` : undefined;
  }
  // Your own daily note: append once per day, never rewrite it.
  const old = existsSync(path) ? readFileSync(path, "utf8") : "";
  if (old.includes(DAY_START)) return undefined;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, (old && !old.endsWith("\n") ? "\n" : "") + "\n" + block + "\n");
  return `${day}.md (appended)`;
}

// ---------- Inbox ----------
const INBOX_HELP = `# Inbox

Write a task as a checkbox and the harness picks it up within a couple of minutes:

- [ ] Example: summarise what I did on tomebound this week

Options you can add to a line:
- \`@~/path/to/project\` (or \`@"path with spaces"\`) to run it in that folder. Without it, tasks run in a sandbox folder.
- \`via:claude\`, \`via:codex\` or \`via:gemini\` to pick the subscription.

The harness marks lines ⏳ while queued and ticks them off with a link to the result.

---
`;

function parseInboxLine(text: string): { prompt: string; cwd: string; via?: string } {
  let cwd = INBOX_WORKDIR, via: string | undefined;
  text = text.replace(/@"([^"]+)"|@(~?\/\S+)/, (_m, q, p) => { cwd = resolve((q ?? p).replace(/^~(?=\/|$)/, homedir())); return ""; });
  text = text.replace(/\bvia:(claude|codex|gemini|copilot|cursor|grok|ollama)\b/i, (_m, v) => { via = v.toLowerCase(); return ""; });
  return { prompt: text.replace(/\s+/g, " ").trim(), cwd, via };
}

function processInbox(): string[] {
  const path = join(VAULT_HARNESS!, "Inbox.md");
  if (!existsSync(path)) { writeHarness(path, INBOX_HELP); return []; }
  const mtime = statSync(path).mtimeMs;
  const lines = readFileSync(path, "utf8").split("\n");
  const events: string[] = [];
  let changed = false;
  let inExample = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("Write a task as a checkbox")) inExample = true;
    if (line.trim() === "---") { inExample = false; continue; }
    if (inExample) continue;

    // Already queued: update when the task finishes.
    const q = line.match(/^(\s*)- \[ \] (.*?) ⏳ queued #(\d+)\s*$/);
    if (q) {
      const t = getTask(Number(q[3]));
      if (!t) continue;
      if (t.status === "done" || t.status === "failed") {
        const note = `Task ${t.id}`;
        writeHarness(join(VAULT_HARNESS!, "Results", `${note}.md`),
          `---\ntags: [harness/result]\ntask: ${t.id}\nprovider: ${t.provider}\nstatus: ${t.status}\nfolder: "${t.cwd.replace(homedir(), "~")}"\n---\n# ${cell(t.prompt)}\n\n${t.status === "done" ? t.result ?? "" : `**Failed:** ${t.error ?? ""}`}\n`);
        lines[i] = t.status === "done"
          ? `${q[1]}- [x] ${q[2]} ✅ [[Harness/Results/${note}|result]] (${t.provider})`
          : `${q[1]}- [ ] ${q[2]} ❌ failed — [[Harness/Results/${note}|details]]`;
        changed = true;
        events.push(`inbox #${t.id} ${t.status}`);
      }
      continue;
    }

    // New task.
    const m = line.match(/^(\s*)- \[ \] (.+)$/);
    if (!m || /⏳|✅|❌/.test(m[2])) continue;
    const { prompt, cwd, via } = parseInboxLine(m[2]);
    if (!prompt) continue;
    if (via && !PROVIDERS.some((p) => p.name === via)) continue;
    mkdirSync(cwd, { recursive: true });
    const id = addTask({ prompt, cwd, via });
    db.prepare("UPDATE tasks SET origin = 'inbox' WHERE id = ?").run(id);
    lines[i] = `${m[1]}- [ ] ${m[2].trim()} ⏳ queued #${id}`;
    changed = true;
    events.push(`inbox → queued #${id}: ${prompt.slice(0, 60)}`);
  }

  if (changed) {
    // If you edited the Inbox (e.g. on your phone) while we were reading it, leave it for the next round.
    if (statSync(path).mtimeMs !== mtime) return ["inbox changed while reading — will retry"];
    writeHarness(path, lines.join("\n"));
  }
  return events;
}

const briefName = (t: { updated_at: number }, name: string) => `${localDay(new Date(t.updated_at))} ${fileSafe(name)}`;

/** Called when any task finishes: scheduled results become notes in Harness/Briefs. */
export function onTaskFinished(t: { id: number; status: string; origin: string | null; result: string | null; error: string | null; provider: string | null; updated_at: number }): string[] {
  if (!VAULT_ON || !t.origin?.startsWith("schedule:") || t.status !== "done") return [];
  const name = t.origin.slice(9);
  const file = briefName(t, name);
  writeHarness(join(VAULT_HARNESS!, "Briefs", `${file}.md`),
    `---\ntags: [harness/brief]\nschedule: "${name.replace(/"/g, "'")}"\ntask: ${t.id}\nprovider: ${t.provider}\n---\n# ${name} — ${new Date(t.updated_at).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}\n\n${t.result ?? ""}\n`);
  return [`wrote Briefs/${file}.md`];
}

/** Refresh everything the harness owns in the vault. Call after a tracker scan. */
export function syncVault(): string[] {
  if (!VAULT_ON) return [];
  const out: string[] = [];
  out.push(...writeProjectNotes().map((f) => `wrote ${f}`));
  const d = writeDaily();
  if (d) out.push(`wrote ${d}`);
  out.push(...processInbox());
  return out;
}

export const vaultInfo = () => ({ on: VAULT_ON, vault: VAULT, harness: VAULT_HARNESS });
