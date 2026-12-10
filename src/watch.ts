// Let any agent "watch" a video. The Mac does the seeing and hearing first, then the agent reads the result:
//
//   watch/frames/*.jpg   ~10–30 stills: every scene change plus a safety sample every few seconds, named by time
//   watch/contact.jpg    all of those frames on one sheet, for a quick overview
//   watch/transcript.json  what's said, with timestamps (local whisper.cpp — nothing leaves the Mac)
//   watch/TIMELINE.md    frames + speech + sound (silence, quiet, loud) merged by time — the agent reads this first
//
// Agents can't hear audio (Gemini included), so the transcript and sound map are how they "hear".
// Zoom: an agent that needs one moment in detail writes zoom.json; the harness pulls dense frames for just that
// range and resumes the agent (see worker.ts), so frame-by-frame only happens where it matters.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { PROJECTS_DIR } from "./make.ts";
import { addTask, updateTask } from "./db.ts";
import { localDay } from "./memory.ts";

const WHISPER_MODEL = process.env.HARNESS_WHISPER_MODEL ?? join(homedir(), ".cache", "whisper", "ggml-base.en.bin");
const MAX_FRAMES = 30;
const ZOOM_MAX_FRAMES = 60;

function run(bin: string, args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    let out = "", err = "";
    const child = spawn(bin, args, { cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill("SIGTERM"), opts.timeoutMs ?? 10 * 60e3);
    child.stdout.on("data", (d) => { out += d; if (out.length > 20e6) out = out.slice(-10e6); });
    child.stderr.on("data", (d) => { err += d; if (err.length > 20e6) err = err.slice(-10e6); });
    child.on("error", (e) => { err += String(e); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

const which = async (bin: string) => (await run("/usr/bin/which", [bin])).out.trim() || undefined;
const isUrl = (s: string) => /^https?:\/\//i.test(s.trim());
export const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
const frameName = (t: number) => `t${String(Math.floor(t / 60)).padStart(2, "0")}m${(t % 60).toFixed(1).padStart(4, "0")}s.jpg`;

/** Download a link (YouTube, TikTok, …) with yt-dlp. */
async function download(url: string, dir: string): Promise<string> {
  const ytdlp = await which("yt-dlp");
  if (!ytdlp) throw new Error("yt-dlp isn't installed, so links can't be downloaded (brew install yt-dlp)");
  const r = await run(ytdlp, ["--no-playlist", "--max-filesize", "800M", "-f", "bv*[height<=1080]+ba/b[height<=1080]/b",
    // Prefer H.264 (AV1/VP9 often can't be decoded by the local ffmpeg, which leaves no frames).
    "-S", "vcodec:h264,acodec:m4a",
    "--merge-output-format", "mp4", "-o", join(dir, "source.%(ext)s"), "--", url], { timeoutMs: 20 * 60e3 });
  const file = readdirSync(dir).find((f) => f.startsWith("source.") && !f.endsWith(".part"));
  if (!file) throw new Error(`download failed: ${(r.err || r.out).trim().split("\n").slice(-3).join(" ")}`);
  return join(dir, file);
}

async function probe(video: string) {
  const r = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", video]);
  const j = JSON.parse(r.out || "{}");
  const v = (j.streams ?? []).find((s: any) => s.codec_type === "video");
  return { duration: Number(j.format?.duration) || 0, width: v?.width, height: v?.height,
    hasVideo: !!v, hasAudio: (j.streams ?? []).some((s: any) => s.codec_type === "audio") };
}

/** Times worth a frame: scene changes, plus a sample every few seconds so slow shots aren't missed. */
async function pickTimes(video: string, duration: number): Promise<{ t: number; why: string }[]> {
  const r = await run("ffmpeg", ["-hide_banner", "-i", video, "-vf", "select='gt(scene,0.3)',showinfo", "-an", "-f", "null", "-"], { timeoutMs: 15 * 60e3 });
  const scenes = [...r.err.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1]));
  const every = Math.max(2, Math.min(duration / 12, 60)); // short clips: every 2–5 s; long videos: spread out
  const samples: number[] = [];
  for (let t = 0; t < duration; t += every) samples.push(t);
  let all = [...scenes.map((t) => ({ t, why: "scene change" })), ...samples.map((t) => ({ t, why: "sample" }))]
    .filter((x) => x.t < Math.max(duration - 0.05, 0.05)).sort((a, b) => a.t - b.t);
  // Drop near-duplicates (a scene change wins over a sample).
  const kept: typeof all = [];
  for (const x of all) {
    const prev = kept[kept.length - 1];
    if (prev && x.t - prev.t < Math.min(1, every / 2)) { if (x.why === "scene change") prev.why = "scene change"; continue; }
    kept.push({ ...x });
  }
  all = kept;
  if (all.length > MAX_FRAMES) { // thin evenly, keeping the first and last
    const step = (all.length - 1) / (MAX_FRAMES - 1);
    all = Array.from({ length: MAX_FRAMES }, (_, i) => all[Math.round(i * step)]);
  }
  return all;
}

async function grab(video: string, t: number, file: string, width = 768) {
  await run("ffmpeg", ["-v", "error", "-y", "-ss", t.toFixed(2), "-i", video, "-frames:v", "1", "-vf", `scale='min(${width},iw)':-2`, "-q:v", "4", file]);
  return existsSync(file);
}

type Seg = { from: number; to: number; text: string };

async function transcribe(video: string, dir: string): Promise<{ segs: Seg[]; note?: string }> {
  const whisper = await which("whisper-cli");
  if (!whisper) return { segs: [], note: "whisper.cpp isn't installed, so there's no transcript" };
  if (!existsSync(WHISPER_MODEL)) return { segs: [], note: `no whisper model at ${WHISPER_MODEL}, so there's no transcript` };
  const wav = join(dir, "audio.wav");
  await run("ffmpeg", ["-v", "error", "-y", "-i", video, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav], { timeoutMs: 15 * 60e3 });
  if (!existsSync(wav)) return { segs: [], note: "couldn't extract the audio" };
  await run(whisper, ["-m", WHISPER_MODEL, "-f", wav, "-oj", "-of", join(dir, "transcript"), "-np", "-t", "4", "-ml", "48", "-sow"], { timeoutMs: 60 * 60e3 });
  rmSync(wav, { force: true });
  const file = join(dir, "transcript.json");
  if (!existsSync(file)) return { segs: [], note: "whisper didn't produce a transcript" };
  const j = JSON.parse(readFileSync(file, "utf8"));
  const segs = (j.transcription ?? []).map((s: any) => ({ from: (s.offsets?.from ?? 0) / 1000, to: (s.offsets?.to ?? 0) / 1000, text: String(s.text ?? "").trim() }))
    .filter((s: Seg) => s.text && !/^\[.*\]$|^\(.*\)$/.test(s.text)); // drop "[MUSIC]"-style tags: the sound map covers those
  const english = basename(WHISPER_MODEL).includes(".en");
  return { segs, note: english ? "transcript model is English-only: other languages may come out wrong" : undefined };
}

/** Loudness each second, labelled — Whisper only catches speech, this catches music, silence and loud moments. */
async function soundMap(video: string): Promise<{ t: number; db: number }[]> {
  const r = await run("ffmpeg", ["-v", "error", "-i", video, "-vn", "-af",
    "aresample=16000,asetnsamples=n=16000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-",
    "-f", "null", "-"], { timeoutMs: 15 * 60e3 });
  const out: { t: number; db: number }[] = [];
  let t = 0;
  for (const line of r.out.split("\n")) {
    const pt = line.match(/pts_time:([\d.]+)/);
    if (pt) t = Number(pt[1]);
    const lv = line.match(/RMS_level=(-?[\d.]+|-inf)/);
    if (lv) out.push({ t, db: lv[1] === "-inf" ? -120 : Number(lv[1]) });
  }
  return out;
}

const level = (db: number) => (db < -50 ? "silence" : db < -35 ? "quiet" : db < -18 ? "sound" : "loud");

/** Group the per-second levels into runs: "0:00–0:04 sound", "0:04–0:06 silence", … */
function soundRuns(map: { t: number; db: number }[], segs: Seg[]) {
  const runs: { from: number; to: number; label: string; peak: number }[] = [];
  for (const { t, db } of map) {
    const speech = segs.some((s) => t + 0.5 >= s.from && t + 0.5 <= s.to);
    let label = level(db);
    if (speech && label !== "silence") label = label === "loud" ? "loud, speech" : "speech";
    else if (label === "sound" || label === "loud") label += " (music/effects)";
    const last = runs[runs.length - 1];
    if (last && last.label === label) { last.to = t + 1; last.peak = Math.max(last.peak, db); }
    else runs.push({ from: t, to: t + 1, label, peak: db });
  }
  return runs;
}

export type WatchSpec = { source: string; question: string };

/** Do the seeing and hearing. Writes <dir>/watch/… and returns a one-line summary. */
export async function prepareWatch(dir: string, log: (m: string) => void = () => {}): Promise<string> {
  const spec: WatchSpec = JSON.parse(readFileSync(join(dir, "WATCH.json"), "utf8"));
  const out = join(dir, "watch");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, "frames"), { recursive: true });

  let video = spec.source.trim();
  if (isUrl(video)) { log(`downloading ${video}`); video = await download(video, dir); }
  if (!existsSync(video) || !statSync(video).isFile()) throw new Error(`no video file at ${video}`);
  const info = await probe(video);
  if (!info.hasVideo && !info.hasAudio) throw new Error("that file has no video or audio in it");

  const frames: { t: number; why: string; file: string }[] = [];
  if (info.hasVideo) {
    for (const x of await pickTimes(video, info.duration)) {
      const file = join(out, "frames", frameName(x.t));
      if (await grab(video, x.t, file)) frames.push({ ...x, file });
    }
    if (frames.length) {
      const cols = frames.length <= 12 ? 4 : 6, rows = Math.ceil(frames.length / cols);
      await run("ffmpeg", ["-v", "error", "-y", "-pattern_type", "glob", "-i", join(out, "frames", "t*.jpg"),
        "-vf", `scale=320:-2,tile=${cols}x${rows}:padding=4:color=white`, "-frames:v", "1", "-q:v", "4", join(out, "contact.jpg")]);
    }
  }
  const { segs, note } = info.hasAudio ? await transcribe(video, out) : { segs: [], note: undefined };
  const runs = info.hasAudio ? soundRuns(await soundMap(video), segs) : [];

  // Merge by time.
  type Ev = { t: number; line: string };
  const ev: Ev[] = [
    ...frames.map((f) => ({ t: f.t, line: `🖼 frame frames/${basename(f.file)} (${f.why})` })),
    ...segs.map((s) => ({ t: s.from, line: `🗣 "${s.text}" (until ${clock(s.to)})` })),
    ...runs.filter((r) => r.to - r.from >= 1).map((r) => ({ t: r.from, line: `🔊 ${r.label} until ${clock(r.to)}${r.label.startsWith("loud") ? ` (peak ${r.peak.toFixed(0)} dB)` : ""}` })),
  ].sort((a, b) => a.t - b.t);

  const md = [
    `# Timeline: ${basename(video)}`,
    ``,
    `Question: ${spec.question}`,
    `Source: ${spec.source}`,
    `Video: ${clock(info.duration)} long${info.width ? `, ${info.width}x${info.height}` : ""}${info.hasAudio ? ", has sound" : ", no sound"}.`,
    info.hasVideo ? `Frames: ${frames.length} stills in frames/ (every scene change plus a sample every few seconds — not every frame). contact.jpg shows them all on one sheet.` : `No picture: audio only.`,
    info.hasAudio ? `Speech: ${segs.length ? `${segs.length} transcript lines (local whisper.cpp)` : "none detected"}${note ? ` — note: ${note}` : ""}. Sound levels per second are summarised as 🔊 lines.` : ``,
    ``,
    `## Timeline`,
    ...ev.map((e) => `- ${clock(e.t)} — ${e.line}`),
    ``,
  ].filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
  writeFileSync(join(out, "TIMELINE.md"), md);
  writeFileSync(join(out, "video-path.txt"), video);
  return `${frames.length} frames, ${segs.length} transcript lines, ${clock(info.duration)} long`;
}

