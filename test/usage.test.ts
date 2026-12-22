// Run with: npm test. Uses a throwaway HARNESS_HOME and made-up logs, so it never touches your own data.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const home = realpathSync(mkdtempSync(join(tmpdir(), "orrery-usage-")));
process.env.HARNESS_HOME = home;
process.env.HARNESS_VAULT = "";
const { db } = await import("../src/db.ts");
const { apiCost, claudeLimits, geminiLimits, modelId, modelName, scanUsage, usage } = await import("../src/usage.ts");

const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const T = { input: 0, short: 0, long: 0, read: 0, output: 0 };
const now = new Date().toISOString();
const reply = (id: string, o: any = {}) => JSON.stringify({ type: "assistant", timestamp: o.at ?? now, cwd: join(home, "proj"), message: { id, model: o.model ?? "claude-opus-5-5", usage: { input_tokens: 10, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }) + "\n";
const file = (p: string, text: string) => { const f = join(home, p); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); return f; };
const rows = () => db.prepare("SELECT * FROM usage_requests ORDER BY id").all() as any[];

test("matches what Claude Code itself reported for a real session", () => {
  near(apiCost("claude-opus-5-5", { ...T, input: 10, output: 1881, read: 340_567, long: 87_477 }), 0.8055894);
});
test("a 5 minute cache write costs less than a 1 hour one", () => {
  near(apiCost("claude-opus-5-6", { ...T, short: 1e6 }), 5);
  near(apiCost("claude-opus-5-6", { ...T, long: 1e6 }), 8);
});
test("long prompts use the higher price, only where there is one", () => {
  near(apiCost("claude-haiku-5-5", { ...T, input: 100_000 }), 0.01);
  near(apiCost("claude-haiku-5-5", { ...T, input: 100_001 }), 0.0500005);
  near(apiCost("gpt-6-sol", { ...T, input: 72_000, read: 200_000, output: 1000 }), 0.194);
  near(apiCost("gpt-6-sol", { ...T, input: 72_001, read: 200_000, output: 1000 }), 0.383004);
  near(apiCost("claude-opus-5-6", { ...T, input: 900_000 }), 3.6);
});
test("fast mode, US processing and searches", () => {
  near(apiCost("claude-opus-5-6", { ...T, output: 1e6 }, 1, { fast: true }), 40);
  near(apiCost("claude-opus-5-6", { ...T, output: 1e6 }, 1, { us: true }), 22);
  near(apiCost("claude-opus-5-6", { ...T, searches: 3 }), 0.03);
});
test("a model with no price is not guessed", () => assert.equal(apiCost("claude-opus-9", { ...T, output: 5 }), null));
test("model names", () => {
  assert.equal(modelId("claude-haiku-4-5-20251001[1m]"), "claude-haiku-4-5");
  assert.deepEqual(["claude-opus-5-5", "claude-fable-5", "gpt-6-sol", "gpt-6.1-sol"].map(modelName), ["Opus 5.5", "Fable 5", "GPT-6 Sol", "GPT-6.1 Sol"]);
});

test("reading logs: repeats count once, helpers count, growth is picked up, nothing is read twice", async () => {
  const main = file(".claude/projects/p/s1.jsonl", reply("m1") + reply("m1") + reply("m2") + reply("m3", { model: "<synthetic>" }) + "not json with \"usage\"\n");
  file(".claude/projects/p/s2.jsonl", reply("m1")); // the same reply again in a forked session
  file(".claude/projects/p/s1/subagents/agent-a.jsonl", reply("m4", { model: "claude-haiku-5-5" }));
  await scanUsage(home);
  assert.deepEqual(rows().map((r) => r.id), ["m1", "m2", "m4"]);
  const next = reply("m5");
  appendFileSync(main, next.slice(0, 40));
  assert.equal(await scanUsage(home), 0); // half a line: wait for the rest
  appendFileSync(main, next.slice(40));
  assert.equal(await scanUsage(home), 1);
  assert.equal(await scanUsage(home), 0);
  assert.equal(rows().length, 4);
});

test("reading ChatGPT logs: cached input is split out, repeated counts are ignored, the model carries over", async () => {
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const ev = (total: number, last: any, ms: number) => JSON.stringify({ timestamp: at(ms), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { total_tokens: total }, last_token_usage: last },
    rate_limits: { primary: { used_percent: 12, window_minutes: 300, resets_at: 2e9 }, secondary: { used_percent: 3, window_minutes: 10080, resets_at: 2e9 } } } }) + "\n";
  const first = { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 100 };
  const f = file(".codex/sessions/2026/12/09/r.jsonl", JSON.stringify({ type: "session_meta", payload: { cwd: join(home, "proj") } }) + "\n" + JSON.stringify({ type: "turn_context", payload: { model: "gpt-6-sol" } }) + "\n" + ev(1100, first, 0) + ev(1100, first, 1));
  await scanUsage(home);
  appendFileSync(f, ev(1300, { input_tokens: 150, cached_input_tokens: 0, output_tokens: 50 }, 2));
  await scanUsage(home);
  const mine = rows().filter((r) => r.source === "codex").sort((a, b) => b.input - a.input);
  assert.deepEqual(mine.map((r) => [r.model, r.input, r.read, r.output]), [["gpt-6-sol", 600, 400, 100], ["gpt-6-sol", 150, 0, 50]]);
  assert.deepEqual(usage().limits.find((l) => l.source === "codex")!.limits.map((l) => [l.name, l.used]), [["5 hours", 12], ["Week", 3]]);
});

test("totals add up across models, projects and days, and old use stays out of short ranges", async () => {
  file(".claude/projects/p/old.jsonl", reply("old", { at: new Date(Date.now() - 20 * 86400e3).toISOString() }) + reply("new-model", { model: "claude-opus-9" }));
  await scanUsage(home);
  const u = usage(), all = u.ranges.all, week = u.ranges["7"];
  for (const r of [all, week]) {
    const sum = (xs: { cost: number }[]) => xs.reduce((a, x) => a + x.cost, 0);
    assert.ok(Math.abs(sum(r.models) - r.cost) < 1e-3 && Math.abs(sum(r.projects) - r.cost) < 1e-3);
    assert.equal(r.unpriced, 1);
  }
  assert.equal(all.requests - week.requests, 1);
  assert.equal(u.days.length, 90);
  assert.ok(Math.abs(u.days.reduce((a, d) => a + d.claude + d.codex, 0) - all.cost) < 1e-3);
});

test("plan limits as each app words them", () => {
  assert.deepEqual(claudeLimits("You are using your subscription\n\nCurrent session: 59% used · 34m of 5h · resets Dec 22 at 11pm (America/New_York)\nCurrent week (all models): 18% used · day 1 of 7 · resets Dec 29 at 1pm (America/New_York)\n  45%  See what fills"),
    [{ name: "5 hours", used: 59, resets: "Dec 22 at 11pm" }, { name: "Week", used: 18, resets: "Dec 29 at 1pm" }]);
  assert.deepEqual(claudeLimits("Not logged in"), []);
  const g = geminiLimits({ command: { data: { groups: [{ buckets: [{ window: "weekly", remaining_fraction: 0.9, reset_time: "2026-12-29T23:32:37Z" }, { window: "5h", remaining_fraction: 1, reset_time: "2026-12-23T04:32:37Z" }] }] } } });
  assert.deepEqual(g.map((x) => [x.name, x.used]), [["5 hours", 0], ["Week", 10]]);
});
