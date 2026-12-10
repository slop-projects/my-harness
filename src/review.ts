// Videos check themselves before they're sent.
//
// After a make task renders out/video.mp4 (and the harness mixes in the voiceover), the harness "watches" the
// finished file the same way `h watch` does — frames, a transcript of what the voice actually says, sound levels —
// into review/watch/. Then the agent that built the video is resumed to check it against a checklist. If it finds a
// real problem it fixes the source and re-renders; the harness re-records the voice and checks once more. At most two
// rounds, then it's sent either way.
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prepareWatch, zoom } from "./watch.ts";
import { addVoiceover } from "./make.ts";

const ROUNDS = 2;
const video = (dir: string) => join(dir, "out", "video.mp4");
const noVoice = (dir: string) => join(dir, "out", ".video-novoice.mp4");
const voicePlan = (dir: string) => join(dir, "out", "voiceover.json");
const read = (f: string) => (existsSync(f) ? readFileSync(f, "utf8") : "");

/** Keep the cut without the voice, so a change to voiceover.json alone can be re-mixed cleanly. Call before addVoiceover. */
export function keepNoVoice(dir: string) {
  if (existsSync(video(dir))) copyFileSync(video(dir), noVoice(dir));
}

function reviewPrompt(round: number, voiced: boolean) {
  const intro = round === 1
    ? `Your video is rendered${voiced ? " and the harness has mixed in the voiceover" : ""}. Before it's sent, watch it once and check it.`
    : `You fixed the video. The new version is prepared the same way; check it again.`;
  return `${intro}

The finished video is prepared in review/watch/: read review/watch/TIMELINE.md first, then open the frames it lists (review/watch/frames/*.jpg) and review/watch/contact.jpg.
The 🗣 lines are a transcript of what the voiceover actually says; the 🔊 lines are sound levels. You can't hear it, so go by those.

Check it against the brief (BRIEF.md and what you planned):
- Text on screen: cut off at an edge, too small to read on a phone, overlapping, misspelled, or gone too fast to read.
- Picture: black or blank frames, stretched or squashed images, scenes that don't fit the idea, jarring jumps.
- Voiceover: lines talking over each other, cut off at the end, out of step with the scene they describe, or missing.
- Sound: long silent gaps, sudden loud spikes, sound that stops before the picture does.
- Length and size: duration and resolution match the brief.

To look closer at a moment, write review/zoom.json like [{"from": 3.0, "to": 5.0, "fps": 8}], then stop and say you're waiting for the zoom.

If it's fine, reply starting with "CHECK: OK" and one sentence on what you checked.
If something is really wrong, fix it: edit your source and re-render out/video.mp4 from it (never re-encode out/video.mp4 itself — it already has the voice mixed in), and/or edit out/voiceover.json (the harness records it again). Then reply starting with "CHECK: FIXED" and one or two lines on what you changed (include the new duration if it changed).
Fix real problems only; don't redo it for taste.${round === ROUNDS ? " This is the last check: whatever is in out/video.mp4 afterwards gets sent." : ""}`;
}

export function verdict(text: string): "ok" | "fixed" | "unclear" {
  const m = text.match(/CHECK:\s*(OK|FIXED)/i);
  return m ? (m[1].toUpperCase() === "OK" ? "ok" : "fixed") : "unclear";
}

/** The agent's reply without the "CHECK: …" marker or anything before it. */
export function checkLine(text: string): string {
  return text.replace(/^[\s\S]*?CHECK:\s*(OK|FIXED)\b\s*[:.\-–—]?\s*/i, "").trim().replace(/\s*\n\s*/g, " ").slice(0, 400);
}

type Ask = (prompt: string) => Promise<{ outcome: string; text: string }>;

/**
 * Run the self-check. `ask` sends a prompt to the builder's own session and returns its reply.
 * Returns a short note for the result ("Self-check: …"), or undefined if the check couldn't run.
 */
export async function selfCheck(dir: string, ask: Ask, log: (m: string) => void): Promise<string | undefined> {
  const notes: string[] = [];
  const reviewDir = join(dir, "review");
  for (let round = 1; round <= ROUNDS; round++) {
    const voicedBefore = read(voicePlan(dir));
    const since = Date.now();
    try {
      mkdirSync(reviewDir, { recursive: true });
      writeFileSync(join(reviewDir, "WATCH.json"), JSON.stringify({ source: video(dir), question: "Self-check before sending" }, null, 2));
      log(`self-check ${round}: ${await prepareWatch(reviewDir)}`);
    } catch (e) { log(`self-check couldn't prepare the video: ${(e as Error).message}`); break; }

    let r = await ask(reviewPrompt(round, voicedBefore !== ""));
    for (let z = 0; r.outcome === "ok" && z < 2; z++) {
      const note = await zoom(reviewDir).catch((e) => `Zoom failed (${(e as Error).message}). Decide with what you have.`);
      if (!note) break;
      log(`self-check zoom: ${note.split("\n")[1] ?? note}`);
      r = await ask(note);
    }
    if (r.outcome !== "ok") { log(`self-check stopped: ${r.outcome}`); break; }

    const v = verdict(r.text), line = checkLine(r.text);
    if (v === "fixed") {
      // Re-rendered → record the voice on the new cut. Only the voice plan changed → re-mix onto the clean cut.
      const rerendered = existsSync(video(dir)) && statSync(video(dir)).mtimeMs > since;
      const replanned = read(voicePlan(dir)) !== voicedBefore;
      let vo: string | undefined;
      if (rerendered) { keepNoVoice(dir); vo = addVoiceover(dir); }
      else if (replanned && existsSync(noVoice(dir))) { copyFileSync(noVoice(dir), video(dir)); vo = addVoiceover(dir); }
      if (vo) log(`self-check: ${vo}`);
      log(`self-check ${round}: fixed — ${line}`);
      notes.push(`🔧 Fixed before sending: ${line}`);
      continue;
    }
    log(`self-check ${round}: ${v === "ok" ? "ok" : "no clear verdict"} — ${line.slice(0, 120)}`);
    if (v === "ok") notes.push(round === 1 ? `✓ Checked before sending: ${line}` : `✓ Re-checked after the fix: ${line}`);
    break;
  }
  return notes.length ? notes.join("\n") : undefined;
}
