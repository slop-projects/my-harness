// Shared by the two API routes. Stores only ciphertext; checks the bearer token against a hash.
import { createHash, timingSafeEqual } from "node:crypto";

const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const AUTH_HASH = (process.env.HARNESS_AUTH_HASH || "").trim().toLowerCase();
const PREFIX = "harness:";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export function guard(req) {
  if (!REDIS_URL || !REDIS_TOKEN) return json({ error: "No Redis database is connected to this Vercel project yet." }, 503);
  if (!/^[0-9a-f]{64}$/.test(AUTH_HASH)) return json({ error: "HARNESS_AUTH_HASH isn't set on this Vercel project yet. Run h remote setup on your Mac." }, 503);
  const m = /^Bearer ([\w-]{20,100})$/.exec(req.headers.get("authorization") || "");
  const got = createHash("sha256").update(m ? m[1] : "").digest();
  if (!m || !timingSafeEqual(got, Buffer.from(AUTH_HASH, "hex"))) return json({ error: "wrong key" }, 401);
  return null;
}

export async function redis(...commands) {
  const r = await fetch(`${REDIS_URL}/pipeline`, {
    method: "POST",
    headers: { authorization: `Bearer ${REDIS_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(commands.map(([cmd, key, ...rest]) => [cmd, PREFIX + key, ...rest])),
  });
  if (!r.ok) throw new Error(`redis ${r.status}`);
  const out = await r.json();
  for (const x of out) if (x.error) throw new Error(x.error);
  return out.map((x) => x.result);
}

// Reads a JSON body of the form { data: "<base64 ciphertext>" } and nothing else.
export async function readData(req, max) {
  const text = await req.text();
  if (text.length > max) return { error: json({ error: "too large" }, 413) };
  let data;
  try { data = JSON.parse(text).data; } catch {}
  if (typeof data !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length < 40) return { error: json({ error: "bad body" }, 400) };
  return { data };
}

export { json };
