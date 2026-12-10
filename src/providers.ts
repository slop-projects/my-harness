// Runs a task through one of the official, subscription-signed-in CLIs.
// Nothing here touches login tokens: each CLI uses its own sign-in.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, readdirSync, mkdirSync, realpathSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUN_TIMEOUT_MIN } from "./config.ts";
import { canSaveMemory } from "./staging.ts";

export type Outcome = "ok" | "limit" | "error" | "timeout";
export type RunResult = { outcome: Outcome; text: string; sessionId?: string; resetAt?: number };
export type RunOpts = { prompt: string; context: string; cwd: string; resumeSession?: string; model?: string; profile?: string | null; stage?: string };

/** Claude Code settings for "make" tasks: shell commands run in Claude's OS sandbox, which can only write the
 *  project folder (and temp), and only reach package/asset hosts. Only these tools are pre-approved. */
const MAKE_TOOLS = ["ffmpeg", "ffprobe", "say", "afconvert", "sips", "npm", "npx", "node", "ls", "mkdir", "cp", "mv", "rm",
  "cat", "head", "tail", "wc", "file", "find", "du", "echo", "pwd", "touch", "unzip", "tar"];
const MAKE_DOMAINS = ["registry.npmjs.org", "registry.yarnpkg.com", "storage.googleapis.com", "remotion.media", "github.com", "objects.githubusercontent.com"];
export const MAKE_SETTINGS = {
  sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, network: { allowedDomains: MAKE_DOMAINS } },
  permissions: { allow: [...MAKE_TOOLS.map((t) => `Bash(${t}:*)`), ...MAKE_DOMAINS.map((d) => `WebFetch(domain:${d})`)] },
};

/** The only folder outside the task folder agents may write: their memory drop folders (see staging.ts). */
// Write access to this run's own memory drop folder (data/agent-memory/task-N), never the whole drop area,
// and only for runs that may save memory.
const dropDir = (o: RunOpts) => (o.stage && canSaveMemory(o.profile) && existsSync(o.stage) ? realpathSync(o.stage) : null);
const dropArgs = (o: RunOpts, flag: string) => { const d = dropDir(o); return d ? [flag, d] : []; };

export type Provider = {
  name: "claude" | "codex" | "gemini";
  label: string;
  bin: () => string | undefined;
  run: (o: RunOpts) => Promise<RunResult>;
};

function which(cmd: string, extra: string[] = []): string | undefined {
  const r = spawnSync("/bin/sh", ["-lc", `command -v ${cmd}`], { encoding: "utf8" });
  const found = r.stdout.trim();
  if (found) return found;
  return extra.find((p) => existsSync(p));
}

const LIMIT_RE = /usage limit|rate.?limit|limit reached|hit your .{0,20}limit|out of usage|quota|resource_exhausted|too many requests|\b429\b|out of (credits|messages)|try again (later|at|in)/i;

/** Best-effort parse of "resets at 3pm" / "try again in 2 hours" / "resets in 45 minutes". */
export function parseReset(text: string, now = new Date()): number | undefined {
  const rel = text.match(/(?:in|after)\s+(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/i);
  if (rel) {
    const n = Number(rel[1]);
    return now.getTime() + (rel[2].toLowerCase().startsWith("h") ? n * 3600e3 : n * 60e3);
  }
  const abs = text.match(/reset[s]?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i);
  if (abs) {
    let h = Number(abs[1]) % 12;
    if (abs[3].toLowerCase() === "pm") h += 12;
    const d = new Date(now);
    d.setHours(h, Number(abs[2] ?? 0), 0, 0);
    if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return undefined;
}

/** A run that succeeded is ok, whatever its answer says — an answer can talk *about* usage limits.
 *  Only a failed run's error output is checked for limit wording. */
function classify(code: number | null, errorText: string, timedOut: boolean): Outcome {
  if (timedOut) return "timeout";
  if (code === 0) return "ok";
  return LIMIT_RE.test(errorText) ? "limit" : "error";
}

/** Make tasks prefer Homebrew's ffmpeg-full (it can draw text) when it's installed; it's keg-only, so not on PATH. */
function makeEnv(profile?: string | null): NodeJS.ProcessEnv {
  if (profile !== "make") return process.env;
  const full = ["/usr/local/opt/ffmpeg-full/bin", "/opt/homebrew/opt/ffmpeg-full/bin"].find((d) => existsSync(join(d, "ffmpeg")));
  return full ? { ...process.env, PATH: `${full}:${process.env.PATH ?? ""}` } : process.env;
}

function exec(bin: string, args: string[], cwd: string, stdin?: string, env: NodeJS.ProcessEnv = process.env): Promise<{ code: number | null; out: string; err: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "", timedOut = false;
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, RUN_TIMEOUT_MIN * 60e3);
    child.on("error", (e) => { err += String(e); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, out, err, timedOut }); });
    child.stdin.end(stdin ?? "");
  });
}

const fullPrompt = (o: RunOpts) => `${o.context}\n\n---\n\n## Task\n${o.prompt}`;

