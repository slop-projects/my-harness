// Make a video or a game from one sentence.
//
//   1. Gemini (Antigravity, has image generation) makes the pictures it needs  → assets/
//   2. Claude builds and renders it in its OS sandbox (Codex sandbox as fallback) → out/video.mp4 or game/index.html
//
// Each thing gets its own folder in ~/Harness Projects/. Step 2 waits for step 1 and still runs if
// images fail (it falls back to shapes, text and colour).
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { addTask, updateTask } from "./db.ts";
import { localDay } from "./memory.ts";

export const PROJECTS_DIR = process.env.HARNESS_PROJECTS ?? join(homedir(), "Harness Projects");
export type MakeKind = "video" | "game";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").slice(0, 6).join(" ") || "untitled";

function freshFolder(kind: MakeKind, idea: string): string {
  const base = join(PROJECTS_DIR, `${localDay()} ${kind} ${slug(idea)}`);
  let dir = base, n = 2;
  while (existsSync(dir)) dir = `${base} ${n++}`;
  mkdirSync(join(dir, "assets"), { recursive: true });
  return dir;
}

const SANDBOX_NOTE = `Shell commands run in a sandbox: only this project folder is writable, and the network only reaches package hosts (npm). ` +
  `Install packages locally in this folder (never globally). Don't open apps or browsers.`;

function imagesPrompt(kind: MakeKind, idea: string, dir: string) {
  return `Generate the images for this ${kind}: ${idea}\n\n` +
    `Make between 3 and 6 images that the ${kind} will need (${kind === "video" ? "scenes or backgrounds, in a consistent style, vertical 9:16 unless the idea says otherwise" : "player, enemies/obstacles, items, background — clean shapes on plain or transparent backgrounds, consistent style"}). ` +
    `Save every image into ${join(dir, "assets")} as PNG with short descriptive file names, then write ${join(dir, "assets", "ASSETS.md")} ` +
    `with one line per image: file name — what it shows. Don't build anything else.`;
}

function buildPrompt(kind: MakeKind, idea: string, dir: string) {
  const common = `Project folder (your working folder): ${dir}\nImages, if any, are in assets/ (see assets/ASSETS.md). If there are none, use shapes, text, colour and motion instead.\n${SANDBOX_NOTE}\n`;
  if (kind === "video") return `Make a short video: ${idea}\n\n${common}
Pick the simplest tool that does it well: ffmpeg for slideshows, text and simple motion; Remotion when it needs real animation (scaffold it in this folder with npm and render with npx remotion render).
Voiceover, if it helps: do NOT record it yourself (speech doesn't work in the sandbox). Write out/voiceover.json like
{"voice": "Samantha", "lines": [{"at": 0.5, "text": "One little rocket."}, {"at": 4, "text": "..."}]}
("at" = seconds into the video; good voices: Samantha, Daniel (British), Karen (Australian), "Reed (English (US))", "Shelley (English (US))").
Keep lines short and leave room between them. After you finish, the harness records them with that voice and mixes them over your music/sound.
Text on screen: if \`ffmpeg -hide_banner -filters | grep drawtext\` finds drawtext, use it; otherwise draw text frames with Python (Pillow).
The final file MUST be out/video.mp4: H.264 + AAC, 1080x1920 vertical unless the idea says otherwise, 15–45 seconds unless asked otherwise.
Check it with ffprobe, then reply with: what the video shows, its duration and resolution, and the tools you used.`;
  return `Make a browser game: ${idea}\n\n${common}
Put the game in game/ with game/index.html as the entry point. It must work by double-clicking index.html: no server, no CDN links — use plain JavaScript and canvas (or copy a library's file from node_modules into game/).
Copy any images you use from assets/ into game/. Include: a start screen, clear controls (keyboard, plus touch buttons so it works on a phone), score, and restart after game over.
Check every .js file with \`node --check\`. Then reply with: what the game is, how to play, and the controls.`;
}

/** Queue the steps. Returns the folder and the id of the task whose result is the finished thing. */
export function queueMake(kind: MakeKind, idea: string, o: { images?: boolean; origin?: string } = {}) {
  const dir = freshFolder(kind, idea);
  writeFileSync(join(dir, "BRIEF.md"), `# ${kind}: ${idea}\n\nMade by the harness on ${localDay()}.\n`);
  let after: number | null = null;
  if (o.images !== false) {
    after = addTask({ prompt: imagesPrompt(kind, idea, dir), cwd: dir, kind: "media", via: "gemini" });
    updateTask(after, { origin: "make-step" } as any);
  }
  const id = addTask({ prompt: buildPrompt(kind, idea, dir), cwd: dir, kind: kind === "game" ? "code" : "media" });
  updateTask(id, { profile: "make", after, origin: o.origin ?? `make:${kind}` } as any);
  return { dir, id, imagesTask: after };
}

