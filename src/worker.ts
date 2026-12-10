// Takes one task off the queue, routes it, runs it, and decides what happens next.
// A usage-limit hit benches that subscription and the task moves to the next one,
// or waits until the limit resets — it never gets lost.
import { DEFAULT_COOLDOWN_MIN, MAX_ATTEMPTS } from "./config.ts";
import { claimNext, cooldownUntil, getTask, logRun, setCooldown, updateTask, type Task } from "./db.ts";
import { buildContext, journal } from "./memory.ts";
import { canSaveMemory, importStaged, makeStage } from "./staging.ts";
import { classifyKind, route, type Kind } from "./router.ts";
import { PROVIDERS, collectAgyImages } from "./providers.ts";
import { existsSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expandFillIns } from "./schedule.ts";
import { notify } from "./notify.ts";
import { onTaskFinished } from "./vault.ts";
import { deliver, taskStarted, taskWaiting } from "./telegram.ts";
import { addVoiceover, madeFile } from "./make.ts";
import { prepareWatch, zoom } from "./watch.ts";
import { keepNoVoice, selfCheck } from "./review.ts";

export type Log = (msg: string) => void;

/** Background tasks (schedules, Inbox, auto-resume) tell you when they finish. */
function finished(id: number, log: Log) {
  const t = getTask(id);
  if (!t) return;
  try { for (const e of onTaskFinished(t)) log(e); } catch (e) { log(`vault write failed: ${e}`); }
  if (t.origin === "wa-triage") { void import("./whatsapp.ts").then((w) => w.onFinished(t)).catch((e) => log(`whatsapp triage failed: ${e}`)); return; }
  if (!t.origin || t.origin === "make-step") return; // h do shows its own answer; make steps report via the final step
  void deliver(t, log); // Telegram replies, plus schedule results forwarded to your phone
  if (t.origin.startsWith("telegram:")) return; // the reply already reached your phone
  if (t.origin.startsWith("make:")) {
    const made = madeFile(t.cwd);
    const what = t.origin.slice(5) === "game" ? "🎮 Game" : "🎬 Video";
    notify(made ? `${what} ready` : `${what} didn't finish`, made ? made.file : (t.error ?? t.result ?? ""));
    return;
  }
  const name = t.origin.startsWith("schedule:") ? t.origin.slice(9) : t.origin === "auto-resume" ? "Resumed session" : t.origin === "skill" ? "New skill" : t.origin === "watch" ? "Video watched" : t.origin === "dashboard" ? "Dashboard task" : "Inbox task";
  notify(t.status === "done" ? `✅ ${name}` : `❌ ${name} failed`, (t.status === "done" ? t.result : t.error) ?? "");
}