/** Dense frames for the ranges an agent asked for in zoom.json. Returns a note for the resumed agent, or undefined. */
export async function zoom(dir: string): Promise<string | undefined> {
  const req = join(dir, "zoom.json");
  if (!existsSync(req)) return undefined;
  let asks: { from?: number; to?: number; fps?: number }[];
  try { const j = JSON.parse(readFileSync(req, "utf8")); asks = Array.isArray(j) ? j : [j]; }
  catch { rmSync(req, { force: true }); return "zoom.json wasn't valid JSON, so nothing was zoomed. Answer with what you have."; }
  rmSync(req, { force: true });
  const video = readFileSync(join(dir, "watch", "video-path.txt"), "utf8").trim();
  const { duration } = await probe(video);
  const made: string[] = [];
  let budget = ZOOM_MAX_FRAMES * 2;
  for (const a of asks.slice(0, 3)) {
    const from = Math.max(0, Number(a.from) || 0), to = Math.min(duration, Number(a.to) || from + 2);
    if (to <= from || budget <= 0) continue;
    const fps = Math.min(Number(a.fps) || 4, 30, ZOOM_MAX_FRAMES / (to - from), budget / (to - from));
    const folder = join(dir, "watch", `zoom ${clock(from).replace(":", "m")}-${clock(to).replace(":", "m")}`);
    mkdirSync(folder, { recursive: true });
    await run("ffmpeg", ["-v", "error", "-y", "-ss", from.toFixed(2), "-to", to.toFixed(2), "-i", video,
      "-vf", `fps=${fps.toFixed(3)},scale='min(768,iw)':-2`, "-q:v", "4", join(folder, "f%03d.jpg")]);
    const files = readdirSync(folder).filter((f) => f.endsWith(".jpg")).sort();
    budget -= files.length;
    // Rename to absolute times so the agent never has to do the math.
    const named = files.map((f, i) => {
      const t = from + i / fps, nf = frameName(t);
      try { renameSync(join(folder, f), join(folder, nf)); } catch {}
      return nf;
    });
    made.push(`${folder.slice(dir.length + 1)}/ — ${named.length} frames from ${clock(from)} to ${clock(to)} (${fps.toFixed(1)} per second): ${named.join(", ")}`);
  }
  return made.length ? `Zoomed frames are ready:\n${made.map((m) => `- ${m}`).join("\n")}\nLook at them, then answer the question. Don't ask for another zoom unless you really need it.`
    : "No usable zoom ranges, so nothing was zoomed. Answer with what you have.";
}

