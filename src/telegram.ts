// Chat with Orrery from your phone through your own Telegram bot.
// Security: the bot obeys exactly one private chat, paired with a one-time code you get from `h telegram pair`
// on your Mac. Everyone else is ignored. The bot token lives in data/telegram-token (owner-only file, never
// in the vault, never logged). Uses Telegram's official Bot API over HTTPS with long polling, no dependencies.
import { queueWatch } from "./watch.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { randomInt } from "node:crypto";
import { homedir } from "node:os";
import { extname, isAbsolute, join, resolve } from "node:path";
import { DATA_DIR, INBOX_WORKDIR } from "./config.ts";
import { addTask, db, getTask, listTasks, updateTask, type Task } from "./db.ts";
import { PROVIDERS, readiness } from "./providers.ts";
import { unfinishedText, workText } from "./schedule.ts";
import { wake } from "./wake.ts";
import { listSkills, skillRequestPrompt } from "./skills.ts";
import { PROJECTS_DIR, madeFile, queueMake, type MakeKind } from "./make.ts";

const TOKEN_FILE = join(DATA_DIR, "telegram-token");
const API = process.env.HARNESS_TELEGRAM_API ?? "https://api.telegram.org";
/** A follow-up message continues the last conversation if it ended this recently. */
const THREAD_MINUTES = 60;

db.exec("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT)");
const kv = {
  get: (k: string) => (db.prepare("SELECT value FROM kv WHERE key = ?").get(k) as { value: string } | undefined)?.value,
  set: (k: string, v: string | number) => db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, String(v)),
  del: (k: string) => db.prepare("DELETE FROM kv WHERE key = ?").run(k),
};

const token = () => (existsSync(TOKEN_FILE) ? readFileSync(TOKEN_FILE, "utf8").trim() : "");
const owner = () => kv.get("tg_owner");

async function api(method: string, body: object = {}, t = token()): Promise<any> {
  const res = await fetch(`${API}/bot${t}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(70e3),
  });
  const j = (await res.json().catch(() => ({}))) as any;
  if (!j.ok) throw Object.assign(new Error(`telegram ${method}: ${j.description ?? res.status}`), { code: j.error_code ?? res.status });
  return j.result;
}

/** Upload a file (video, document). Bots can send up to 50 MB. The caption is Markdown, shown formatted. */
export async function sendFile(chatId: string, method: "sendVideo" | "sendDocument" | "sendPhoto", field: string, path: string, caption: string) {
  const post = async (html: boolean) => {
    const form = new FormData();
    form.set("chat_id", chatId);
    form.set("caption", html ? mdToHtml(caption) : caption.slice(0, 1000));
    if (html) form.set("parse_mode", "HTML");
    if (method === "sendVideo") form.set("supports_streaming", "true");
    form.set(field, new Blob([readFileSync(path)]), path.split("/").pop()!);
    const res = await fetch(`${API}/bot${token()}/${method}`, { method: "POST", body: form, signal: AbortSignal.timeout(300e3) });
    return (await res.json().catch(() => ({}))) as any;
  };
  let j = await post(true);
  if (!j.ok && j.error_code === 400) j = await post(false); // formatting rejected: send it plain
  if (!j.ok) throw new Error(`telegram ${method}: ${j.description ?? "upload failed"}`);
}

// ---------- formatting: agents write Markdown, Telegram wants its own small HTML ----------

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function inline(s: string): string {
  return s.split(/(`[^`\n]+`)/).map((p, i) => {
    if (i % 2) return `<code>${esc(p.slice(1, -1))}</code>`;
    return esc(p)
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, txt, url) => `<a href="${url.replace(/"/g, "&quot;")}">${txt}</a>`)
      .replace(/\*\*([^*\n]+?)\*\*/g, "<b>$1</b>")
      .replace(/__([^_\n]+?)__/g, "<b>$1</b>")
      .replace(/(^|[^\w*])\*(?![\s*])([^*\n]+?)(?<!\s)\*(?![\w*])/g, "$1<i>$2</i>")
      .replace(/~~([^~\n]+?)~~/g, "<s>$1</s>");
  }).join("");
}