export async function processOne(log: Log = console.log): Promise<Task | undefined> {
  const task = claimNext();
  if (!task) return undefined;
  const kind = (task.kind as Kind) ?? classifyKind(task.prompt);
  const r = route(kind, task.via, task.profile);

  if (!r.provider) {
    // Nothing usable right now: wait for the earliest cooldown to end (or 15 min).
    const ends = PROVIDERS.map((p) => cooldownUntil(p.name)).filter(Boolean);
    const wake = ends.length ? Math.min(...ends) : Date.now() + 15 * 60e3;
    updateTask(task.id, { status: "waiting", kind, attempts: task.attempts - 1, not_before: wake,
      error: "no subscription available: " + r.order.map((o) => `${o.name} (${o.why})`).join(", ") });
    log(`#${task.id} waiting — no subscription free until ${new Date(wake).toLocaleTimeString()}`);
    void taskWaiting(task.id, wake);
    return task;
  }

  const stopTyping = taskStarted(task.id); // Telegram: 👌 on your message and "typing…" while this runs
  try {

  // Watch tasks: the Mac extracts frames, transcript and sound map before any agent sees the task.
  if (task.profile === "watch" && !existsSync(join(task.cwd, "watch", "TIMELINE.md"))) {
    try { log(`#${task.id} preparing video: ${await prepareWatch(task.cwd, (m) => log(`#${task.id} ${m}`))}`); }
    catch (e) {
      const msg = `Couldn't prepare the video: ${(e as Error).message}`;
      updateTask(task.id, { status: "failed", kind, error: msg });
      log(`#${task.id} ${msg}`);
      finished(task.id, log);
      return task;
    }
  }

  const p = r.provider;
  const sameProvider = task.provider === p.name && task.session_id;
  let prompt = expandFillIns(task.prompt);
  if (!sameProvider && task.result && task.provider) {
    prompt += `\n\n(Note: an earlier attempt on ${task.provider} was cut off by a usage limit. ` +
      `Pick up from where it stopped; check the files in the working folder for work already done. ` +
      `Its last output was:\n${task.result.slice(0, 3000)})`;
  }

  log(`#${task.id} [${kind}] → ${p.name}${sameProvider ? " (resuming session)" : ""}: ${task.prompt.slice(0, 80)}`);
  const started = Date.now();
  // Each run may write only to its own drop folder (none for runs driven by someone else's content).
  const stage = canSaveMemory(task.profile) ? makeStage(task.id) : undefined;
  const res = await p.run({
    prompt, cwd: task.cwd, stage, // Triage reads someone else's words: give it none of your memory or vault notes, so a crafted message can't pull them out.
    context: task.profile === "triage" ? "" : buildContext(task.prompt, stage ?? null),
    resumeSession: sameProvider ? task.session_id! : undefined, profile: task.profile,
    model: task.model && task.via === p.name ? task.model : undefined,
  });
  // An agent watching a video can ask for a closer look (zoom.json): pull dense frames and resume it, at most twice.
  for (let round = 0; task.profile === "watch" && res.outcome === "ok" && res.sessionId && round < 2; round++) {
    const note = await zoom(task.cwd).catch((e) => `Zoom failed (${(e as Error).message}). Answer with what you have.`);
    if (!note) break;
    log(`#${task.id} zoom ${round + 1}: ${note.split("\n")[1] ?? note}`);
    const more = await p.run({ prompt: note, cwd: task.cwd, context: "", resumeSession: res.sessionId, profile: task.profile });
    if (more.outcome !== "ok") break;
    res.text = more.text; res.sessionId = more.sessionId ?? res.sessionId;
  }
  const duration = Date.now() - started;
  // Gemini's generated images live in agy's own folder: bring them into the task folder.
  if (p.name === "gemini" && res.sessionId && res.outcome === "ok") {
    try {
      const dest = task.origin === "make-step" ? join(task.cwd, "assets") : join(task.cwd, "images");
      const imgs = await collectAgyImages(res.sessionId, dest, /generat|image|picture/i.test(task.prompt));
      if (imgs.length) {
        log(`#${task.id} saved ${imgs.length} image(s) to ${dest}`);
        res.text += `\n\nImages saved:\n${imgs.map((f) => `- ${f}`).join("\n")}`;
        const index = join(dest, "ASSETS.md");
        if (task.origin === "make-step" && !existsSync(index))
          writeFileSync(index, imgs.map((f) => `${basename(f)} — ${basename(f).replace(/\.\w+$/, "").replace(/[_-]+/g, " ")}`).join("\n") + "\n");
      }
    } catch (e) { log(`#${task.id} image copy failed: ${(e as Error).message}`); }
  }
  try { if (stage) for (const e of importStaged(task.id)) log(`#${task.id} ${e}`); } catch (e) { log(`memory filing failed: ${e}`); }
  logRun({ task_id: task.id, provider: p.name, outcome: res.outcome, duration_ms: duration, detail: res.text.slice(0, 500) });

  const base = { kind, provider: p.name, session_id: res.sessionId ?? task.session_id };
  if (res.outcome === "ok" && task.profile === "make") {
    try { keepNoVoice(task.cwd); const v = addVoiceover(task.cwd); if (v) { log(`#${task.id} ${v}`); res.text += `\n\n(${v})`; } }
    catch (e) { log(`#${task.id} voiceover failed: ${(e as Error).message}`); }
    // Watch the finished video and let its builder fix what's wrong before it's sent.
    if (madeFile(task.cwd)?.kind === "video" && res.sessionId) {
      let sid = res.sessionId;
      const ask = async (prompt: string) => {
        const r = await p.run({ prompt, cwd: task.cwd, context: "", resumeSession: sid, profile: task.profile });
        sid = r.sessionId ?? sid;
        return r;
      };
      try { const note = await selfCheck(task.cwd, ask, (m) => log(`#${task.id} ${m}`)); if (note) res.text += `\n\n${note}`; }
      catch (e) { log(`#${task.id} self-check failed: ${(e as Error).message}`); }
      res.sessionId = sid;
    }
  }
  if (res.outcome === "ok") {
    updateTask(task.id, { ...base, status: "done", result: res.text, error: null });
    journal({ id: task.id, provider: p.name, cwd: task.cwd, prompt: task.prompt, outcome: "done", result: res.text });
    log(`#${task.id} done on ${p.name} in ${Math.round(duration / 1000)}s`);
    finished(task.id, log);
  } else if (res.outcome === "limit") {
    const until = res.resetAt ?? Date.now() + DEFAULT_COOLDOWN_MIN * 60e3;
    setCooldown(p.name, until, res.text.slice(0, 200));
    updateTask(task.id, { ...base, status: "waiting", not_before: 0, result: res.text, error: `${p.name} usage limit` });
    log(`#${task.id} hit ${p.name} limit — benched until ${new Date(until).toLocaleTimeString()}, will retry elsewhere`);
  } else if (task.attempts >= MAX_ATTEMPTS) {
    updateTask(task.id, { ...base, status: "failed", error: res.text.slice(0, 2000) });
    journal({ id: task.id, provider: p.name, cwd: task.cwd, prompt: task.prompt, outcome: "FAILED", result: res.text });
    log(`#${task.id} failed after ${task.attempts} attempts`);
    finished(task.id, log);
  } else {
    const backoff = 2 ** task.attempts * 60e3;
    updateTask(task.id, { ...base, status: "waiting", not_before: Date.now() + backoff, error: res.text.slice(0, 2000) });
    log(`#${task.id} ${res.outcome} on ${p.name}; retrying in ${backoff / 60e3} min`);
  }
  return task;
  } finally { stopTyping(); }
}
