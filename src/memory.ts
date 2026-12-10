// Memory that survives across tasks and providers without stuffing every prompt.
//
//   <memory>/MEMORY.md        - short always-loaded index of facts (one line each)
//   <memory>/notes/*.md       - longer notes the agents write
//   <memory>/journal/DATE.md  - automatic log of every finished task
//
// <memory> is the vault's Harness/ folder when a vault is set (so it syncs to your phone),
// otherwise ./memory. With a vault, the whole vault is also searched for notes relevant to
// each task — read-only; agents may only write under Harness/.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { HOME, MEMORY_DIR, VAULT, VAULT_ON } from "./config.ts";
import { skillsContext } from "./skills.ts";
import { memoryRules } from "./staging.ts";

const INDEX = join(MEMORY_DIR, "MEMORY.md");
const NOTES = join(MEMORY_DIR, "notes");
const JOURNAL = join(MEMORY_DIR, "journal");
for (const d of [MEMORY_DIR, NOTES, JOURNAL]) mkdirSync(d, { recursive: true });

// First run with a vault: carry over anything already in the local memory folder.
if (VAULT_ON) {
  const old = join(HOME, "memory");
  if (existsSync(join(old, "MEMORY.md")) && !existsSync(INDEX)) copyFileSync(join(old, "MEMORY.md"), INDEX);
  for (const sub of ["notes", "journal"]) {
    const from = join(old, sub);
    if (!existsSync(from)) continue;
    for (const f of readdirSync(from)) if (!existsSync(join(MEMORY_DIR, sub, f))) copyFileSync(join(from, f), join(MEMORY_DIR, sub, f));
  }
}
if (!existsSync(INDEX)) writeFileSync(INDEX, "# Memory\n\nFacts about me and my work. One line each.\n\n");

const STOP = new Set("the a an and or to of in on for with is it this that be my me i you do make please can what how".split(" "));
const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g)?.filter((w) => !STOP.has(w)) ?? []);

/** Add a one-line fact to the index. */
export function remember(fact: string) {
  appendFileSync(INDEX, `- ${fact.trim()}\n`);
}

// ---------- vault-wide search ----------
// Folders whose contents are generated or noise, so never used as context.
const SKIP_DIRS = new Set([".obsidian", ".trash", ".git", "node_modules"]);
const SKIP_UNDER_HARNESS = new Set(["journal", "Projects", "Daily", "Results", "Briefs", "Skills"]); // skills are matched separately

type Doc = { path: string; rel: string; mtime: number; title: Set<string>; body: Set<string>; text: string };
const docCache = new Map<string, Doc>();

function* mdFiles(dir: string, root: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      const rel = relative(root, p);
      if (rel.startsWith("Harness/") && SKIP_UNDER_HARNESS.has(rel.split("/")[1])) continue;
      yield* mdFiles(p, root);
    } else if (e.name.endsWith(".md")) yield p;
  }
}

/** Notes (vault-wide, or the local notes folder without a vault) that best match the task. */
export function searchNotes(prompt: string, max = 4): { rel: string; text: string; score: number }[] {
  const root = VAULT_ON ? VAULT! : NOTES;
  const want = words(prompt);
  if (!want.size) return [];
  const hits: { rel: string; text: string; score: number }[] = [];
  for (const path of mdFiles(root, root)) {
    if (path === INDEX) continue; // always included anyway
    const mtime = statSync(path).mtimeMs;
    let d = docCache.get(path);
    if (!d || d.mtime !== mtime) {
      const text = readFileSync(path, "utf8");
      const rel = relative(root, path);
      d = { path, rel, mtime, text, title: words(rel), body: words(text.slice(0, 20000)) };
      docCache.set(path, d);
    }
    let score = 0;
    for (const w of want) { if (d.title.has(w)) score += 3; if (d.body.has(w)) score += 1; }
    if (score >= 2 && d.text.trim()) hits.push({ rel: d.rel, text: d.text, score });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, max);
}

export function recentJournal(days = 2, maxChars = 3000): string {
  const files = readdirSync(JOURNAL).filter((f) => f.endsWith(".md")).sort().slice(-days);
  const text = files.map((f) => readFileSync(join(JOURNAL, f), "utf8")).join("\n");
  return text.length > maxChars ? "…" + text.slice(-maxChars) : text;
}

/** Blank out secret-looking link parameters and keys before vault text leaves this Mac. */
export function redact(t: string): string {
  return t
    .replace(/([?&](?:[a-z_]*token|[a-z_]*key|secret|sig|signature|password|pwd|auth|code|fbclid|gclid)=)[^&\s)\]]+/gi, "$1[removed]")
    .replace(/\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|xox[abpr]-[A-Za-z0-9-]{10,})\b/g, "[removed key]");
}

/** The context block prepended to every task, whichever provider runs it. */
export function buildContext(prompt: string, stage: string | null): string {
  const parts = ["## Your memory (from the harness)", readFileSync(INDEX, "utf8").trim()];
  const notes = searchNotes(prompt);
  if (notes.length) {
    parts.push(VAULT_ON ? "## Relevant notes from the user's Obsidian vault" : "## Relevant notes");
    for (const n of notes) parts.push(`### ${n.rel}\n${redact(n.text).slice(0, 3500)}`);
  }
  const j = recentJournal();
  if (j.trim()) parts.push("## Recent work (journal)", j);
  parts.push(skillsContext(prompt));
  if (VAULT_ON) parts.push(`## Vault rule\nThe user's Obsidian vault is at ${VAULT}. It is READ-ONLY for you: never create, edit, move or delete anything in it.`);
  parts.push(stage ? memoryRules(stage) : "## Memory\nThis run can't save memory, notes or skills. Don't try.");
  return parts.join("\n\n");
}

/** YYYY-MM-DD in local time (toISOString would use UTC and roll over at 7pm Eastern). */
export const localDay = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Log a finished task so later tasks (on any provider) know it happened. */
export function journal(entry: { id: number; provider: string; cwd: string; prompt: string; outcome: string; result: string }) {
  const day = localDay();
  const time = new Date().toTimeString().slice(0, 5);
  const summary = entry.result.replace(/\s+/g, " ").slice(0, 400);
  appendFileSync(
    join(JOURNAL, `${day}.md`),
    `- ${time} #${entry.id} [${entry.provider}] ${entry.outcome} — ${entry.prompt.slice(0, 120)} (in ${entry.cwd})\n  → ${summary}\n`,
  );
}
