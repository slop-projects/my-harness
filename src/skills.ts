// Skills: reusable how-to notes the harness writes for itself, kept in Harness/Skills/ in the vault.
// A skill that matches a task is put into that task's prompt, whichever subscription runs it.
//
//   ---
//   name: Ship a Roblox update
//   description: Use when publishing or testing a Roblox place update
//   ---
//   ## Steps
//   1. …
//   ## Gotchas
//   - …
//
// Skills get written three ways: agents save one when they work out a reusable procedure, the nightly
// "Skill review" schedule turns repeated work into skills, and you can ask (`h skill …`, Telegram /skill).
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MEMORY_DIR } from "./config.ts";
import { db } from "./db.ts";

export const SKILLS_DIR = join(MEMORY_DIR, "Skills");
mkdirSync(SKILLS_DIR, { recursive: true });

const ABOUT = join(SKILLS_DIR, "_About skills.md");
if (!existsSync(ABOUT)) writeFileSync(ABOUT, `# About skills

Each note in this folder is a skill: a short, reusable how-to the harness wrote for itself.
When a task matches a skill's name or description, the skill goes into that task's prompt,
on Claude, ChatGPT or Gemini alike. Notes starting with _ are ignored.

You can edit or delete any skill. To pause one without deleting it, add \`disabled: true\`
to its frontmatter.

Format:

    ---
    name: Short name
    description: Use when … (this line decides when the skill is used)
    ---
    ## Steps
    1. …
    ## Gotchas
    - …
`);

db.exec(`CREATE TABLE IF NOT EXISTS skill_uses (name TEXT PRIMARY KEY, uses INTEGER NOT NULL DEFAULT 0, last_used INTEGER)`);

export type Skill = { name: string; description: string; file: string; body: string; disabled: boolean };

const STOP = new Set("the a an and or to of in on for with is it this that be my me i you do make please can what how use when used using any".split(" "));
// Light stemming so "scripts"/"script" and "rendering"/"render" match.
const stem = (w: string) => w.replace(/(ing|ies|es|s)$/, (m) => (m === "ies" ? "y" : "")).replace(/(.)\1$/, "$1");
const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g)?.filter((w) => !STOP.has(w)).map(stem) ?? []);

const cache = new Map<string, { mtime: number; skill: Skill }>();

function parse(file: string): Skill {
  const text = readFileSync(file, "utf8");
  const fm = text.match(/^---\n([\s\S]*?)\n---\n?/);
  const field = (k: string) => fm?.[1].match(new RegExp(`^${k}:\\s*(.+)$`, "m"))?.[1].trim().replace(/^["']|["']$/g, "");
  const fallback = file.split("/").pop()!.replace(/\.md$/, "");
  return {
    name: field("name") ?? fallback,
    description: field("description") ?? "",
    file,
    body: (fm ? text.slice(fm[0].length) : text).trim(),
    disabled: /^(true|yes)$/i.test(field("disabled") ?? ""),
  };
}

export function listSkills(): Skill[] {
  if (!existsSync(SKILLS_DIR)) return [];
  const out: Skill[] = [];
  for (const f of readdirSync(SKILLS_DIR)) {
    if (!f.endsWith(".md") || f.startsWith("_")) continue;
    const file = join(SKILLS_DIR, f);
    const mtime = statSync(file).mtimeMs;
    let c = cache.get(file);
    if (!c || c.mtime !== mtime) { c = { mtime, skill: parse(file) }; cache.set(file, c); }
    out.push(c.skill);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Skills whose name/description fit the task. The description is what decides, like a trigger line. */
export function matchSkills(prompt: string, max = 2): Skill[] {
  const want = words(prompt);
  if (!want.size) return [];
  const scored = listSkills().filter((s) => !s.disabled).map((s) => {
    const name = words(s.name), desc = words(s.description);
    let score = 0, matched = 0;
    for (const w of want) {
      const n = name.has(w), d = desc.has(w);
      if (n) score += 3;
      if (d) score += 2;
      if (n || d) matched++;
    }
    return { s, score, matched };
  });
  // Need at least two distinct words in common, and either a good share of the prompt or a strong hit.
  return scored.filter((x) => x.matched >= 2 && (x.matched / want.size >= 0.25 || x.score >= 10))
    .sort((a, b) => b.score - a.score).slice(0, max).map((x) => x.s);
}

export function markUsed(names: string[]) {
  const st = db.prepare(`INSERT INTO skill_uses (name, uses, last_used) VALUES (?, 1, ?)
    ON CONFLICT(name) DO UPDATE SET uses = uses + 1, last_used = excluded.last_used`);
  for (const n of names) st.run(n, Date.now());
}

export function skillUses(): Map<string, { uses: number; last_used: number }> {
  const rows = db.prepare("SELECT name, uses, last_used FROM skill_uses").all() as any[];
  return new Map(rows.map((r) => [r.name, r]));
}

/** For prompts: one line per skill, so a reviewer can update instead of duplicating. */
export function skillsIndex(): string {
  const all = listSkills();
  if (!all.length) return "(no skills yet)";
  const uses = skillUses();
  return all.map((s) => `- ${s.name}${s.disabled ? " (disabled)" : ""} — ${s.description} [used ${uses.get(s.name)?.uses ?? 0}×] (${s.file})`).join("\n");
}

export const SKILL_FORMAT = `Skill file format (Markdown, one file per skill, saved as Skills/<Short name>.md in your drop folder — see "Saving memory"):
---
name: Short name
description: Use when … (one line; this decides when the skill gets used, so name the concrete situations and keywords)
---
## Steps
1. Concrete, ordered steps, with exact commands, paths, settings that worked
## Gotchas
- What went wrong before and how to avoid it`;

/** Context block: matching skills in full, plus the rule for writing new ones. */
export function skillsContext(prompt: string): string {
  const hits = matchSkills(prompt);
  if (hits.length) markUsed(hits.map((s) => s.name));
  const parts: string[] = [];
  if (hits.length) {
    parts.push("## Skills that match this task (follow them unless the task says otherwise)");
    for (const s of hits) parts.push(`### Skill: ${s.name}\n${s.description}\n\n${s.body.slice(0, 4000)}`);
  }
  parts.push(`## Skills rule\nIf, while doing this task, you work out a procedure that will clearly be useful again ` +
    `(a multi-step setup, a fix that took several tries, a workflow the user repeats), save it as a skill. ` +
    `First check the existing skills in ${SKILLS_DIR} (read-only for you); to improve one, save its complete new version under the same file name instead of adding a near-duplicate. ` +
    `Keep skills short and specific. Never put passwords, tokens or keys in a skill. Don't write a skill for one-off or trivial tasks.\n\n${SKILL_FORMAT}`);
  return parts.join("\n\n");
}

/** Prompt for a task that writes a skill on request. */
export function skillRequestPrompt(what: string): string {
  return `Write a reusable skill for: ${what}\n\n` +
    `Use what you know, the user's notes and recent work in your context, and (if useful) a quick look at the relevant docs. ` +
    `Existing skills — update one of these instead if it already covers this:\n${skillsIndex()}\n\n${SKILL_FORMAT}\n\n` +
    `Save the file, then reply with the skill's name and its description line.`;
}
