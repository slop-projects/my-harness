// Dashboard: http://127.0.0.1:4777 on this Mac, and optionally the same page hosted on Vercel (see remote.ts).
// Both read one snapshot() and send the same actions through runAction().
// Locally, actions need a token that's generated each launch and embedded in the page, and the server only
// answers to 127.0.0.1/localhost, so other websites open in your browser can't read it or press its buttons.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DATA_DIR, INBOX_WORKDIR, VAULT_ON } from "./config.ts";
import { bankStatus, connectBank, disconnectBank, importStatement, readMoney, setAccount, setAuto, syncBank, writeMoney } from "./bank.ts";
import { addTask, cooldownUntil, listTasks, updateTask } from "./db.ts";
import { PRESETS, addServer, checkSpec, mcpStatus, removeServer } from "./mcp.ts";
import { PROVIDERS, ollamaModels, readiness } from "./providers.ts";
import { listSkills, skillRequestPrompt, skillUses } from "./skills.ts";
import { activity, getSession, openWork, projectLabel, renameProject, scan, summary } from "./tracker.ts";
import { refreshLimits, scanUsage, usage } from "./usage.ts";
import { syncVault } from "./vault.ts";
import { wake } from "./wake.ts";

export const PAGE = join(dirname(fileURLToPath(import.meta.url)), "dashboard.html");
export const RANGES = [1, 7, 14, 30] as const;

const tilde = (p: string) => p.split(homedir()).join("~");
let scanning: Promise<unknown> | null = null;
export const rescan = () => (scanning ??= scan().then(() => { void refreshLimits(2 * 60e3); return scanUsage(); }).then(() => syncVault()).finally(() => (scanning = null)));

// Models the page offers when you long-press a subscription. Names are what each CLI's --model accepts.
export const MODELS: Record<string, { id: string; label: string; note: string }[]> = {
  claude: [
    { id: "fable", label: "Fable", note: "Newest and strongest" },
    { id: "opus", label: "Opus", note: "Deep work and long tasks" },
    { id: "sonnet", label: "Sonnet", note: "Fast and capable" },
    { id: "haiku", label: "Haiku", note: "Quickest, saves limits" },
  ],
  codex: [
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", note: "Newest" },
    { id: "gpt-6.2-astra", label: "GPT-6.2 Astra", note: "Reasoning" },
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", note: "Balanced" },
    { id: "gpt-6-luna", label: "GPT-6 Luna", note: "Quickest" },
  ],
  gemini: [
    { id: "gemini-4-hydrogen-xhigh", label: "Hydrogen XHigh", note: "Most thinking" },
    { id: "gemini-4-hydrogen-high", label: "Hydrogen High", note: "Strong" },
    { id: "gemini-4-hydrogen-medium", label: "Hydrogen Medium", note: "Balanced" },
    { id: "gemini-4-hydrogen-low", label: "Hydrogen Low", note: "Quickest" },
  ],
};

/** Ollama's models are whatever you've downloaded, so ask it. */
export function modelsFor(): typeof MODELS {
  const have = ollamaModels() ?? [];
  return { ...MODELS, ollama: have.map((id) => ({ id, label: id.replace(/:latest$/, ""), note: /deepseek/i.test(id) ? "DeepSeek, on this Mac" : "On this Mac" })) };
}

/** How to get each subscription's CLI, shown in Settings when it's missing. */
const INSTALL: Record<string, string> = {
  claude: "Install Claude Code, then run claude and /login.",
  codex: "Install the ChatGPT app and sign in.",
  gemini: "Install the Antigravity CLI, then run agy once.",
  copilot: "Run: npm install -g @github/copilot, then copilot and /login.",
  cursor: "Run: curl https://cursor.com/install -fsS | bash, then cursor-agent login.",
  grok: "Run: curl -fsSL https://x.ai/cli/install.sh | bash, then grok to sign in.",
  ollama: "Install the Ollama app from ollama.com, then: ollama pull deepseek-r1",
};

