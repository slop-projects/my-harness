// Run with: npm test. Uses a throwaway HARNESS_HOME, so it never touches your own data.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const home = realpathSync(mkdtempSync(join(tmpdir(), "orrery-test-")));
process.env.HARNESS_HOME = home;
process.env.HARNESS_VAULT = "";
const { db } = await import("../src/db.ts");
const { activity, gitState, openWork, projectLabel, saveGit, summary } = await import("../src/tracker.ts");

const DAY = 86400e3;
const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" });
function repo(name: string) {
  const dir = join(home, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "1");
  git(dir, "add", "."); git(dir, "commit", "-qm", "first");
  return dir;
}
let n = 0;
function session(o: { project: string; daysAgo: number; state?: string; source?: string; cwd?: string; last_prompt?: string }) {
  const id = `s-${++n}-aaaaaa`, at = Date.now() - o.daysAgo * DAY, source = o.source ?? "claude";
  db.prepare(`INSERT INTO sessions (key, source, session_id, cwd, project, title, last_prompt, started, last_activity, turns, lines_added, lines_removed, state)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, ?)`).run(`${source}:${id}`, source, id, o.cwd ?? o.project, o.project, null, o.last_prompt ?? "do it", at, at, o.state ?? "finished");
  return id;
}

let clean = "", dirty = "", local = "", ahead = "";
before(() => {
  const bare = join(home, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", bare]);
  const push = (d: string) => { git(d, "remote", "add", "origin", bare); git(d, "push", "-q", "origin", `main:${d.split("/").pop()}`); git(d, "fetch", "-q"); };
  clean = repo("clean"); push(clean);
  dirty = repo("dirty"); push(dirty); writeFileSync(join(dirty, "b.txt"), "2");
  local = repo("local-only");
  ahead = repo("ahead"); push(ahead);
  git(ahead, "switch", "-qc", "side"); writeFileSync(join(ahead, "c.txt"), "3"); git(ahead, "add", "."); git(ahead, "commit", "-qm", "side work"); git(ahead, "switch", "-q", "main");
  for (const d of [clean, dirty, local, ahead]) { session({ project: d, daysAgo: 1 }); saveGit(d); }
});
after(() => { db.close(); rmSync(home, { recursive: true, force: true }); });

test("gitState counts uncommitted files, unpushed commits on every branch, and whether there is a backup", () => {
  assert.deepEqual([gitState(clean).dirty, gitState(clean).unpushed, gitState(clean).remote], [0, 0, true]);
  assert.equal(gitState(dirty).dirty, 1);
  assert.equal(gitState(ahead).unpushed, 1);
  assert.deepEqual([gitState(local).remote, gitState(local).unpushed], [false, 0]);
});

test("open work lists projects that need something and leaves finished ones out", () => {
  const by = new Map(openWork().map((o) => [o.root, o]));
  assert.equal(by.has(clean), false);
  assert.equal(by.get(dirty)?.dirty, 1);
  assert.equal(by.get(ahead)?.unpushed, 1);
  assert.equal(by.get(local)?.remote, false);
});

test("a session stopped 20 days ago is open work, with its last ask, and comes first", () => {
  const id = session({ project: join(home, "stopped"), daysAgo: 20, state: "stopped", last_prompt: "Import the tomes" });
  const first = openWork()[0];
  assert.equal(first.session?.session_id, id);
  assert.equal(first.session?.last_prompt, "Import the tomes");
  assert.equal(summary(30).unfinished.some((s) => s.session_id === id), true);
});

test("a folder that was deleted is not reported as uncommitted or missing a backup", () => {
  const gone = repo("gone"); session({ project: gone, daysAgo: 2 }); saveGit(gone);
  rmSync(gone, { recursive: true });
  assert.equal(openWork().some((o) => o.root === gone), false);
});

test("activity has one entry per calendar day, oldest first, and leaves out Orrery's own runs", () => {
  const before = activity(7);
  assert.equal(before.length, 7);
  assert.equal(new Set(before.map((d) => d.day)).size, 7);
  assert.ok(before[0].day < before[6].day);
  session({ project: clean, daysAgo: 0, source: "gemini" }); session({ project: clean, daysAgo: 0, source: "harness" });
  const after = activity(7);
  assert.equal(after[6].gemini, before[6].gemini + 1);
  assert.equal(after[6].claude, before[6].claude);
});

test("a git repo inside a no-folder session is named after the repo", () => {
  const p = "/Users/x/Library/Application Support/Claude/scratch-workspaces/a/b/scratch-2026-01-01-abc123";
  assert.equal(projectLabel(p), "No-folder sessions");
  assert.equal(projectLabel(`${p}/my-game`), "My game");
});