export const claude: Provider = {
  name: "claude",
  label: "Claude (Claude Code, your Claude plan)",
  bin: () => which("claude", [join(process.env.HOME ?? "", ".local/bin/claude")]),
  async run(o) {
    // --add-dir lets it write memory (the vault's Harness/ folder) but nothing else outside the task folder.
    // "triage" runs (classifying someone else's messages) get no tools, no MCP servers and no skills: they can only read the prompt and answer.
    const args = o.profile === "triage"
      ? ["-p", "--output-format", "json", "--permission-mode", "default", "--tools", "", "--strict-mcp-config", "--disable-slash-commands"]
      : ["-p", "--output-format", "json", "--permission-mode", "acceptEdits", ...dropArgs(o, "--add-dir")];
    if (o.model) args.push("--model", o.model);
    if (o.profile === "make") args.push("--settings", JSON.stringify(MAKE_SETTINGS));
    if (o.resumeSession) args.push("--resume", o.resumeSession);
    // Prompt goes on stdin so long memory context never hits argv limits.
    const r = await exec(this.bin()!, args, o.cwd, o.resumeSession ? `Continue the task where you left off.\n\n${o.prompt}` : fullPrompt(o), makeEnv(o.profile));
    let text = r.out, sessionId: string | undefined, isError = false;
    try {
      const j = JSON.parse(r.out.slice(r.out.indexOf("{")));
      text = j.result ?? "";
      sessionId = j.session_id;
      isError = !!j.is_error;
    } catch { text = r.out + r.err; }
    const outcome = classify(isError ? 1 : r.code, text + r.err, r.timedOut);
    return { outcome, text: text || r.err, sessionId, resetAt: outcome === "limit" ? parseReset(text + r.err) : undefined };
  },
};

export const codex: Provider = {
  name: "codex",
  label: "ChatGPT (Codex, your ChatGPT plan)",
  bin: () => which("codex", ["/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"]),
  async run(o) {
    const dir = mkdtempSync(join(tmpdir(), "harness-codex-"));
    const last = join(dir, "last.txt");
    const base = ["--json", "--skip-git-repo-check", "-s", "workspace-write", ...dropArgs(o, "--add-dir"), "-o", last];
    if (o.model) base.push("-m", o.model);
    // Make tasks need npm: let the sandbox reach the network (writes stay confined to the project folder).
    if (o.profile === "make") base.push("-c", "sandbox_workspace_write.network_access=true");
    const args = o.resumeSession
      ? ["exec", "resume", ...base, o.resumeSession, "-"]
      : ["exec", ...base, "-"];
    const r = await exec(this.bin()!, args, o.cwd, o.resumeSession ? `Continue the task where you left off.\n\n${o.prompt}` : fullPrompt(o), makeEnv(o.profile));
    const sessionId = r.out.match(/"thread_id"\s*:\s*"([^"]+)"/)?.[1];
    let text = existsSync(last) ? readFileSync(last, "utf8").trim() : "";
    rmSync(dir, { recursive: true, force: true });
    const errText = r.out.split("\n").filter((l) => /"type"\s*:\s*"(error|turn\.failed)"/.test(l)).join("\n") + r.err;
    if (!text) text = errText;
    const outcome = classify(r.code, errText || text, r.timedOut);
    return { outcome, text, sessionId, resetAt: outcome === "limit" ? parseReset(errText) : undefined };
  },
};

// Gemini runs through Google's official Antigravity CLI (agy), signed in with the same Google account
// as the Antigravity app. (Gemini CLI no longer accepts personal Google sign-ins.)
type AgyQuota = { exhausted: boolean; resetAt?: number; summary: string };

/** Ask agy how much quota is left. Exhausted buckets tell us exactly when Gemini is back. */
export function agyQuota(bin: string): AgyQuota | undefined {
  const r = spawnSync(bin, ["usage", "--json"], { encoding: "utf8", timeout: 30e3, env: process.env });
  try {
    const j = JSON.parse(r.stdout.slice(r.stdout.indexOf("{")));
    if (j.status !== "SUCCESS") return undefined;
    const buckets = (j.command?.data?.groups ?? []).flatMap((g: any) => g.buckets ?? []);
    const empty = buckets.filter((b: any) => b.remaining_fraction <= 0.001);
    const resetAt = empty.length ? Math.max(...empty.map((b: any) => Date.parse(b.reset_time))) : undefined;
    const summary = buckets.map((b: any) => `${b.window} ${Math.round(b.remaining_fraction * 100)}%`).join(", ");
    return { exhausted: empty.length > 0, resetAt, summary };
  } catch { return undefined; }
}

/** agy saves generated images in its own conversation folder; its file tools can't copy binary files out,
 *  so the harness copies them into the task folder itself. Waits a little in case generation is still finishing. */