// Money: what your agents and businesses earn and spend. Kept in data/money.json on this Mac only.
// Bank and statement import live in bank.ts; MCP servers in mcp.ts.
export { MONEY_FILE } from "./bank.ts";

const cut = (t: string | null | undefined, n: number) => (t ?? "").slice(0, n);
// Only what the page shows, so the hosted copy carries as little as possible.
const slim = (x: ReturnType<typeof summary>["recent"][number]) => ({
  session_id: x.session_id, source: x.source, state: x.state, label: projectLabel(x.project), cwd: x.cwd && tilde(x.cwd),
  title: cut(x.title, 140), first_prompt: cut(x.first_prompt, 200), last_prompt: cut(x.last_prompt, 300),
  last_activity: x.last_activity, reset_at: x.reset_at, turns: x.turns, branch: x.branch,
});

/** Everything the page shows, for every time range at once (so the hosted page can switch ranges offline). */
export function snapshot() {
  const ranges: Record<number, unknown> = {};
  for (const days of RANGES) {
    const s = summary(days);
    ranges[days] = {
      projects: s.projects.map((p) => ({ ...p, roots: p.roots.map(tilde) })),
      unfinished: s.unfinished.map(slim),
      recent: s.recent.map(slim),
    };
  }
  const month = 30 * 86400e3;
  const drafts = summary(365).unfinished.filter((x) => Date.now() - x.last_activity > month).slice(0, 60).map(slim);
  const uses = skillUses();
  return {
    at: Date.now(),
    models: modelsFor(),
    drafts,
    open: openWork().slice(0, 40).map((o) => ({ ...o, root: o.root && tilde(o.root), session: o.session && slim(o.session) })),
    activity: activity(30),
    usage: usage(),
    money: readMoney().sort((a, b) => b.at - a.at).slice(0, 500).map(({ ext: _e, ...e }) => e),
    bank: bankStatus(),
    mcp: { ...mcpStatus(), servers: mcpStatus().servers.map((x) => ({ ...x, target: tilde(x.target) })), presets: PRESETS.map((p) => ({ ...p, args: p.args?.map(tilde) })) },
    skills: listSkills().map((k) => ({ name: k.name, description: cut(k.description, 200), disabled: k.disabled, uses: uses.get(k.name)?.uses ?? 0 })),
    connections: {
      telegram: existsSync(join(DATA_DIR, "telegram-token")),
      whatsapp: existsSync(join(DATA_DIR, "whatsapp.json")),
      vault: VAULT_ON,
      remote: existsSync(join(DATA_DIR, "remote.json")),
    },
    providers: PROVIDERS.map((p) => {
      const r = readiness(p), cd = cooldownUntil(p.name);
      return { name: p.name, label: p.label, installed: r.why !== "not installed", experimental: !!p.experimental, edits: p.edits !== false, install: INSTALL[p.name] ?? "",
        ok: r.ok && !cd, why: cd ? `resting until ${new Date(cd).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : r.ok ? "ready" : r.why };
    }),
    ranges,
    tasks: listTasks(60).map((t) => ({ model: t.model,
      id: t.id, prompt: tilde(t.prompt.slice(0, 400)), cwd: tilde(t.cwd), status: t.status, provider: t.provider, origin: t.origin,
      created_at: t.created_at, updated_at: t.updated_at, result: tilde((t.result ?? "").slice(0, 6000)), error: tilde((t.error ?? "").slice(0, 1500)),
    })),
  };
}

export type Action =
  | { type: "resume"; session: string }
  | { type: "task"; prompt: string; via?: string; model?: string }
  | { type: "rescan" }
  | { type: "rename"; root: string; name: string }
  | { type: "money-add"; business: string; kind: string; amount: number; note?: string; at?: number }
  | { type: "money-del"; id: string }
  | { type: "skill"; what: string }
  | { type: "bank-connect"; token: string }
  | { type: "bank-disconnect" }
  | { type: "bank-sync" }
  | { type: "bank-mode"; auto: boolean }
  | { type: "bank-account"; id: string; business?: string; include?: boolean }
  | { type: "statement"; name: string; text: string }
  | { type: "mcp-add"; server: unknown; apps: string[] }
  | { type: "mcp-remove"; name: string };

/** Actions that hand Orrery a secret or run new code on this Mac: only from the dashboard on this Mac, never via the phone relay. */
const LOCAL_ONLY = new Set(["bank-connect", "statement", "mcp-add", "mcp-remove"]);
let lastManualSync = 0;

const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) : "");

/** Do one thing the page asked for. Input is checked here, whoever sent it. */
export async function runAction(a: Action, origin = "dashboard", local = true): Promise<{ task?: number; ok?: boolean; error?: string; added?: number; found?: number; notes?: string[] }> {
  if (!local && LOCAL_ONLY.has(a?.type)) return { error: "do this from the dashboard on your Mac" };
  if (a?.type === "rescan") { await rescan(); return { ok: true }; }
  if (a?.type === "resume") {
    if (typeof a.session !== "string" || !/^[\w-]{6,80}$/.test(a.session)) return { error: "bad session id" };
    const s = getSession(a.session);
    if (!s?.cwd) return { error: "no such session" };
    const via = s.source === "codex" || s.source === "gemini" ? s.source : "claude";
    const id = addTask({ prompt: "Continue the work from where this session stopped, then say what you finished.", cwd: s.cwd, via });
    updateTask(id, { provider: via, session_id: s.session_id, origin } as any);
    wake();
    return { task: id };
  }
  if (a?.type === "task") {
    const prompt = typeof a.prompt === "string" ? a.prompt.trim() : "";
    if (!prompt || prompt.length > 4000) return { error: "write a task (up to 4000 characters)" };
    const via = a.via && a.via !== "auto" ? a.via : undefined;
    if (via && !PROVIDERS.some((p) => p.name === via)) return { error: "unknown model" };
    const model = via && a.model ? a.model : undefined;
    if (model && !modelsFor()[via!]?.some((m) => m.id === model)) return { error: "unknown model" };
    mkdirSync(INBOX_WORKDIR, { recursive: true });
    const id = addTask({ prompt, cwd: INBOX_WORKDIR, via });
    updateTask(id, { origin, model: model ?? null } as any);
    wake();
    return { task: id };
  }
  if (a?.type === "rename") {
    const root = str(a.root, 500).replace(/^~(?=\/|$)/, homedir()), name = str(a.name, 60);
    if (!summary(365).projects.some((p) => p.roots.includes(root))) return { error: "no such project" };
    renameProject(root, name);
    return { ok: true };
  }
  if (a?.type === "money-add") {
    const business = str(a.business, 60) || "Personal", note = str(a.note, 200);
    const amount = Math.round(Number(a.amount) * 100) / 100;
    if (a.kind !== "income" && a.kind !== "spend") return { error: "pick money in or money out" };
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) return { error: "enter an amount above 0" };
    const at = Number.isFinite(a.at) && a.at! > 0 && a.at! < Date.now() + 86400e3 ? Number(a.at) : Date.now();
    const entries = readMoney();
    if (entries.length >= 5000) return { error: "the ledger is full (5,000 entries)" };
    entries.push({ id: randomBytes(6).toString("hex"), at, business, kind: a.kind, amount, note, source: "manual" });
    writeMoney(entries);
    return { ok: true };
  }
  if (a?.type === "money-del") {
    const entries = readMoney(), left = entries.filter((e) => e.id !== a.id);
    if (left.length === entries.length) return { error: "no such entry" };
    writeMoney(left);
    return { ok: true };
  }
  if (a?.type === "skill") {
    const what = str(a.what, 300);
    if (!what) return { error: "say what the skill is for" };
    mkdirSync(INBOX_WORKDIR, { recursive: true });
    const id = addTask({ prompt: skillRequestPrompt(what), cwd: INBOX_WORKDIR, kind: "writing" });
    updateTask(id, { origin: "skill" } as any);
    wake();
    return { task: id };
  }
  if (a?.type === "bank-connect") return connectBank(str(a.token, 2000));
  if (a?.type === "bank-disconnect") { disconnectBank(); return { ok: true }; }
  if (a?.type === "bank-sync") {
    if (Date.now() - lastManualSync < 10 * 60_000) return { error: "synced a moment ago; try again in a few minutes" };
    lastManualSync = Date.now();
    return syncBank();
  }
  if (a?.type === "bank-mode") { setAuto(a.auto === true); return { ok: true }; }
  if (a?.type === "bank-account") return setAccount(str(a.id, 200), a.business === undefined ? undefined : str(a.business, 60), typeof a.include === "boolean" ? a.include : undefined);
  if (a?.type === "statement") {
    if (typeof a.text !== "string" || a.text.length > 3_000_000) return { error: "that file is too big (3 MB at most)" };
    return importStatement(str(a.name, 120), a.text);
  }
  if (a?.type === "mcp-add") {
    const { spec, error } = checkSpec(a.server);
    if (!spec) return { error };
    return addServer(spec, Array.isArray(a.apps) ? a.apps.filter((x) => typeof x === "string") : []);
  }
  if (a?.type === "mcp-remove") return removeServer(str(a.name, 40));
  return { error: "unknown action" };
}

// The logo files the page links to, served from brand/icons.
const ICON_DIR = join(dirname(PAGE), "..", "brand", "icons");
const ICONS: Record<string, [string, string]> = {
  "/favicon.svg": ["logo.svg", "image/svg+xml"],
  "/favicon-32.png": ["favicon-32.png", "image/png"],
  "/apple-touch-icon.png": ["apple-touch-icon.png", "image/png"],
};

export function serveDashboard(port: number) {
  const token = randomBytes(16).toString("hex");
  const tokenBuf = Buffer.from(token);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const json = (code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
    // Only answer to this machine by its own name. Stops a web page from reaching the dashboard through
    // DNS rebinding (an attacker's domain pointing at 127.0.0.1) and from sending actions cross-site.
    const okHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!okHosts.includes(String(req.headers.host ?? ""))) return json(421, { error: "wrong host" });
    const origin = req.headers.origin;
    if (req.method !== "GET" && origin !== undefined && !okHosts.some((h) => origin === `http://${h}`)) return json(403, { error: "wrong origin" });
    try {
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'" });
        return res.end(readFileSync(PAGE, "utf8").replace("__TOKEN__", token));
      }
      const icon = req.method === "GET" && ICONS[url.pathname];
      if (icon) {
        res.writeHead(200, { "content-type": icon[1], "cache-control": "max-age=86400" });
        return res.end(readFileSync(join(ICON_DIR, icon[0])));
      }
      const sent = Buffer.from(String(req.headers["x-harness-token"] ?? ""));
      if (sent.length !== tokenBuf.length || !timingSafeEqual(sent, tokenBuf)) return json(403, { error: "bad token" });
      if (req.method === "GET" && url.pathname === "/api/snapshot") {
        if (url.searchParams.get("rescan") === "1") await rescan();
        return json(200, snapshot());
      }
      if (req.method === "POST" && url.pathname === "/api/action") {
        let body = "";
        for await (const c of req) { body += c; if (body.length > 3_200_000) return json(413, { error: "too big" }); } // statements can be a few MB
        const r = await runAction(JSON.parse(body));
        return json(r.error ? 400 : 200, r);
      }
      json(404, { error: "not found" });
    } catch (e) {
      json(500, { error: String(e) });
    }
  });
  void rescan();
  server.listen(port, "127.0.0.1", () => console.log(`dashboard: http://127.0.0.1:${port}  (Ctrl+C to stop)`));
}
