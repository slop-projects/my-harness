// Picks which subscription runs a task. Free and instant: keyword rules, no model call.
// Order matters: the first ready provider not on cooldown wins, the rest are fallbacks.
import { cooldownUntil } from "./db.ts";
import { PROVIDERS, readiness, type Provider } from "./providers.ts";

export type Kind = "code" | "research" | "writing" | "quick" | "media";

const RULES: [Kind, RegExp][] = [
  // Explicit research asks win even when the topic is code-ish ("research roblox monetization").
  ["research", /^\s*(research|look up|find out|deep dive)\b/i],
  ["media", /\b(video|remotion|ffmpeg|animation|render|thumbnail|image|gif|music|audio|voiceover)\b/i],
  ["code", /\b(code|bug|fix|refactor|implement|build|create|file|folder|function|test|deploy|repo|script|api|app|website|site|typescript|python|luau|roblox|game|component|css|html|error|stack ?trace|compile)\b|\.\w{1,4}\b/i],
  ["research", /\b(research|find out|look up|compare|summari[sz]e|latest|news|sources?|docs|deep dive)\b/i],
  ["writing", /\b(write|draft|email|message|post|essay|rewrite|caption|reply|copy)\b/i],
];

/** Preferred provider order per kind of task. */
const PREFERENCE: Record<Kind, Provider["name"][]> = {
  code: ["claude", "codex", "gemini"],     // Claude Code is strongest at multi-file work; Codex is a solid backup
  media: ["claude", "codex", "gemini"],    // your Remotion/ffmpeg skills live in Claude Code
  research: ["gemini", "claude", "codex"], // Gemini has big context + Google search grounding, saves Claude limits
  writing: ["claude", "gemini", "codex"],
  quick: ["gemini", "codex", "claude"],    // keep small jobs off your Claude limit
};

export function classifyKind(prompt: string): Kind {
  for (const [kind, re] of RULES) if (re.test(prompt)) return kind;
  return prompt.length < 160 ? "quick" : "writing";
}

export type Route = { provider?: Provider; order: { name: string; available: boolean; why: string }[] };

export function route(kind: Kind, forced?: string | null, profile?: string | null): Route {
  // Building videos/games needs shell commands, which only Claude (sandboxed) and Codex (sandboxed) can run headless.
  // Watching: Gemini first (strong at images, spares your Claude limit); all three can read the frames.
  const names = forced ? [forced] : profile === "make" ? ["claude", "codex"] : profile === "watch" ? ["gemini", "claude", "codex"] : PREFERENCE[kind];
  const order = names.map((n) => {
    const p = PROVIDERS.find((x) => x.name === n)!;
    const r = readiness(p);
    const cd = cooldownUntil(n);
    const available = r.ok && !cd;
    const why = !r.ok ? r.why : cd ? `on cooldown until ${new Date(cd).toLocaleTimeString()}` : "ready";
    return { name: n, available, why, p };
  });
  return { provider: order.find((o) => o.available)?.p, order: order.map(({ p, ...o }) => o) };
}