/** The finished file of a make task, if it exists. */
export function madeFile(cwd: string): { file: string; kind: MakeKind; bytes: number } | undefined {
  const video = join(cwd, "out", "video.mp4");
  if (existsSync(video)) return { file: video, kind: "video", bytes: statSync(video).size };
  const game = join(cwd, "game", "index.html");
  if (existsSync(game)) return { file: game, kind: "game", bytes: statSync(game).size };
  // Agents sometimes name the video differently: take the newest mp4 in out/.
  const out = join(cwd, "out");
  if (existsSync(out)) {
    const mp4 = readdirSync(out).filter((f) => f.endsWith(".mp4")).map((f) => join(out, f))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
    if (mp4) return { file: mp4, kind: "video", bytes: statSync(mp4).size };
  }
  return undefined;
}

// ---------- voiceover (recorded by the harness, outside any sandbox) ----------
// macOS `say` can't reach the speech service from inside an agent's sandbox, so the agent only writes
// out/voiceover.json and the harness records the lines with a natural voice and mixes them in.
//   { "voice": "Samantha", "lines": [ { "at": 0.5, "text": "One little rocket." }, ... ] }

/** Installed voices, so an agent can't pass anything odd to `say`. */
function voices(): string[] {
  const r = spawnSync("say", ["-v", "?"], { encoding: "utf8" });
  return (r.stdout ?? "").split("\n").map((l) => l.split(/\s{2,}/)[0].trim()).filter(Boolean);
}

export const VOICE_DEFAULT = "Samantha";

export function addVoiceover(cwd: string): string | undefined {
  const plan = join(cwd, "out", "voiceover.json");
  const video = join(cwd, "out", "video.mp4");
  if (!existsSync(plan) || !existsSync(video)) return undefined;
  let spec: { voice?: string; lines?: { at?: number; text?: string }[] };
  try { spec = JSON.parse(readFileSync(plan, "utf8")); } catch { return "voiceover.json isn't valid JSON — skipped"; }
  const lines = (spec.lines ?? []).filter((l) => typeof l.text === "string" && l.text.trim()).slice(0, 30);
  if (!lines.length) return undefined;
  const installed = voices();
  const voice = installed.includes(spec.voice ?? "") ? spec.voice! : VOICE_DEFAULT;
  const tmp = join(cwd, "out", ".voice");
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const clips: { file: string; ms: number }[] = [];
  lines.forEach((l, i) => {
    const file = join(tmp, `line${i}.aiff`);
    // Text goes in as an argument after "--", never through a shell.
    spawnSync("say", ["-v", voice, "-o", file, "--", l.text!.slice(0, 400)], { timeout: 60e3 });
    if (existsSync(file) && statSync(file).size > 5000) clips.push({ file, ms: Math.max(0, Math.round((Number(l.at) || 0) * 1000)) });
  });
  if (!clips.length) return "couldn't record the voiceover";
  const hasAudio = spawnSync("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", video], { encoding: "utf8" }).stdout.trim() !== "";
  const delayed = clips.map((c, i) => `[${i + 1}:a]aresample=48000,adelay=${c.ms}|${c.ms},volume=1.6[v${i}]`);
  const vo = `${clips.map((_, i) => `[v${i}]`).join("")}amix=inputs=${clips.length}:normalize=0[vo]`;
  // Music/effects the agent made stay underneath, ducked so the voice is clear.
  const mix = hasAudio
    ? `[0:a]aresample=48000,volume=0.45[bed];[bed][vo]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.95[a]`
    : `[vo]apad,alimiter=limit=0.95[a]`;
  const outFile = join(tmp, "mixed.mp4");
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", "-i", video, ...clips.flatMap((c) => ["-i", c.file]),
    "-filter_complex", [...delayed, vo, mix].join(";"), "-map", "0:v", "-map", "[a]",
    "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", outFile], { encoding: "utf8", timeout: 300e3 });
  if (r.status !== 0 || !existsSync(outFile)) return `voiceover mix failed: ${(r.stderr ?? "").slice(-300)}`;
  renameSync(outFile, video);
  rmSync(tmp, { recursive: true, force: true });
  return `voiceover added (${clips.length} lines, voice ${voice})`;
}