export function watchPrompt(dir: string, question: string) {
  return `Watch this video and answer: ${question}

The video is already prepared in ${join(dir, "watch")}:
1. Read watch/TIMELINE.md first: frames, speech and sound merged by time.
2. Open the frame images it lists (watch/frames/*.jpg, named by time) with your file/image tools. watch/contact.jpg shows them all at once.
You can't hear the audio: the transcript and 🔊 lines in the timeline are how you know what's said and what it sounds like.
Frames are samples, not every frame. If you need to see a moment in detail (a fast action, small text, a quick cut), write ${join(dir, "zoom.json")}
like [{"from": 12.0, "to": 14.5, "fps": 10}] (at most 3 ranges), then stop and say you're waiting for the zoom. You'll be resumed with those frames.
Base your answer on what the frames and transcript actually show, with timestamps (m:ss). Say plainly when something can't be told from them.`;
}

/** Queue a watch task. source = file path or link. */
export function queueWatch(source: string, question: string, o: { origin?: string; via?: string } = {}) {
  const name = isUrl(source) ? source.replace(/^https?:\/\/(www\.)?/, "").replace(/[^a-z0-9]+/gi, " ").trim().split(" ").slice(0, 4).join(" ") : question.replace(/[^a-z0-9]+/gi, " ").trim().split(" ").slice(0, 5).join(" ");
  const base = join(PROJECTS_DIR, `${localDay()} watch ${name.toLowerCase().slice(0, 40) || "video"}`);
  let dir = base, n = 2;
  while (existsSync(dir)) dir = `${base} ${n++}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "WATCH.json"), JSON.stringify({ source, question } satisfies WatchSpec, null, 2));
  const id = addTask({ prompt: watchPrompt(dir, question), cwd: dir, kind: "research", via: o.via });
  updateTask(id, { profile: "watch", origin: o.origin ?? "watch" } as any);
  return { id, dir };
}
