// Usage: how many tokens your agents used, and what the same work would cost at API list prices.
// Everything is read from the logs Claude Code and Codex already keep on this Mac. Counts are stored in the
// harness database, so totals survive when an app deletes its old logs. Your plans don't bill this way:
// the dollar figures are a comparison, not a charge.
import { spawn } from "node:child_process";
import { createReadStream, readdirSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "./db.ts";
import { PROVIDERS } from "./providers.ts";
import { projectLabel, projectRoot } from "./tracker.ts";

// ---------- prices ----------
// Dollars per million tokens: [input, short cache write, long cache write, cache read, output].
// Claude writes last 5 minutes or 1 hour; OpenAI's last 30 minutes or 12 hours.
// To update: change the numbers and the date. Past usage is re-priced too, because only tokens are stored.
//   https://platform.claude.com/docs/en/about-claude/pricing
//   https://developers.openai.com/api/docs/pricing
export const PRICES_CHECKED = "2026-12-22";
type Rate = [number, number, number, number, number];
type Price = { rate: Rate; long?: { over: number; rate: Rate } };
const claude = (input: number, read: number, output: number): Rate => [input, input * 1.25, input * 2, read, output];
const OPENAI_LONG = 272_000;
const openai = (input: number, read: number, output: number): Price => ({
  rate: claude(input, read, output),
  long: { over: OPENAI_LONG, rate: claude(input * 2, read * 2, output * 1.5) },
});
const flat = (input: number, read: number, output: number): Price => ({ rate: claude(input, read, output) });
export const PRICES: Record<string, Price> = {
  "claude-fable-5-2": flat(8, 0.2, 40), "claude-fable-5-1": flat(10, 0.25, 50), "claude-fable-5": flat(10, 1, 50),
  "claude-opus-5-6": flat(4, 0.2, 20), "claude-opus-5-5": flat(4, 0.2, 20), "claude-opus-5": flat(5, 0.5, 25),
  "claude-opus-4-8": flat(5, 0.5, 25), "claude-opus-4-7": flat(5, 0.5, 25), "claude-opus-4-6": flat(5, 0.5, 25), "claude-opus-4-5": flat(5, 0.5, 25),
  "claude-opus-4-1": flat(15, 1.5, 75), "claude-opus-4": flat(15, 1.5, 75),
  "claude-sonnet-5-6": flat(2, 0.1, 10), "claude-sonnet-5-5": flat(2, 0.1, 10), "claude-sonnet-5": flat(2, 0.2, 10),
  "claude-sonnet-4-6": flat(3, 0.3, 15), "claude-sonnet-4-5": flat(3, 0.3, 15), "claude-sonnet-4": flat(3, 0.3, 15),
  "claude-haiku-5-5": { rate: claude(0.1, 0.01, 0.5), long: { over: 100_000, rate: claude(0.5, 0.05, 2.5) } },
  "claude-haiku-4-5": flat(1, 0.1, 5),
  "gpt-6.3-astra": openai(8, 0.4, 40), "gpt-6.2-astra": openai(8, 0.4, 40), "gpt-6-astra": openai(10, 1, 50),
  "gpt-6.2-sol": openai(2, 0.1, 10), "gpt-6.1-sol": openai(2, 0.1, 10), "gpt-6-sol": openai(2, 0.2, 10),
  "gpt-6.1-terra": openai(1, 0.05, 5), "gpt-6-luna": openai(0.1, 0.01, 0.5),
  "gpt-5.6-sol": openai(5, 0.5, 30), "gpt-5.6-terra": openai(2, 0.2, 12), "gpt-5.6-luna": openai(0.2, 0.02, 1.2),
};
const SEARCH = 10 / 1000; // Claude web search, per search
const BANDS = [100_000, OPENAI_LONG]; // where any model's long-prompt price can start

/** "claude-haiku-4-5-20251001[1m]" → "claude-haiku-4-5" */
export const modelId = (m: string) => m.replace(/\[.*\]$/, "").replace(/-\d{8}$/, "");
/** "claude-opus-5-5" → "Opus 5.5", "gpt-6-sol" → "GPT-6 Sol" */
export function modelName(m: string) {
  const c = m.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?$/);
  if (c) return `${c[1][0].toUpperCase()}${c[1].slice(1)} ${c[2]}${c[3] ? "." + c[3] : ""}`;
  return m.replace(/^gpt-/, "GPT-").replace(/-([a-z])/g, (_, x) => " " + x.toUpperCase());
}

