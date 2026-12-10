// Agents never write into the vault directly. Each task gets a drop folder in data/agent-memory/;
// after the run the harness files what it finds there into Harness/ itself:
//
//   MEMORY-new-facts.md  → new lines appended to MEMORY.md (duplicates skipped)
//   notes/<topic>.md     → Harness/notes/<topic>.md
//   Skills/<name>.md     → Harness/Skills/<name>.md
//
// Why: Claude Code refuses writes to paths with "~" (iCloud's vault path has "iCloud~md~obsidian"),
// and one gatekeeper is safer anyway: only .md files, only those two folders, size-capped, secrets scrubbed.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { DATA_DIR, MEMORY_DIR, VAULT_HARNESS } from "./config.ts";
import { redact, remember } from "./memory.ts";
import { writeHarness } from "./vault.ts";

export const STAGE_ROOT = join(DATA_DIR, "agent-memory");
// Runs driven by someone else's content (a WhatsApp message, a video, a triage) can't save memory or skills:
// a crafted message could otherwise plant a "fact" or skill that steers every later run.
export const UNTRUSTED_PROFILES = new Set(["triage", "watch", "wa-work"]);
export const canSaveMemory = (profile?: string | null) => !UNTRUSTED_PROFILES.has(profile ?? "");
const FACTS = "MEMORY-new-facts.md";
const SUBDIRS = ["notes", "Skills"];
const MAX_BYTES = 64 * 1024;

/** The drop folder for one task (same folder on retries, so a resumed run finds it again). */
export function makeStage(taskId: number): string {
  const dir = join(STAGE_ROOT, `task-${taskId}`);
  for (const s of SUBDIRS) mkdirSync(join(dir, s), { recursive: true });
  if (!existsSync(join(dir, FACTS))) writeFileSync(join(dir, FACTS), "");
  return dir;
}

function writeMemoryFile(path: string, content: string): boolean {
  if (VAULT_HARNESS) return writeHarness(path, content); // refuses anything outside Harness/
  const full = resolve(path);
  if (!full.startsWith(resolve(MEMORY_DIR) + sep)) throw new Error(`refusing to write outside memory: ${full}`);
  if (existsSync(full) && readFileSync(full, "utf8") === content) return false;
  writeFileSync(full, content);
  return true;
}

// Real files and folders only: a symlink planted in a drop folder could otherwise pull in a file from anywhere.
const isFile = (p: string) => existsSync(p) && lstatSync(p).isFile();
const isDir = (p: string) => existsSync(p) && lstatSync(p).isDirectory();

/** File what one task's agent left in its own drop folder into memory, then clear that folder. */
export function importStaged(taskId: number): string[] {
  const log: string[] = [];
  const index = join(MEMORY_DIR, "MEMORY.md");
  for (const task of [`task-${taskId}`]) {
    const dir = join(STAGE_ROOT, task);
    if (!isDir(dir)) continue;
    try {
      const factsFile = join(dir, FACTS);
      if (isFile(factsFile)) {
        let known = readFileSync(index, "utf8");
        for (const raw of readFileSync(factsFile, "utf8").split("\n")) {
          const line = redact(raw.replace(/^\s*[-*]\s*/, "").trim()).slice(0, 300);
          if (line.length < 4 || line.startsWith("#") || known.includes(line)) continue;
          remember(line);
          known += `\n${line}`;
          log.push(`memory: + ${line.slice(0, 80)}`);
        }
      }
      for (const sub of SUBDIRS) {
        const from = join(dir, sub);
        if (!isDir(from)) continue;
        for (const f of readdirSync(from)) {
          const src = join(from, f);
          if (!f.endsWith(".md") || !isFile(src)) continue;
          if (statSync(src).size > MAX_BYTES) { log.push(`skipped ${sub}/${f}: too large`); continue; }
          const name = basename(f).replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").replace(/^[.\s]+/, "").trim();
          if (!name || name === ".md") continue;
          const dest = join(MEMORY_DIR, sub, name);
          mkdirSync(join(MEMORY_DIR, sub), { recursive: true });
          const fresh = !existsSync(dest);
          if (writeMemoryFile(dest, redact(readFileSync(src, "utf8")))) log.push(`${fresh ? "new" : "updated"} ${sub === "Skills" ? "skill" : "note"}: ${name.replace(/\.md$/, "")}`);
        }
      }
      rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      log.push(`couldn't file ${task}: ${(e as Error).message}`);
    }
  }
  return log;
}

/** What agents are told about saving memory. */
export function memoryRules(stage: string): string {
  return `## Saving memory\nThe user's memory folder (${MEMORY_DIR}) is read-only for you. To save things, write into your drop folder; ` +
    `the harness files it into memory after you finish:\n` +
    `- A durable fact about the user or their projects: add a one-line "- fact" to ${join(stage, FACTS)}\n` +
    `- A longer note: ${join(stage, "notes")}/<topic>.md (Obsidian markdown; [[wikilinks]] are fine)\n` +
    `- A skill: ${join(stage, "Skills")}/<Short name>.md\n` +
    `To update an existing note or skill, write its complete new version there under the same file name. ` +
    `Never write anywhere else in the user's vault. Never save passwords, tokens or keys.`;
}
