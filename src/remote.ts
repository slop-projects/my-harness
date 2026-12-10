// Optional hosted dashboard. The Mac pushes an encrypted snapshot to a small relay (the web/ folder,
// deployed to your own Vercel account) and picks up encrypted actions from it. The relay never sees the
// key: it lives in data/remote.json here and in the #k= part of your link, which browsers never send.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { DATA_DIR } from "./config.ts";
import { db } from "./db.ts";

export const REMOTE_FILE = join(DATA_DIR, "remote.json");
type Conf = { url: string; key: string };

const b64u = (b: Buffer) => b.toString("base64url");
export function loadRemote(): Conf | undefined {
  try { const c = JSON.parse(readFileSync(REMOTE_FILE, "utf8")); return c?.url && c?.key ? c : undefined; } catch { return undefined; }
}
function keys(c: Conf) {
  const raw = Buffer.from(c.key, "base64url");
  const label = (s: string) => createHmac("sha256", raw).update(s).digest();
  const auth = b64u(label("harness-relay-auth"));
  return { auth, enc: label("harness-relay-enc"), authHash: createHash("sha256").update(auth).digest("hex") };
}
export const link = (c: Conf) => `${c.url}/app/#k=${c.key}`;

export function setupRemote(url: string, fresh = false) {
  let u: URL;
  try { u = new URL(url); } catch { throw new Error("give the full address, like https://my-harness.vercel.app"); }
  const local = u.hostname === "127.0.0.1" || u.hostname === "localhost";
  if (u.protocol !== "https:" && !local) throw new Error("the address must start with https://");
  const old = loadRemote();
  const c: Conf = { url: u.origin, key: !fresh && old?.key ? old.key : b64u(randomBytes(32)) };
  writeFileSync(REMOTE_FILE, JSON.stringify(c, null, 2), { mode: 0o600 });
  chmodSync(REMOTE_FILE, 0o600);
  return { conf: c, authHash: keys(c).authHash, link: link(c), newKey: fresh || !old?.key };
}
export function remoteOff() { if (existsSync(REMOTE_FILE)) unlinkSync(REMOTE_FILE); }
export const authHash = (c: Conf) => keys(c).authHash;

function seal(enc: Buffer, data: Buffer, aad: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", enc, iv);
  c.setAAD(Buffer.from(aad));
  return Buffer.concat([iv, c.update(data), c.final(), c.getAuthTag()]).toString("base64");
}
function open(enc: Buffer, b64: string, aad: string) {
  const u = Buffer.from(b64, "base64");
  if (u.length < 12 + 16) throw new Error("too short");
  const d = createDecipheriv("aes-256-gcm", enc, u.subarray(0, 12));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(u.subarray(u.length - 16));
  return Buffer.concat([d.update(u.subarray(12, u.length - 16)), d.final()]);
}

async function call(c: Conf, path: string, init: RequestInit = {}) {
  const r = await fetch(c.url + path, {
    ...init, signal: AbortSignal.timeout(20_000),
    headers: { authorization: `Bearer ${keys(c).auth}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 401 ? "the relay rejected the key (set HARNESS_AUTH_HASH on Vercel, see h remote status)" : body.error || `relay answered ${r.status}`);
  return body;
}

export async function pushSnapshot(c: Conf, snap: object) {
  const data = seal(keys(c).enc, gzipSync(JSON.stringify(snap)), "snapshot");
  await call(c, "/api/snapshot", { method: "PUT", body: JSON.stringify({ data }) });
  return data.length;
}

// Replay protection: an action is used once, and only while fresh.
const MAX_AGE = 10 * 60_000;
db.exec("CREATE TABLE IF NOT EXISTS remote_nonces (nonce TEXT PRIMARY KEY, at INTEGER)");
function firstUse(nonce: string) {
  db.prepare("DELETE FROM remote_nonces WHERE at < ?").run(Date.now() - 2 * MAX_AGE);
  return db.prepare("INSERT OR IGNORE INTO remote_nonces (nonce, at) VALUES (?, ?)").run(nonce, Date.now()).changes === 1;
}
export function readAction(c: Conf, data: string): any {
  const a = JSON.parse(open(keys(c).enc, data, "action").toString("utf8"));
  if (typeof a?.ts !== "number" || Date.now() - a.ts > MAX_AGE || a.ts - Date.now() > 2 * 60_000) throw new Error("expired");
  if (typeof a.nonce !== "string" || a.nonce.length < 12 || a.nonce.length > 40 || !firstUse(a.nonce)) throw new Error("replayed");
  return a;
}

const state = { lastPush: 0, lastPoll: 0, error: "" };
export const remoteState = () => state;

/** Runs inside the daemon. Does nothing until `h remote setup` has written data/remote.json. */
export async function runRemote(say: (m: string) => void) {
  const { snapshot, runAction } = await import("./dashboard.ts");
  let lastSig = "", lastPush = 0, lastErr = "", quickUntil = 0;
  const report = (e: unknown) => { const m = String((e as Error)?.message ?? e); if (m !== lastErr) say(`remote dashboard: ${m}`); lastErr = m; state.error = m; };
  for (;;) {
    const c = loadRemote();
    if (c) {
      try {
        const { items = [] } = await call(c, "/api/actions");
        state.lastPoll = Date.now();
        let acted = false;
        for (const it of items.slice(0, 20)) {
          try {
            const a = readAction(c, it);
            const { ts: _t, nonce: _n, ...action } = a;
            const r = await runAction(action, "dashboard", false); // from the phone relay: no secrets, no new MCP servers
            say(`remote dashboard: ${a.type}${r.task ? ` → task #${r.task}` : ""}${r.error ? ` (${r.error})` : ""}`);
            acted = true;
          } catch (e) { say(`remote dashboard: ignored an action (${(e as Error).message})`); }
        }
        const snap = snapshot();
        const sig = createHash("sha256").update(JSON.stringify({ ...snap, at: 0 })).digest("hex");
        if (acted || sig !== lastSig || Date.now() - lastPush > 5 * 60_000) {
          await pushSnapshot(c, snap);
          lastSig = sig; lastPush = state.lastPush = Date.now();
        }
        if (acted) quickUntil = Date.now() + 3 * 60_000;
        if (lastErr) say("remote dashboard: connected again");
        lastErr = state.error = "";
      } catch (e) { report(e); }
    }
    // Every 15 s normally; every 4 s for 3 minutes after the page asks for something, so follow-ups feel instant.
    await new Promise((r) => setTimeout(r, Date.now() < quickUntil ? 4_000 : 15_000));
  }
}