export type Tokens = { input: number; short: number; long: number; read: number; output: number; searches?: number };
/** What these tokens cost on the API, or null when the model isn't in the price list. `prompt` is the size of one request. */
export function apiCost(model: string, t: Tokens, prompt = t.input + t.short + t.long + t.read, o: { fast?: boolean; us?: boolean } = {}): number | null {
  const p = PRICES[modelId(model)];
  if (!p) return null;
  const r = p.long && prompt > p.long.over ? p.long.rate : p.rate;
  const x = (o.fast ? 2 : 1) * (o.us ? 1.1 : 1);
  // Fast mode doubles every token price. US-only processing adds 10%. Searches cost the same either way.
  return ((t.input * r[0] + t.short * r[1] + t.long * r[2] + t.read * r[3] + t.output * r[4]) * x) / 1e6 + (t.searches ?? 0) * SEARCH;
}

// ---------- reading the logs ----------
db.exec(`
CREATE TABLE IF NOT EXISTS usage_requests (
  id TEXT PRIMARY KEY, source TEXT NOT NULL, model TEXT NOT NULL, at INTEGER NOT NULL, project TEXT,
  input INTEGER NOT NULL, short INTEGER NOT NULL, long INTEGER NOT NULL, read INTEGER NOT NULL, output INTEGER NOT NULL,
  searches INTEGER NOT NULL DEFAULT 0, fast INTEGER NOT NULL DEFAULT 0, us INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS usage_at ON usage_requests(at);
CREATE TABLE IF NOT EXISTS usage_files (file TEXT PRIMARY KEY, bytes INTEGER NOT NULL, state TEXT);
CREATE TABLE IF NOT EXISTS usage_limits (source TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL);
`);
type Row = { id: string; source: string; model: string; at: number; project: string | null; fast: number; us: number } & Required<Tokens>;
type State = { model?: string; cwd?: string; total?: number };

const n = (v: unknown) => (typeof v === "number" && v > 0 ? Math.round(v) : 0);
const root = (cwd: unknown) => (typeof cwd === "string" && cwd ? projectRoot(cwd) : null);

/** One line of a Claude Code log. A reply is logged once per block, always with the same id, so ids must be de-duplicated. */
export function claudeLine(line: string): Row | undefined {
  const j = JSON.parse(line), m = j.message, u = m?.usage;
  if (j.type !== "assistant" || !u || !m.id || !m.model || m.model === "<synthetic>") return undefined;
  const made = n(u.cache_creation_input_tokens), long = Math.min(made, n(u.cache_creation?.ephemeral_1h_input_tokens));
  return { id: m.id, source: "claude", model: modelId(m.model), at: Date.parse(j.timestamp) || 0, project: root(j.cwd),
    input: n(u.input_tokens), short: made - long, long, read: n(u.cache_read_input_tokens), output: n(u.output_tokens),
    searches: n(u.server_tool_use?.web_search_requests), fast: u.speed === "fast" ? 1 : 0, us: u.inference_geo === "us" ? 1 : 0 };
}