const plainCell = (c: string) => c.trim().replace(/\*\*|__|`/g, "");

/** Tables are unreadable on a phone: narrow ones stay a grid, wide ones become one line per row. */
function table(rows: string[]): string {
  const cells = rows.map((r) => r.trim().replace(/^\||\|$/g, "").split("|").map(plainCell))
    .filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c) || c === ""));
  if (!cells.length) return "";
  const widths = cells[0].map((_, i) => Math.max(...cells.map((r) => (r[i] ?? "").length)));
  if (widths.reduce((a, b) => a + b + 2, 0) <= 36)
    return `<pre>${esc(cells.map((r) => r.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd()).join("\n"))}</pre>`;
  const [head, ...body] = cells;
  return [`<b>${esc(head.join(" · "))}</b>`, ...body.map((r) => `• <b>${esc(r[0] ?? "")}</b>${r.length > 1 ? " — " + esc(r.slice(1).filter(Boolean).join(" · ")) : ""}`)].join("\n");
}

/** Markdown → Telegram HTML (bold, italic, code, links, headings, lists, quotes, tables). */
export function mdToHtml(md: string): string {
  const out: string[] = [];
  const lines = md.replace(/\r/g, "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m: RegExpMatchArray | null;
    if ((m = l.match(/^\s*```\s*([\w+-]*)\s*$/))) {
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) body.push(lines[i]);
      out.push(m[1] ? `<pre><code class="language-${m[1]}">${esc(body.join("\n"))}</code></pre>` : `<pre>${esc(body.join("\n"))}</pre>`);
    } else if (/^\s*\|.*\|\s*$/.test(l)) {
      const rows: string[] = [];
      for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) rows.push(lines[i]);
      i--;
      out.push(table(rows));
    } else if ((m = l.match(/^#{1,6}\s+(.*?)\s*#*\s*$/))) out.push(`<b>${inline(m[1].replace(/\*\*|__/g, ""))}</b>`);
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) out.push("──────");
    else if ((m = l.match(/^(\s*)[-*+]\s+(.*)$/))) {
      const item = m[2].replace(/^\[ \]\s+/, "☐ ").replace(/^\[[xX]\]\s+/, "☑ ");
      out.push(`${"   ".repeat(Math.min(3, Math.floor(m[1].length / 2)))}• ${inline(item)}`);
    } else if ((m = l.match(/^\s*>\s?(.*)$/))) {
      const q = [m[1]];
      while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1])) q.push(lines[++i].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${q.map(inline).join("\n")}</blockquote>`);
    } else out.push(inline(l));
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Split long text at paragraph breaks (then lines, then words), keeping code blocks closed in each part. */
export function splitMd(md: string, max = 3500): string[] {
  const out: string[] = [];
  let rest = md.trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n\n", max);
    if (cut < max * 0.5) cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(" ", max);
    if (cut <= 0) cut = max;
    let head = rest.slice(0, cut).trimEnd();
    rest = rest.slice(cut).trimStart();
    if ((head.match(/^\s*```/gm) ?? []).length % 2) { head += "\n```"; rest = "```\n" + rest; }
    out.push(head);
  }
  if (rest) out.push(rest);
  return out;
}

/** Send a message. Markdown is shown formatted; if Telegram rejects the formatting, that part goes as plain text. */
/** A message with inline buttons (rows of {text, data}). Taps arrive as callback queries. */
export async function sendButtons(chatId: string, text: string, rows: { text: string; data: string }[][]) {
  const reply_markup = { inline_keyboard: rows.map((r) => r.map((b) => ({ text: b.text, callback_data: b.data }))) };
  try { return await api("sendMessage", { chat_id: chatId, text: mdToHtml(text), parse_mode: "HTML", reply_markup, link_preview_options: { is_disabled: true } }); }
  catch (e: any) { if (e.code !== 400) throw e; return api("sendMessage", { chat_id: chatId, text, reply_markup }); }
}

