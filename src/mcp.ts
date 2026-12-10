// MCP servers for your agents. Orrery doesn't talk to MCP servers itself: each AI app keeps its own list,
// so this reads those lists and adds or removes a server in each app you pick, using the app's own
// `mcp` command where it has one (Claude Code, ChatGPT/Codex, Gemini/Antigravity) and its documented
// config file otherwise (Copilot, Cursor). Grok and Ollama have no MCP support Orrery can drive yet.
// Runs with argument lists, never a shell. Env values and headers are written to the app's config only:
// they never appear in the dashboard snapshot.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { PROVIDERS } from "./providers.ts";

export type Spec = { name: string; kind: "stdio" | "http"; command?: string; args?: string[]; url?: string; env?: Record<string, string>; headers?: Record<string, string> };
type Found = { name: string; kind: string; target: string };
type App = {
  name: string;
  list: (bin: string) => Found[];
  add: (bin: string, s: Spec) => void;
  remove: (bin: string, name: string) => void;
  /** Why an add would not carry everything over, if so. */
  limit?: (s: Spec) => string | undefined;
};

const APPN: Record<string, string> = { claude: "Claude", codex: "ChatGPT", gemini: "Gemini", copilot: "Copilot", cursor: "Cursor" };
const run = (bin: string, args: string[]) => execFileSync(bin, args, { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] });
const short = (s: Found["target"]) => s.length > 80 ? s.slice(0, 77) + "…" : s;
const describe = (c: any): Found["target"] => short(c?.url ? String(c.url).replace(/[?#].*$/, "") : [c?.command, ...(Array.isArray(c?.args) ? c.args : [])].filter(Boolean).join(" "));
const envPairs = (env: Spec["env"]) => Object.entries(env ?? {}).map(([k, v]) => `${k}=${v}`);
const headerPairs = (h: Spec["headers"]) => Object.entries(h ?? {}).map(([k, v]) => `${k}: ${v}`);

/** A JSON config file with an mcpServers object (Copilot CLI, Cursor). */
function jsonApp(name: string, file: string, entry: (s: Spec) => object): App {
  const read = () => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; } };
  const write = (d: any) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(d, null, 2)); };
  return {
    name,
    list: () => Object.entries(read().mcpServers ?? {}).map(([n, c]: [string, any]) => ({ name: n, kind: c?.url ? "http" : "stdio", target: describe(c) })),
    add: (_b, s) => { const d = read(); d.mcpServers = { ...d.mcpServers, [s.name]: entry(s) }; write(d); },
    remove: (_b, n) => { const d = read(); if (d.mcpServers) delete d.mcpServers[n]; write(d); },
  };
}

const APPS: App[] = [
  {
    name: "claude", // user scope, so it applies in every folder Orrery runs in
    list: () => { try { const d = JSON.parse(readFileSync(join(homedir(), ".claude.json"), "utf8")); return Object.entries(d.mcpServers ?? {}).map(([n, c]: [string, any]) => ({ name: n, kind: c?.type === "http" || c?.type === "sse" ? "http" : "stdio", target: describe(c) })); } catch { return []; } },
    add: (bin, s) => run(bin, s.kind === "http"
      ? ["mcp", "add", "-s", "user", "-t", "http", s.name, s.url!, ...headerPairs(s.headers).flatMap((h) => ["-H", h])]
      : ["mcp", "add", "-s", "user", "-t", "stdio", s.name, ...envPairs(s.env).flatMap((e) => ["-e", e]), "--", s.command!, ...(s.args ?? [])]),
    remove: (bin, n) => run(bin, ["mcp", "remove", "-s", "user", n]),
  },
  {
    name: "codex",
    list: (bin) => { try { return JSON.parse(run(bin, ["mcp", "list", "--json"])).filter((x: any) => x.enabled !== false).map((x: any) => ({ name: x.name, kind: x.transport?.type === "stdio" ? "stdio" : "http", target: describe(x.transport) })); } catch { return []; } },
    add: (bin, s) => run(bin, s.kind === "http" ? ["mcp", "add", s.name, "--url", s.url!] : ["mcp", "add", s.name, ...envPairs(s.env).flatMap((e) => ["--env", e]), "--", s.command!, ...(s.args ?? [])]),
    remove: (bin, n) => run(bin, ["mcp", "remove", n]),
    limit: (s) => s.kind === "http" && Object.keys(s.headers ?? {}).length ? "ChatGPT can't take custom headers here; sign in with `codex mcp login` instead" : undefined,
  },
  {
    name: "gemini", // the Antigravity CLI (agy): flags go before the name
    list: (bin) => { try { return run(bin, ["mcp", "list"]).split("\n").slice(1).map((l) => l.trim().split(/\s{2,}/)).filter((c) => c.length >= 4 && c[2] === "enabled").map((c) => ({ name: c[0], kind: c[1], target: short(c[3]) })); } catch { return []; } },
    add: (bin, s) => run(bin, s.kind === "http"
      ? ["mcp", "add", ...headerPairs(s.headers).flatMap((h) => ["--header", h]), s.name, s.url!]
      : ["mcp", "add", ...envPairs(s.env).flatMap((e) => ["--env", e]), s.name, "--", s.command!, ...(s.args ?? [])]),
    remove: (bin, n) => run(bin, ["mcp", "remove", n]),
  },
  jsonApp("copilot", join(homedir(), ".copilot", "mcp-config.json"), (s) => s.kind === "http"
    ? { type: "http", url: s.url, headers: s.headers ?? {}, tools: ["*"] }
    : { type: "local", command: s.command, args: s.args ?? [], env: s.env ?? {}, tools: ["*"] }),
  jsonApp("cursor", join(homedir(), ".cursor", "mcp.json"), (s) => s.kind === "http" ? { url: s.url, headers: s.headers ?? {} } : { command: s.command, args: s.args ?? [], env: s.env ?? {} }),
];

