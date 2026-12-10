// The Mac PUTs the latest encrypted snapshot; your browser GETs it.
import { guard, json, readData, redis } from "../lib/relay.js";

export async function GET(req) {
  const denied = guard(req); if (denied) return denied;
  const [data] = await redis(["GET", "snapshot"]);
  return data ? json({ data }) : json({ error: "nothing yet" }, 404);
}

export async function PUT(req) {
  const denied = guard(req); if (denied) return denied;
  const { data, error } = await readData(req, 1_500_000);
  if (error) return error;
  await redis(["SET", "snapshot", data, "EX", 60 * 60 * 24 * 30]);
  return json({ ok: true });
}
