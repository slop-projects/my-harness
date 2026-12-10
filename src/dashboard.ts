// Local dashboard: http://127.0.0.1:4777 — only reachable from this Mac.
// Actions (resume, rescan) need a token that's generated each launch and embedded in the page,
// so other websites open in your browser can't trigger them.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { addTask, cooldownUntil, listTasks, updateTask } from "./db.ts";
import { PROVIDERS, readiness } from "./providers.ts";
import { getSession, projectLabel, scan, summary } from "./tracker.ts";
import { syncVault } from "./vault.ts";

const PAGE = join(dirname(fileURLToPath(import.meta.url)), "dashboard.html");

export function serveDashboard(port: number) {
  const token = randomBytes(16).toString("hex");
  const tokenBuf = Buffer.from(token);
  let scanning: Promise<unknown> | null = null;
  const rescan = () => (scanning ??= scan().then(() => syncVault()).finally(() => (scanning = null)));

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const json = (code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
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
      const tokenOk = () => { const sent = Buffer.from(String(req.headers["x-harness-token"] ?? "")); return sent.length === tokenBuf.length && timingSafeEqual(sent, tokenBuf); };
      if (req.method === "GET" && url.pathname === "/api/work") {
        if (!tokenOk()) return json(403, { error: "bad token" });
        await rescan();
        const days = Number(url.searchParams.get("days") ?? 14);
        const s = summary(days);
        return json(200, {
          days,
          providers: PROVIDERS.map((p) => { const r = readiness(p); const cd = cooldownUntil(p.name); return { name: p.name, label: p.label, ok: r.ok && !cd, why: cd ? `benched until ${new Date(cd).toLocaleTimeString()}` : r.ok ? "ready" : r.why }; }),
          projects: s.projects,
          unfinished: s.unfinished.map((x) => ({ ...x, label: projectLabel(x.project) })),
          recent: s.recent.map((x) => ({ ...x, label: projectLabel(x.project) })),
          tasks: listTasks(15),
        });
      }
      if (req.method === "POST") {
        if (!tokenOk()) return json(403, { error: "bad token" });
        const m = url.pathname.match(/^\/api\/resume\/([\w-]+)$/);
        if (m) {
          const s = getSession(m[1]);
          if (!s?.cwd) return json(404, { error: "no such session" });
          const via = s.source === "codex" || s.source === "gemini" ? s.source : "claude";
          const id = addTask({ prompt: "Continue the work from where this session stopped, then say what you finished.", cwd: s.cwd, via });
          updateTask(id, { provider: via, session_id: s.session_id });
          return json(200, { task: id });
        }
      }
      json(404, { error: "not found" });
    } catch (e) {
      json(500, { error: String(e) });
    }
  });
  server.listen(port, "127.0.0.1", () => console.log(`dashboard: http://127.0.0.1:${port}  (Ctrl+C to stop)`));
}
