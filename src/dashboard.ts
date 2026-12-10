// Dashboard: http://127.0.0.1:4777 on this Mac, and optionally the same page hosted on Vercel (see remote.ts).
// Both read one snapshot() and send the same actions through runAction().
// Locally, actions need a token that's generated each launch and embedded in the page, and the server only
// answers to 127.0.0.1/localhost, so other websites open in your browser can't read it or press its buttons.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { INBOX_WORKDIR } from "./config.ts";
import { addTask, cooldownUntil, listTasks, updateTask } from "./db.ts";
import { PROVIDERS, readiness } from "./providers.ts";
import { getSession, projectLabel, scan, summary } from "./tracker.ts";
import { syncVault } from "./vault.ts";
import { wake } from "./wake.ts";

export const PAGE = join(dirname(fileURLToPath(import.meta.url)), "dashboard.html");
export const RANGES = [1, 7, 14, 30] as const;

const tilde = (p: string) => p.split(homedir()).join("~");
let scanning: Promise<unknown> | null = null;
export const rescan = () => (scanning ??= scan().then(() => syncVault()).finally(() => (scanning = null)));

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
  return {
    at: Date.now(),
    providers: PROVIDERS.map((p) => {
      const r = readiness(p), cd = cooldownUntil(p.name);
      return { name: p.name, label: p.label, ok: r.ok && !cd, why: cd ? `resting until ${new Date(cd).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : r.ok ? "ready" : r.why };
    }),
    ranges,
    tasks: listTasks(20).map((t) => ({
      id: t.id, prompt: tilde(t.prompt.slice(0, 400)), cwd: tilde(t.cwd), status: t.status, provider: t.provider, origin: t.origin,
      created_at: t.created_at, updated_at: t.updated_at, result: tilde((t.result ?? "").slice(0, 6000)), error: tilde((t.error ?? "").slice(0, 1500)),
    })),
  };
}

export type Action =
  | { type: "resume"; session: string }
  | { type: "task"; prompt: string; via?: string }
  | { type: "rescan" };

/** Do one thing the page asked for. Input is checked here, whoever sent it. */
export async function runAction(a: Action, origin = "dashboard"): Promise<{ task?: number; ok?: boolean; error?: string }> {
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
    mkdirSync(INBOX_WORKDIR, { recursive: true });
    const id = addTask({ prompt, cwd: INBOX_WORKDIR, via });
    updateTask(id, { origin } as any);
    wake();
    return { task: id };
  }
  return { error: "unknown action" };
}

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
      const sent = Buffer.from(String(req.headers["x-harness-token"] ?? ""));
      if (sent.length !== tokenBuf.length || !timingSafeEqual(sent, tokenBuf)) return json(403, { error: "bad token" });
      if (req.method === "GET" && url.pathname === "/api/snapshot") {
        if (url.searchParams.get("rescan") === "1") await rescan();
        return json(200, snapshot());
      }
      if (req.method === "POST" && url.pathname === "/api/action") {
        let body = "";
        for await (const c of req) { body += c; if (body.length > 20_000) return json(413, { error: "too big" }); }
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