export async function collectAgyImages(conversationId: string, dest: string, expectMore: boolean): Promise<string[]> {
  if (!/^[\w-]+$/.test(conversationId)) return [];
  const brain = join(process.env.HOME ?? "", ".gemini/antigravity-cli/brain", conversationId);
  const list = () => (existsSync(brain) ? readdirSync(brain).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)) : []);
  let seen = -1;
  for (let i = 0; i < (expectMore ? 12 : 1); i++) {
    const n = list().length;
    if (n === seen) break; // stable
    seen = n;
    if (expectMore) await new Promise((r) => setTimeout(r, 10e3));
  }
  const files = list();
  if (!files.length) return [];
  mkdirSync(dest, { recursive: true });
  const out: string[] = [];
  for (const f of files) {
    // "rocket_1796801300172.png" → "rocket.png" (keep the number if the short name is taken)
    const short = f.replace(/_\d{10,}(?=\.\w+$)/, "");
    const target = existsSync(join(dest, short)) ? f : short;
    copyFileSync(join(brain, f), join(dest, target));
    out.push(join(dest, target));
  }
  return out;
}

export const gemini: Provider = {
  name: "gemini",
  label: "Gemini (Antigravity CLI, your Google plan)",
  bin: () => which("agy", [join(process.env.HOME ?? "", ".local/bin/agy")]),
  async run(o) {
    const bin = this.bin()!;
    // agy takes the prompt as an argument (plain stdin isn't supported). accept-edits = file edits
    // auto-approved, anything riskier is refused; --add-dir lets it write the vault's Harness/ folder.
    // agy treats symlinked paths (/tmp → /private/tmp) as outside the workspace, so use real paths.
    const real = (d: string) => (existsSync(d) ? realpathSync(d) : d);
    const cwd = real(o.cwd), mem = dropDir(o);
    // Per-run permission rules (never saved): file writes only in the task folder and the memory drop folder.
    // Shell commands stay blocked, so say so up front and name the working folder explicitly.
    const note = `(Working folder: ${cwd}. "This folder" means the working folder. Use your file tools; shell commands are not available in this run.)`;
    const prompt = `${o.resumeSession ? `Continue the task where you left off.\n\n${o.prompt}` : fullPrompt(o)}\n\n${note}`;
    const settings = { permissions: { allow: [`write_file(${cwd})`, ...(mem ? [`write_file(${mem})`] : [])] } };
    const args = ["-p", prompt, "--output-format", "json", "--mode", "accept-edits", ...(mem ? ["--add-dir", mem] : []),
      "--settings", JSON.stringify(settings), "--print-timeout", `${RUN_TIMEOUT_MIN}m`];
    if (o.model) args.push("--model", o.model);
    if (o.resumeSession) args.push("--conversation", o.resumeSession);
    const r = await exec(bin, args, cwd);
    let text = r.out + r.err, sessionId: string | undefined, errored = r.code !== 0;
    try {
      const j = JSON.parse(r.out.slice(r.out.indexOf("{")));
      sessionId = j.conversation_id || undefined;
      if (j.status === "SUCCESS") { errored = false; text = (j.response ?? "").trim(); }
      else { errored = true; text = j.error || `${j.status}: ${j.response ?? ""}`; }
    } catch {}
    let outcome = classify(errored ? 1 : 0, errored ? text + r.err : "", r.timedOut);
    let resetAt = outcome === "limit" ? parseReset(text) : undefined;
    if (outcome === "error") {
      // agy reports quota errors generically, so check the quota itself.
      const q = agyQuota(bin);
      if (q?.exhausted) { outcome = "limit"; resetAt = q.resetAt; text = `Gemini quota used up (${q.summary}). ${text}`; }
    }
    return { outcome, text, sessionId, resetAt };
  },
};

export const PROVIDERS: Provider[] = [claude, codex, gemini];
export const byName = (n: string) => PROVIDERS.find((p) => p.name === n);

/** Quick readiness probe: installed and signed in. */
const readyCache = new Map<string, { ok: boolean; why: string }>();
const readyAt = new Map<string, number>();
/** Re-checked every 10 minutes, so a sign-in you fix while the daemon runs gets picked up. */
export function readiness(p: Provider): { ok: boolean; why: string } {
  if (readyCache.has(p.name) && Date.now() - (readyAt.get(p.name) ?? 0) < 10 * 60e3) return readyCache.get(p.name)!;
  const bin = p.bin();
  let res: { ok: boolean; why: string };
  if (!bin) res = { ok: false, why: "not installed" };
  else if (p.name === "codex") {
    const r = spawnSync(bin, ["login", "status"], { encoding: "utf8" });
    const s = (r.stdout + r.stderr).trim();
    res = /logged in/i.test(s) ? { ok: true, why: s } : { ok: false, why: "not signed in — run: codex login" };
  } else if (p.name === "gemini") {
    const q = agyQuota(bin);
    res = q
      ? { ok: true, why: `signed in (${q.summary} left)` }
      : { ok: false, why: "not signed in — run `agy` once and choose Google OAuth" };
  } else res = { ok: true, why: bin };
  readyCache.set(p.name, res);
  readyAt.set(p.name, Date.now());
  return res;
}