/** One line of a Codex log. The model and folder come from earlier lines, so they travel in `state`. */
export function codexLine(line: string, state: State): Row | undefined {
  const j = JSON.parse(line), p = j.payload;
  if (j.type === "session_meta" || j.type === "turn_context") {
    if (typeof p?.cwd === "string") state.cwd = p.cwd;
    if (typeof p?.model === "string") state.model = p.model;
    return undefined;
  }
  if (p?.type !== "token_count") return undefined;
  if (p.rate_limits) saveCodexLimits(p.rate_limits, Date.parse(j.timestamp) || 0);
  const u = p.info?.last_token_usage, total = n(p.info?.total_token_usage?.total_tokens);
  if (!u || total === state.total) return undefined; // the same count is sometimes sent twice
  state.total = total;
  const read = n(u.cached_input_tokens), short = n(u.cache_write_input_tokens);
  return { id: `codex:${j.timestamp}:${total}`, source: "codex", model: modelId(state.model ?? "unknown"), at: Date.parse(j.timestamp) || 0, project: root(state.cwd),
    input: Math.max(0, n(u.input_tokens) - read - short), short, long: 0, read, output: n(u.output_tokens), searches: 0, fast: 0, us: 0 };
}

function* logs(dir: string, depth: number): Generator<string> {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.isDirectory() && depth > 0) yield* logs(join(dir, e.name), depth - 1);
    else if (e.isFile() && e.name.endsWith(".jsonl")) yield join(dir, e.name);
  }
}

const getFile = db.prepare("SELECT bytes, state FROM usage_files WHERE file = ?");
const putFile = db.prepare("INSERT OR REPLACE INTO usage_files (file, bytes, state) VALUES (?, ?, ?)");
const putRow = db.prepare(`INSERT INTO usage_requests (id, source, model, at, project, input, short, long, read, output, searches, fast, us)
  VALUES (:id, :source, :model, :at, :project, :input, :short, :long, :read, :output, :searches, :fast, :us)
  ON CONFLICT(id) DO UPDATE SET output = excluded.output, searches = excluded.searches WHERE excluded.output > output`);

/** Read what was added to one log since last time. Logs only ever grow; one that shrank is read again from the start. */
async function readLog(file: string, source: "claude" | "codex") {
  const size = statSync(file).size, seen = getFile.get(file) as { bytes: number; state: string | null } | undefined;
  if (seen?.bytes === size) return 0;
  const start = seen && seen.bytes < size ? seen.bytes : 0;
  const state: State = start && seen?.state ? JSON.parse(seen.state) : {};
  const wanted = source === "claude" ? ['"usage"'] : ['"token_count"', '"turn_context"', '"session_meta"'];
  const rows: Row[] = [];
  let rest: Buffer = Buffer.alloc(0), done = start;
  for await (const chunk of createReadStream(file, { start, highWaterMark: 1 << 20 })) {
    const buf: Buffer = rest.length ? Buffer.concat([rest, chunk as Buffer]) : (chunk as Buffer);
    let i = 0;
    for (let j = buf.indexOf(10, i); j >= 0; j = buf.indexOf(10, i)) {
      const line = buf.subarray(i, j);
      done += j + 1 - i; i = j + 1;
      if (!wanted.some((w) => line.includes(w))) continue;
      try { const r = source === "claude" ? claudeLine(line.toString("utf8")) : codexLine(line.toString("utf8"), state); if (r?.at) rows.push(r); } catch { /* not JSON */ }
    }
    rest = buf.subarray(i); // a half-written last line waits for next time
  }
  // Counts and the position they were read to are saved together, or not at all.
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const r of rows) putRow.run(r as any);
    putFile.run(file, done, source === "codex" ? JSON.stringify(state) : null);
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  return rows.length;
}

export async function scanUsage(home = homedir()) {
  let added = 0;
  // Claude keeps helper agents' logs two folders below the session's own.
  for (const f of logs(join(home, ".claude/projects"), 4)) added += await readLog(f, "claude").catch(() => 0);
  for (const f of logs(join(home, ".codex/sessions"), 4)) added += await readLog(f, "codex").catch(() => 0);
  memo = undefined;
  return added;
}

