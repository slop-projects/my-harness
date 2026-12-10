// Your browser POSTs an encrypted action (resume / new task / rescan); the Mac GETs and removes them.
import { guard, json, readData, redis } from "../lib/relay.js";

export async function POST(req) {
  const denied = guard(req); if (denied) return denied;
  const { data, error } = await readData(req, 20_000);
  if (error) return error;
  const [len] = await redis(["RPUSH", "actions", data], ["LTRIM", "actions", -50, -1], ["EXPIRE", "actions", 60 * 60 * 24]);
  return json({ ok: true, queued: Math.min(len, 50) });
}

export async function GET(req) {
  const denied = guard(req); if (denied) return denied;
  const [items] = await redis(["LPOP", "actions", 20]);
  return json({ items: items ?? [] });
}