const installed = () => APPS.map((a) => ({ app: a, bin: PROVIDERS.find((p) => p.name === a.name)?.bin() })).filter((x): x is { app: App; bin: string } => !!x.bin);

// Listing runs two CLIs, and the snapshot is taken every few seconds while the phone page is open: cache it.
let cache: { at: number; value: ReturnType<typeof collect> } | undefined;
function collect() {
  const servers = new Map<string, { name: string; kind: string; target: string; apps: string[] }>();
  for (const { app, bin } of installed()) for (const f of app.list(bin)) {
    const s = servers.get(f.name) ?? { ...f, apps: [] };
    s.apps.push(app.name);
    servers.set(f.name, s);
  }
  return { apps: installed().map((x) => x.app.name), servers: [...servers.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}
export function mcpStatus() {
  if (!cache || Date.now() - cache.at > 5 * 60_000) cache = { at: Date.now(), value: collect() };
  return cache.value;
}

/** Check everything about a server before any app sees it. */
export function checkSpec(x: any): { spec?: Spec; error?: string } {
  const name = typeof x?.name === "string" ? x.name.trim() : "";
  if (!/^[A-Za-z0-9][\w-]{0,39}$/.test(name)) return { error: "name: letters, numbers, - and _ (up to 40)" };
  const pairs = (v: unknown, keyRe: RegExp, what: string) => {
    const out: Record<string, string> = {};
    for (const [k, val] of Object.entries(v && typeof v === "object" ? v : {})) {
      if (!keyRe.test(k) || typeof val !== "string" || val.length > 1000 || /[\r\n\u0000]/.test(val)) throw new Error(`check the ${what}`);
      out[k] = val;
    }
    if (Object.keys(out).length > 20) throw new Error(`too many ${what}`);
    return out;
  };
  try {
    if (x.kind === "http") {
      const u = new URL(String(x.url ?? ""));
      const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
      if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return { error: "the address must start with https://" };
      return { spec: { name, kind: "http", url: u.toString(), headers: pairs(x.headers, /^[A-Za-z0-9-]{1,60}$/, "headers") } };
    }
    if (x.kind !== "stdio") return { error: "pick command or web address" };
    const command = typeof x.command === "string" ? x.command.trim() : "";
    if (!/^[\w@./+~-]{1,300}$/.test(command)) return { error: "the command is the program to run, like npx or /path/to/server" };
    const args = Array.isArray(x.args) ? x.args : [];
    if (args.length > 30 || args.some((a: unknown) => typeof a !== "string" || a.length > 500 || /[\r\n\u0000]/.test(a))) return { error: "check the arguments" };
    return { spec: { name, kind: "stdio", command, args, env: pairs(x.env, /^[A-Za-z_][A-Za-z0-9_]{0,60}$/, "environment variables") } };
  } catch (e) { return { error: (e as Error).message.startsWith("check") || (e as Error).message.startsWith("too") ? (e as Error).message : "that address isn't valid" }; }
}

const errText = (e: unknown) => String((e as any)?.stderr || (e as Error)?.message || e).trim().split("\n").filter(Boolean).pop()?.slice(0, 200) ?? "failed";

/** Add one server to each app picked. Replaces a server of the same name. */
export function addServer(spec: Spec, apps: string[]): { ok?: boolean; error?: string; notes?: string[] } {
  const targets = installed().filter((x) => apps.includes(x.app.name));
  if (!targets.length) return { error: "pick at least one app" };
  const notes: string[] = [], done: string[] = [];
  for (const { app, bin } of targets) {
    try {
      const lim = app.limit?.(spec);
      if (lim) { notes.push(lim); continue; }
      try { if (app.list(bin).some((f) => f.name === spec.name)) app.remove(bin, spec.name); } catch {}
      try { app.add(bin, spec); }
      catch (e) {
        // ChatGPT saves a web server, then waits for you to sign in to it in the browser. Saved is what counts here.
        if (!app.list(bin).some((f) => f.name === spec.name)) throw e;
        notes.push(`${APPN[app.name] ?? app.name} saved it but wants you to sign in: run \`${app.name === "codex" ? "codex mcp login" : `${app.name} mcp login`} ${spec.name}\` in Terminal`);
      }
      done.push(app.name);
    } catch (e) { notes.push(`${APPN[app.name] ?? app.name}: ${errText(e)}`); }
  }
  cache = undefined;
  return done.length ? { ok: true, notes } : { error: notes.join("; ") || "nothing was added" };
}

export function removeServer(name: string, apps?: string[]): { ok?: boolean; error?: string } {
  if (!/^[A-Za-z0-9][\w-]{0,39}$/.test(name)) return { error: "bad name" };
  const errors: string[] = [];
  for (const { app, bin } of installed()) {
    if (apps && !apps.includes(app.name)) continue;
    try { if (app.list(bin).some((f) => f.name === name)) app.remove(bin, name); } catch (e) { errors.push(`${app.name}: ${errText(e)}`); }
  }
  cache = undefined;
  return errors.length ? { error: errors.join("; ") } : { ok: true };
}

/** One-click starting points the page offers. They fill the form; nothing is added until you confirm. */
export const PRESETS: Spec[] = [
  { name: "playwright", kind: "stdio", command: "npx", args: ["-y", "@playwright/mcp@latest"] },
  { name: "context7", kind: "http", url: "https://mcp.context7.com/mcp" },
  { name: "filesystem", kind: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", join(homedir(), "Documents")] },
];