// ---------- plan limits ----------
export type Limit = { name: string; used: number; resets?: string; resetAt?: number };
const saveLimits = (source: string, limits: Limit[], at = Date.now()) => {
  if (limits.length) db.prepare("INSERT INTO usage_limits (source, at, data) VALUES (?, ?, ?) ON CONFLICT(source) DO UPDATE SET at = excluded.at, data = excluded.data WHERE excluded.at >= at")
    .run(source, at, JSON.stringify(limits));
};
const windowName = (minutes: number) => (minutes >= 10080 ? "Week" : minutes % 60 ? `${minutes} minutes` : `${minutes / 60} hours`);
function saveCodexLimits(r: any, at: number) {
  saveLimits("codex", [r.primary, r.secondary].filter((w) => typeof w?.used_percent === "number")
    .map((w) => ({ name: windowName(n(w.window_minutes)), used: w.used_percent, resetAt: n(w.resets_at) * 1000 })), at);
}
/** "Current session: 59% used · 34m of 5h · resets Dec 22 at 11pm (America/New_York)" */
export function claudeLimits(text: string): Limit[] {
  return [...text.matchAll(/^Current ([^:\n]+): (\d+(?:\.\d+)?)% used([^\n]*)/gm)].map(([, name, used, tail]) => ({
    name: name === "session" ? "5 hours" : name === "week (all models)" ? "Week" : name.replace(/^week \((.+)\)$/, "Week, $1"),
    used: Number(used), resets: tail.match(/resets ([^(·]+)/)?.[1].trim(),
  }));
}
export function geminiLimits(j: any): Limit[] {
  return (j?.command?.data?.groups ?? []).flatMap((g: any) => g.buckets ?? []).filter((b: any) => typeof b.remaining_fraction === "number")
    .map((b: any) => ({ name: b.window === "weekly" ? "Week" : String(b.window).replace(/^(\d+)h$/, "$1 hours"), used: Math.round((1 - b.remaining_fraction) * 1000) / 10, resetAt: Date.parse(b.reset_time) || undefined }))
    .sort((a: Limit, b: Limit) => Number(a.name === "Week") - Number(b.name === "Week"));
}

const ask = (bin: string, args: string[]) => new Promise<string>((done) => {
  let out = "";
  const p = spawn(bin, args, { cwd: tmpdir(), stdio: ["ignore", "pipe", "ignore"], timeout: 60e3 });
  p.stdout.on("data", (d) => { out += d; });
  p.on("error", () => done(""));
  p.on("close", () => done(out));
});
const parse = (s: string) => { try { return JSON.parse(s.slice(s.indexOf("{"))); } catch { return undefined; } };
let asking: Promise<unknown> | null = null;
/** Ask Claude and Gemini how full your plan is (asking uses none of it). ChatGPT's figure comes from its logs. */
export function refreshLimits(maxAge = 30 * 60e3) {
  const stale = (s: string) => Date.now() - ((db.prepare("SELECT at FROM usage_limits WHERE source = ?").get(s) as { at: number } | undefined)?.at ?? 0) > maxAge;
  const bin = (s: string) => { try { return PROVIDERS.find((p) => p.name === s)?.bin(); } catch { return undefined; } };
  return (asking ??= Promise.all([
    stale("claude") && bin("claude") && ask(bin("claude")!, ["-p", "/usage", "--output-format", "json", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence"])
      .then((s) => saveLimits("claude", claudeLimits(String(parse(s)?.result ?? "")))),
    stale("gemini") && bin("gemini") && ask(bin("gemini")!, ["usage", "--json"]).then((s) => saveLimits("gemini", geminiLimits(parse(s)))),
  ]).catch(() => {}).finally(() => { asking = null; }));
}

// ---------- totals for the page ----------
export const USAGE_RANGES = ["1", "7", "14", "30", "all"] as const;
type Sum = { cost: number; tokens: number; requests: number };
export type ModelUse = Sum & { model: string; source: string; priced: boolean; input: number; write: number; read: number; output: number };
export type UsageRange = Sum & { unpriced: number; models: ModelUse[]; projects: (Sum & { label: string })[] };
export type Usage = {
  checked: string; since: number | null; ranges: Record<string, UsageRange>;
  days: { day: string; claude: number; codex: number }[];
  limits: { source: string; at: number; limits: Limit[] }[];
};
let memo: { at: number; day: string; value: Usage } | undefined;
const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const daysAgo = (k: number) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - k); };
const cents = (x: number) => Math.round(x * 1e4) / 1e4;

export function usage(): Usage {
  const today = dayKey(new Date());
  if (memo && memo.day === today && Date.now() - memo.at < 60e3) return memo.value;
  // Prices are the same for every request in a group, so summing first and pricing after is exact.
  const groups = db.prepare(`SELECT date(at / 1000, 'unixepoch', 'localtime') day, source, model, project, fast, us,
      (input + short + long + read > ${BANDS[0]}) + (input + short + long + read > ${BANDS[1]}) band,
      count(*) requests, sum(input) input, sum(short) short, sum(long) long, sum(read) read, sum(output) output, sum(searches) searches
    FROM usage_requests GROUP BY 1, 2, 3, 4, 5, 6, 7`).all() as any[];
  const labels = new Map<string | null, string>();
  const label = (p: string | null) => { if (!labels.has(p)) labels.set(p, p ? projectLabel(p) : "Other"); return labels.get(p)!; };
  const priced = groups.map((g) => ({ ...g, cost: apiCost(g.model, g, g.band ? BANDS[g.band - 1] + 1 : 0, { fast: !!g.fast, us: !!g.us }), tokens: g.input + g.short + g.long + g.read + g.output, label: label(g.project) }));
  const ranges: Record<string, UsageRange> = {};
  for (const r of USAGE_RANGES) {
    const from = r === "all" ? "" : dayKey(daysAgo(Number(r) - 1));
    const models = new Map<string, ModelUse>(), projects = new Map<string, Sum & { label: string }>();
    const sum: UsageRange = { cost: 0, tokens: 0, requests: 0, unpriced: 0, models: [], projects: [] };
    for (const g of priced) {
      if (g.day < from) continue;
      const m = models.get(g.model) ?? { model: modelName(g.model), source: g.source, priced: g.cost !== null, cost: 0, tokens: 0, requests: 0, input: 0, write: 0, read: 0, output: 0 };
      const p = projects.get(g.label) ?? { label: g.label, cost: 0, tokens: 0, requests: 0 };
      for (const x of [sum, m, p]) { x.cost += g.cost ?? 0; x.tokens += g.tokens; x.requests += g.requests; }
      m.input += g.input; m.write += g.short + g.long; m.read += g.read; m.output += g.output;
      if (g.cost === null) sum.unpriced += g.requests;
      models.set(g.model, m); projects.set(g.label, p);
    }
    const by = (a: Sum, b: Sum) => b.cost - a.cost || b.tokens - a.tokens;
    const round = <T extends Sum>(x: T): T => ({ ...x, cost: cents(x.cost) });
    ranges[r] = round({ ...sum, models: [...models.values()].sort(by).map(round), projects: [...projects.values()].sort(by).slice(0, 12).map(round) });
  }
  const perDay = new Map<string, { claude: number; codex: number }>();
  for (const g of priced) { const d = perDay.get(g.day) ?? { claude: 0, codex: 0 }; d[g.source as "claude" | "codex"] += g.cost ?? 0; perDay.set(g.day, d); }
  const first = (db.prepare("SELECT min(at) at FROM usage_requests").get() as { at: number | null }).at;
  const value: Usage = {
    checked: PRICES_CHECKED, since: first, ranges,
    days: Array.from({ length: 90 }, (_, i) => { const day = dayKey(daysAgo(89 - i)), d = perDay.get(day); return { day, claude: cents(d?.claude ?? 0), codex: cents(d?.codex ?? 0) }; }),
    limits: (db.prepare("SELECT source, at, data FROM usage_limits").all() as any[]).map((l) => ({ source: l.source, at: l.at, limits: JSON.parse(l.data) })),
  };
  memo = { at: Date.now(), day: today, value };
  return value;
}