/** A button tap. Only yours count; the buttons are removed once tapped so nothing runs twice. */
async function onCallback(q: any, log: (m: string) => void) {
  const chat = String(q.message?.chat?.id ?? "");
  const ok = String(q.from?.id ?? "") === owner() && chat === owner();
  const m = ok ? String(q.data ?? "").match(/^wa:(do|skip):(\d+)$/) : null;
  if (!m) { await api("answerCallbackQuery", { callback_query_id: q.id }).catch(() => {}); return; }
  const { onButton } = await import("./whatsapp.ts");
  const reply = onButton(m[1], Number(m[2]), chat);
  await api("answerCallbackQuery", { callback_query_id: q.id, text: reply.slice(0, 190) }).catch(() => {});
  await api("editMessageReplyMarkup", { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
  await send(chat, reply);
  log(`telegram: ${reply}`);
}

export async function send(chatId: string, text: string, opts: { plain?: boolean } = {}) {
  for (const part of splitMd(text.trim() || "(empty)", opts.plain ? 4000 : 3500)) {
    if (!opts.plain) {
      try { await api("sendMessage", { chat_id: chatId, text: mdToHtml(part), parse_mode: "HTML", link_preview_options: { is_disabled: true } }); continue; }
      catch (e: any) { if (e.code !== 400) throw e; }
    }
    await api("sendMessage", { chat_id: chatId, text: part, link_preview_options: { is_disabled: true } });
  }
}

// ---------- reactions and "typing…": you can see a message was received and is being worked on ----------

const SEEN = "👀", WORKING = "👌"; // Telegram only allows a fixed set of reaction emoji for bots; ✅ isn't one
const typing = new Map<number, ReturnType<typeof setInterval>>();

async function react(chat: string, msgId: number, emoji: string) {
  await api("setMessageReaction", { chat_id: chat, message_id: msgId, reaction: [{ type: "emoji", emoji }] }).catch(() => {});
}

function linked(taskId: number): { chat: string; msg: number } | undefined {
  try { return JSON.parse(kv.get(`tg_msg_${taskId}`) ?? ""); } catch { return undefined; }
}

/** Tie a task to the message that asked for it, and mark that message as seen. */
function link(taskIds: (number | undefined)[], chat: string, msgId?: number) {
  if (!msgId) return;
  for (const id of taskIds) if (id) kv.set(`tg_msg_${id}`, JSON.stringify({ chat, msg: msgId }));
  void react(chat, msgId, SEEN);
}

/** The worker started a task: react 👌 and show "typing…" until the answer is sent. Returns a stop function. */
export function taskStarted(taskId: number): () => void {
  const l = linked(taskId);
  if (!l || !token()) return () => {};
  void react(l.chat, l.msg, WORKING);
  const ping = () => void api("sendChatAction", { chat_id: l.chat, action: "typing" }).catch(() => {});
  ping();
  clearInterval(typing.get(taskId));
  const timer = setInterval(ping, 4500);
  typing.set(taskId, timer);
  const stop = () => { clearInterval(timer); if (typing.get(taskId) === timer) typing.delete(taskId); };
  setTimeout(stop, 45 * 60e3).unref(); // never show "typing…" forever
  return stop;
}

/** No subscription is free right now: say so once, so a 👀 with no answer isn't a mystery. */
export async function taskWaiting(taskId: number, until: number) {
  const l = linked(taskId);
  if (!l || !token() || kv.get(`tg_waitnote_${taskId}`)) return;
  kv.set(`tg_waitnote_${taskId}`, 1);
  const at = new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  await send(l.chat, `⏸ All your subscriptions are busy or at their limit. I'll start this around ${at}. (#${taskId})`).catch(() => {});
}

// ---------- setup (run on your Mac) ----------

export async function setToken(t: string): Promise<string> {
  if (!/^\d+:[\w-]{30,}$/.test(t)) throw new Error("That doesn't look like a bot token (it should look like 123456:ABC-…).");
  const me = await api("getMe", {}, t);
  writeFileSync(TOKEN_FILE, t + "\n", { mode: 0o600 });
  chmodSync(TOKEN_FILE, 0o600);
  kv.del("tg_offset");
  kv.set("tg_bot", me.username);
  return me.username;
}

export function newPairCode(): string {
  const code = String(randomInt(100000, 1000000));
  kv.set("tg_pair_code", code);
  kv.set("tg_pair_expires", Date.now() + 10 * 60e3);
  kv.set("tg_pair_fails", 0);
  return code;
}

export function telegramStatus() {
  return { token: !!token(), owner: owner(), botName: kv.get("tg_bot") };
}

export function telegramOff() {
  if (existsSync(TOKEN_FILE)) unlinkSync(TOKEN_FILE);
  for (const k of ["tg_owner", "tg_offset", "tg_thread", "tg_pair_code", "tg_bot"]) kv.del(k);
}

// ---------- messages from your phone ----------

const HELP = `Send any message and I'll run it on the best subscription, then reply here.
Follow-ups continue the same conversation for ${THREAD_MINUTES} min.

/new <task> — start a fresh conversation
/via claude|codex|gemini|copilot|cursor|grok|ollama <task> — pick the model
@~/folder <task> — work in a folder (default: the Orrery inbox folder)
/status — which subscriptions are ready
/tasks — recent tasks
/show <n> — full result of task n
/work — what you've been working on
/unfinished — sessions that stopped early
/skills — skills Orrery has written
/skill <what> — ask it to write a skill
/watch <link> <question> — watch a video and answer (or send a video with the question as its caption)
/video <idea> — make a short video
/game <idea> — make a browser game`;

function parseTask(text: string): { prompt: string; cwd?: string; via?: string; fresh: boolean } {
  let s = text.trim(), via: string | undefined, cwd: string | undefined, fresh = false;
  for (;;) {
    let m: RegExpMatchArray | null;
    if ((m = s.match(/^\/new(?:@\w+)?\s*/i))) { fresh = true; s = s.slice(m[0].length); }
    else if ((m = s.match(/^\/via(?:@\w+)?\s+(claude|codex|gemini|copilot|cursor|grok|ollama)\s*/i))) { via = m[1].toLowerCase(); s = s.slice(m[0].length); }
    else if ((m = s.match(/^@(\S+)\s*/))) {
      const p = m[1].replace(/^~(?=\/|$)/, homedir());
      cwd = isAbsolute(p) ? p : resolve(homedir(), p);
      fresh = true; s = s.slice(m[0].length);
    } else break;
  }
  return { prompt: s, cwd, via, fresh };
}

function taskLine(t: Task) {
  const icon = { done: "✅", failed: "❌", running: "⚙️", waiting: "⏳", queued: "⏳" }[t.status] ?? "•";
  return `${icon} #${t.id} ${t.provider ?? ""} — ${t.prompt.replace(/\s+/g, " ").slice(0, 60)}`;
}

async function handleOwner(chatId: string, text: string, msgId?: number): Promise<string | undefined> {
  const cmd = text.trim().match(/^\/(\w+)(?:@\w+)?\s*(.*)$/s);
  switch (cmd?.[1]?.toLowerCase()) {
    case "start": case "help": return HELP;
    case "status":
      return PROVIDERS.map((p) => { const r = readiness(p); return `${r.ok ? "✓" : "✗"} ${p.label}: ${r.why}`; }).join("\n");
    case "tasks": return listTasks(10).map(taskLine).join("\n") || "No tasks yet.";
    case "show": {
      const t = getTask(Number(cmd[2]));
      return t ? `${taskLine(t)}\n\n${(t.status === "failed" ? t.error ?? t.result : t.result ?? t.error) ?? "(no output yet)"}` : "No such task.";
    }
    case "work": return workText();
    case "video": case "game": {
      const idea = cmd[2].trim();
      if (!idea) return `Describe it, e.g. /${cmd[1]} ${cmd[1] === "game" ? "a space dodger where you avoid asteroids" : "a 20-second hype clip for my Roblox game"}`;
      const m = queueMake(cmd[1].toLowerCase() as MakeKind, idea, { origin: `telegram:${chatId}` });
      wake();
      link([m.id, m.imagesTask], chatId, msgId);
      const icon = cmd[1].toLowerCase() === "game" ? "🎮" : "🎬";
      return `${icon} Making your ${cmd[1].toLowerCase()}.${m.imagesTask ? " Gemini draws the images first, then an agent builds it." : ""} I'll send it here when it's ready. (#${m.id})`;
    }
    case "watch": {
      const m = cmd[2].trim().match(/^(https?:\/\/\S+)\s*(.*)$/s);
      if (!m) return "Send /watch <link> <question>, e.g. /watch https://youtu.be/… what happens in this?\nOr send me a video with your question as the caption.";
      const w = queueWatch(m[1], m[2].trim() || "Describe what happens in this video, with timestamps.", { origin: `telegram:${chatId}` });
      kv.set("tg_thread", w.id);
      link([w.id], chatId, msgId);
      wake();
      return `🎞 Watching it: downloading, pulling frames and the transcript, then an agent takes a look. (#${w.id})`;
    }
    case "skills": {
      const all = listSkills();
      return all.length ? all.map((s) => `${s.disabled ? "○" : "●"} ${s.name} — ${s.description}`).join("\n") : "No skills yet. Ask for one with /skill <what>.";
    }
    case "skill": {
      if (!cmd[2].trim()) return "Say what the skill is for, e.g. /skill publishing a Roblox update";
      mkdirSync(INBOX_WORKDIR, { recursive: true });
      const id = addTask({ prompt: skillRequestPrompt(cmd[2].trim()), cwd: INBOX_WORKDIR, kind: "writing" });
      updateTask(id, { origin: `telegram:${chatId}` } as any);
      wake();
      link([id], chatId, msgId);
      return `✍️ Writing a skill for "${cmd[2].trim()}". (#${id})`;
    }
    case "unfinished": return unfinishedText();
  }
  const { prompt, cwd, via, fresh } = parseTask(text);
  if (!prompt) return "What should I do? Send /help for options.";

  // Continue the last conversation unless told otherwise.
  const last = getTask(Number(kv.get("tg_thread") ?? 0));
  const cont = !fresh && last && last.session_id && last.provider && (!via || via === last.provider)
    && ["done", "failed"].includes(last.status) && Date.now() - last.updated_at < THREAD_MINUTES * 60e3;

  if (cwd && !existsSync(cwd)) return `No folder at ${cwd}.`;
  mkdirSync(INBOX_WORKDIR, { recursive: true });
  const id = addTask({ prompt, cwd: cont ? last!.cwd : cwd ?? INBOX_WORKDIR, via: cont ? last!.provider! : via });
  updateTask(id, { origin: `telegram:${chatId}`, ...(cont ? { provider: last!.provider, session_id: last!.session_id } : {}) } as any);
  kv.set("tg_thread", id);
  link([id], chatId, msgId);
  wake();
  return msgId ? undefined : `⏳ On it. (#${id})`; // the 👀 / 👌 reactions are the acknowledgement
}

/** A video you sent in the chat: download it (bots can fetch up to 20 MB) and queue a watch task. */
async function watchUpload(chatId: string, msg: any): Promise<string> {
  const v = msg.video ?? msg.video_note ?? msg.animation ?? (String(msg.document?.mime_type ?? "").startsWith("video/") ? msg.document : undefined);
  if ((v.file_size ?? 0) > 20e6) return "That video is over 20 MB, which is the most a bot can download. Send a link with /watch instead, or a shorter clip.";
  const f = await api("getFile", { file_id: v.file_id });
  const res = await fetch(`${API}/file/bot${token()}/${f.file_path}`, { signal: AbortSignal.timeout(300e3) });
  if (!res.ok) return `Couldn't download the video (${res.status}).`;
  const dir = join(PROJECTS_DIR, "Telegram uploads");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${Date.now()}${extname(f.file_path) || ".mp4"}`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  const w = queueWatch(file, String(msg.caption ?? "").trim() || "Describe what happens in this video, with timestamps.", { origin: `telegram:${chatId}` });
  kv.set("tg_thread", w.id);
  link([w.id], chatId, msg.message_id);
  wake();
  return `🎞 Got the video. Pulling frames and the transcript, then an agent takes a look. (#${w.id})`;
}

async function handle(msg: any, log: (m: string) => void) {
  const chatId = String(msg.chat?.id ?? "");
  const text: string = msg.text ?? "";
  const isVideo = msg.video || msg.video_note || msg.animation || String(msg.document?.mime_type ?? "").startsWith("video/");
  if (msg.chat?.type === "private" && isVideo && chatId === owner()) {
    try { await send(chatId, await watchUpload(chatId, msg)); } catch (e) { await send(chatId, `Couldn't take that video: ${(e as Error).message}`); }
    return;
  }
  if (msg.chat?.type !== "private" || !text) return;

  if (chatId === owner()) {
    const reply = await handleOwner(chatId, text, msg.message_id);
    if (reply) await send(chatId, reply);
    return;
  }
  // Not the owner: the only thing anyone else can do is pair, and only while a code from your Mac is active.
  const code = kv.get("tg_pair_code"), exp = Number(kv.get("tg_pair_expires") ?? 0);
  if (!code || Date.now() > exp) return; // no pairing in progress: stay silent
  const digits = text.replace(/[^\d]/g, ""); // accepts "/pair 123456", "123456", "123 456"
  if (digits.length !== 6) {
    await send(chatId, "To connect, send the 6-digit code shown on your Mac (just the numbers).");
    return;
  }
  if (digits === code) {
    kv.set("tg_owner", chatId);
    kv.del("tg_pair_code");
    log(`telegram: paired with chat ${chatId}`);
    await send(chatId, `Paired. This chat now controls Orrery.\n\n${HELP}`);
  } else {
    const fails = Number(kv.get("tg_pair_fails") ?? 0) + 1;
    kv.set("tg_pair_fails", fails);
    if (fails >= 5) { kv.del("tg_pair_code"); log("telegram: pairing code cancelled after 5 wrong tries"); }
    await send(chatId, fails >= 5 ? "Too many wrong codes. Run `h telegram pair` on your Mac for a new one." : "That code didn't match. Check the code on your Mac and try again.");
  }
}

// ---------- results back to your phone ----------

const NAMES: Record<string, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini", copilot: "Copilot", cursor: "Cursor", grok: "Grok", ollama: "Ollama" };

function took(ms: number) {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** A failure in one plain sentence; the full log is one /show away. */
export function failReason(err: string): string {
  const e = err.toLowerCase();
  if (/no subscription available/.test(e)) return "none of your subscriptions were free";
  if (/usage limit|rate limit|quota|too many requests/.test(e)) return "your subscriptions hit their usage limits";
  if (/timed? ?out|timeout|took too long/.test(e)) return "it took too long and was stopped";
  if (/not logged in|log ?in again|unauthori[sz]ed|authenticat/.test(e)) return "a subscription needs you to log in again (see /status)";
  const prep = err.match(/couldn't prepare the video:\s*(.+)/i);
  if (prep) return `the video couldn't be downloaded or read (${prep[1].trim().replace(/\.$/, "").slice(0, 150)})`;
  if (/command failed|exit(ed)? (with )?code|non-zero exit/.test(e)) return "the agent stopped with an error";
  const first = err.split("\n").map((l) => l.trim()).find(Boolean) ?? "something went wrong";
  return first.replace(/^(error|fatal):\s*/i, "").replace(/\.$/, "").slice(0, 200);
}

/** Called when a task finishes. Telegram tasks always reply; schedule results get forwarded too. */
export async function deliver(t: Task, log: (m: string) => void) {
  clearInterval(typing.get(t.id)); typing.delete(t.id);
  const chat = t.origin?.startsWith("telegram:") ? t.origin.slice(9) : owner();
  if (!chat || !token() || !t.origin) return;
  if (!t.origin.startsWith("telegram:") && !t.origin.startsWith("schedule:") && !t.origin.startsWith("make:") && t.origin !== "auto-resume" && t.origin !== "dashboard") return;
  const head = t.origin.startsWith("schedule:") ? `🕗 **${t.origin.slice(9)}**\n\n` : t.origin === "auto-resume" ? "🔁 **Resumed session finished**\n\n" : t.origin === "dashboard" ? "🖥 **From the dashboard**\n\n" : "";
  const body = t.status === "done"
    ? (t.result ?? "").trim()
    : `❌ **Couldn't finish this:** ${failReason(t.error ?? t.result ?? "")}.\nSend /show ${t.id} for the details.`;
  const made = t.status === "done" && t.profile === "make" ? madeFile(t.cwd) : undefined;
  const footer = [NAMES[t.provider ?? ""] ?? t.provider, took(t.updated_at - t.created_at), `#${t.id}`].filter(Boolean).join(" · ");
  const foot = `\n\n*${footer}*${made && made.kind !== "video" ? `\n📁 \`${made.file.replace(homedir(), "~")}\`` : ""}`;
  try {
    if (made?.kind === "video" && made.bytes < 49 * 1024 * 1024) {
      const short = head.length + body.length <= 850; // captions max out at 1024 characters
      await sendFile(chat, "sendVideo", "video", made.file, short ? `${head}${body}${foot}` : `${head.trim()}${head ? "\n\n" : ""}*${footer}*`);
      if (!short) await send(chat, body);
      log(`telegram: sent video for #${t.id} (${Math.round(made.bytes / 1e6)} MB)`);
    } else {
      await send(chat, `${head}${body}${foot}`);
      log(`telegram: sent result for #${t.id}`);
    }
  } catch (e) { log(`telegram reply failed: ${(e as Error).message}`); }
  kv.del(`tg_msg_${t.id}`); kv.del(`tg_waitnote_${t.id}`);
}

// ---------- the poller (runs inside the daemon) ----------

export async function runTelegram(log: (m: string) => void) {
  let announced = "";
  for (;;) {
    const t = token();
    if (!t) { await new Promise((r) => setTimeout(r, 15e3)); continue; }
    try {
      if (announced !== t) {
        const me = await api("getMe");
        kv.set("tg_bot", me.username);
        log(`telegram: @${me.username} listening${owner() ? "" : " — not paired yet, run `h telegram pair`"}`);
        announced = t;
      }
      const updates = await api("getUpdates", { offset: Number(kv.get("tg_offset") ?? 0), timeout: 50, allowed_updates: ["message", "callback_query"] });
      for (const u of updates) {
        kv.set("tg_offset", u.update_id + 1);
        if (u.message) await handle(u.message, log).catch((e) => log(`telegram: ${(e as Error).message}`));
        if (u.callback_query) await onCallback(u.callback_query, log).catch((e) => log(`telegram: ${(e as Error).message}`));
      }
    } catch (e: any) {
      if (e.name === "TimeoutError" || e.name === "AbortError") continue; // a long-poll that stalled: just poll again
      log(e.code === 409
        ? "telegram: another program is reading this bot's messages (each bot can only have one). Use a bot just for Orrery."
        : `telegram: ${e.message}`);
      if (e.code === 401) { announced = ""; log("telegram: token rejected — run `h telegram setup` again"); }
      await new Promise((r) => setTimeout(r, e.code === 409 ? 60e3 : 10e3));
    }
  }
}
