import { resolve } from "node:path";
import { POLL_SECONDS, VAULT_SYNC_SECONDS } from "./config.ts";
import { addTask, clearCooldown, cooldownUntil, getTask, listTasks, recoverStale, updateTask } from "./db.ts";
import { remember } from "./memory.ts";
import { PROVIDERS, readiness } from "./providers.ts";
import { classifyKind, route, type Kind } from "./router.ts";
import { processOne } from "./worker.ts";

const HELP = `h — Orrery, your personal agent harness

  h do "<task>" [--in DIR] [--via claude|codex|gemini|copilot|cursor|grok|ollama] [--kind code|research|writing|quick|media]
                         queue a task and run it now, printing the answer
  h add "<task>" [...]   queue a task for the daemon to run later
  h daemon               keep working through the queue (resumes after usage limits)
  h list                 recent tasks
  h show <id>            full result of a task
  h retry <id>           put a failed task back in the queue
  h route "<task>"       show which subscription would get a task, without running it
  h status               which subscriptions are ready / benched
  h unbench <provider>   clear a usage-limit cooldown early
  h remember "<fact>"    add a fact to long-term memory
  h make video "<idea>"  make a short video (h make game "<idea>" for a browser game)
  h watch <file|link> "<question>"  an agent watches a video (frames + transcript) and answers
  h skills               list the skills Orrery has written
  h skill "<what>"       ask it to write a skill for something
  h telegram [setup|pair|off]  chat with Orrery from your phone

  Work tracker
  h work [days]          what you worked on across all projects, and what was left unfinished
  h resume <session-id>  queue an unfinished Claude Code / Codex / Gemini session to continue
  h dashboard [port]     open the tracker as a page in your browser (default 4777)
  h scan                 re-index session logs and git now (and refresh the vault notes)

  Schedules and always-on
  h schedules            list scheduled tasks and when each runs next
  h run-schedule "<name>" run one schedule right now (to test it)
  h remote setup <url>   reach the dashboard from your phone via your own Vercel project (see README)
  h install              start the daemon at login and keep it running (macOS launchd)
  h uninstall            stop it and remove it from login
  h logs                 follow the background daemon's log

  Obsidian vault (set "vault" in harness.config.json)
  h vault                refresh project notes and today's work log, and pick up Inbox tasks
`;

function flags(args: string[]) {
  const out: Record<string, string> = {}; const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) out[args[i].slice(2)] = args[++i];
    else rest.push(args[i]);
  }
  return { f: out, text: rest.join(" ") };
}

const ago = (ms: number) => { const s = Math.round((Date.now() - ms) / 1000); return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`; };

const [cmd, ...args] = process.argv.slice(2);
switch (cmd) {
  case "do":
  case "add": {
    const { f, text } = flags(args);
    if (!text) { console.error("Give the task in quotes."); process.exit(1); }
    if (f.via && !PROVIDERS.some((p) => p.name === f.via)) { console.error(`Unknown provider ${f.via}`); process.exit(1); }
    const id = addTask({ prompt: text, cwd: resolve(f.in ?? process.cwd()), kind: f.kind, via: f.via });
    if (cmd === "add") { console.log(`queued #${id}`); break; }
    // Run this one task now, in the foreground.
    for (;;) {
      const t = getTask(id)!;
      if (t.status === "done") { console.log(`\n${t.result}\n\n— #${id} via ${t.provider}`); break; }
      if (t.status === "failed") { console.error(`#${id} failed: ${t.error}`); process.exit(1); }
      if (t.not_before > Date.now()) { console.log(`#${id} is waiting (${t.error}). It stays queued; run \`h daemon\` to finish it later.`); break; }
      updateTask(id, { status: "queued" }); // make sure this task is next
      await processOne();
    }
    break;
  }
  case "daemon": {
    // One daemon at a time (launchd and a terminal one would double-run schedules).
    const { existsSync, readFileSync, writeFileSync, unlinkSync } = await import("node:fs");
    const { DATA_DIR } = await import("./config.ts");
    const pidFile = `${DATA_DIR}/daemon.pid`;
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, "utf8"));
      let alive = false;
      try { process.kill(pid, 0); alive = pid !== process.pid; } catch {}
      if (alive) { console.error(`Orrery is already running (pid ${pid}). Stop it first, or use \`h logs\`.`); process.exit(1); }
    }
    writeFileSync(pidFile, String(process.pid));
    const cleanup = () => { try { if (readFileSync(pidFile, "utf8") === String(process.pid)) unlinkSync(pidFile); } catch {} process.exit(0); };
    process.on("SIGINT", cleanup); process.on("SIGTERM", cleanup);
    const n = recoverStale();
    if (n) console.log(`recovered ${n} interrupted task(s)`);
    console.log(`Orrery running — checking the queue every ${POLL_SECONDS}s (Ctrl+C to stop)`);
    const say = (m: string) => console.log(new Date().toLocaleTimeString(), m);
    const { scan } = await import("./tracker.ts");
    const { refreshLimits, scanUsage } = await import("./usage.ts");
    const { syncVault, vaultInfo } = await import("./vault.ts");
    const { runSchedules, autoResume, ensureSchedulesFile, SCHEDULES_FILE } = await import("./schedule.ts");
    ensureSchedulesFile();
    say(`schedules: ${SCHEDULES_FILE}`);
    if (vaultInfo().on) say(`vault: ${vaultInfo().harness} (Inbox, project notes, daily log)`);
    const { runTelegram } = await import("./telegram.ts");
    const { idle } = await import("./wake.ts");
    void runTelegram(say);
    const { runWhatsApp } = await import("./whatsapp.ts");
    void runWhatsApp(say); // does nothing until data/whatsapp.json exists
    const { runRemote } = await import("./remote.ts");
    void runRemote(say); // does nothing until h remote setup
    let lastSync = 0;
    for (;;) {
      if (Date.now() - lastSync > VAULT_SYNC_SECONDS * 1000) {
        lastSync = Date.now();
        try { await scan(); await scanUsage(); void refreshLimits(); for (const e of syncVault()) say(e); } catch (e) { say(`vault sync failed: ${e}`); }
        try { for (const e of [...runSchedules(), ...autoResume()]) say(e); } catch (e) { say(`schedules failed: ${e}`); }
        try { await (await import("./bank.ts")).bankTick(say); } catch (e) { say(`money import failed: ${e}`); }
      }
      const worked = await processOne(say);
      if (worked) lastSync = 0; // reflect finished tasks in the vault right away
      else await idle(POLL_SECONDS * 1000);
    }
  }
  case "telegram": {
    const tg = await import("./telegram.ts");
    const sub = args[0] ?? "status";
    if (sub === "setup") {
      // The token is typed by you, hidden, and saved to an owner-only file. It never goes on screen or in logs.
      console.log("1. In Telegram, message @BotFather, send /newbot, and pick a name.\n   Make a NEW bot just for Orrery (a bot can only be read by one program).\n2. Paste the token BotFather gives you below (it stays hidden).");
      let t: string;
      if (args.includes("--clipboard")) {
        // Read the token straight from the clipboard (copy it from Telegram first). It's never shown.
        const { execFileSync } = await import("node:child_process");
        t = cleanPasted(execFileSync("pbpaste").toString());
        console.log(`Read ${t.length} characters from the clipboard.`);
      } else {
        console.log("   (Paste with Cmd+V, then press Enter. You'll see • dots, not the token. Or Ctrl+C and run: h telegram setup --clipboard)");
        t = await readHidden("Bot token: ");
      }
      if (!t) { console.error("Nothing was entered. Copy the token in Telegram, then run: h telegram setup --clipboard"); process.exit(1); }
      try {
        const name = await tg.setToken(t.trim());
        const code = tg.newPairCode();
        console.log(`\nSaved. Your bot is @${name}.\n3. Open https://t.me/${name} on your phone and send:\n\n   /pair ${code}\n\n(The code works once and expires in 10 minutes. The daemon must be running: h install.)`);
      } catch (e) { console.error((e as Error).message); process.exit(1); }
    } else if (sub === "pair") {
      const st = tg.telegramStatus();
      if (!st.token) { console.error("Run `h telegram setup` first."); process.exit(1); }
      console.log(`Send this to @${st.botName ?? "your bot"} from your phone (works once, 10 minutes):\n\n   /pair ${tg.newPairCode()}${st.owner ? "\n\nNote: pairing a new chat replaces the current one." : ""}`);
    } else if (sub === "off") {
      tg.telegramOff();
      console.log("Telegram disconnected: token deleted and pairing cleared.");
    } else {
      const st = tg.telegramStatus();
      console.log(!st.token ? "Telegram: not set up (h telegram setup)" : `Telegram: @${st.botName ?? "?"} — ${st.owner ? "paired with your chat" : "not paired yet (h telegram pair)"}`);
    }
    break;
  }
  case "list": {
    for (const t of listTasks(Number(args[0] ?? 20)))
      console.log(`#${String(t.id).padEnd(4)} ${t.status.padEnd(8)} ${(t.provider ?? "-").padEnd(7)} ${ago(t.updated_at).padStart(4)}  ${t.prompt.slice(0, 70)}`);
    break;
  }
  case "show": {
    const t = getTask(Number(args[0]));
    if (!t) { console.error("No such task"); process.exit(1); }
    console.log(`#${t.id} ${t.status} via ${t.provider ?? "-"} (kind ${t.kind}, ${t.attempts} attempts) in ${t.cwd}\n\n> ${t.prompt}\n\n${t.result ?? ""}${t.error && t.status !== "done" ? `\n\nerror: ${t.error}` : ""}`);
    break;
  }
  case "retry": {
    updateTask(Number(args[0]), { status: "queued", attempts: 0, not_before: 0 });
    console.log(`#${args[0]} re-queued`);
    break;
  }
  case "route": {
    const { f, text } = flags(args);
    const kind = (f.kind as Kind) ?? classifyKind(text);
    const r = route(kind, f.via);
    console.log(`kind: ${kind} → ${r.provider?.name ?? "nobody free"}`);
    for (const o of r.order) console.log(`  ${o.available ? "✓" : "✗"} ${o.name.padEnd(7)} ${o.why}`);
    break;
  }
  case "status": {
    for (const p of PROVIDERS) {
      const r = readiness(p); const cd = cooldownUntil(p.name);
      console.log(`${r.ok && !cd ? "✓" : "✗"} ${p.label.padEnd(50)} ${cd ? `benched until ${new Date(cd).toLocaleString()}` : r.ok ? "ready" : r.why}`);
    }
    break;
  }
  case "scan": {
    const { scan } = await import("./tracker.ts");
    const t = Date.now();
    await scan(console.log);
    const { syncVault } = await import("./vault.ts");
    for (const e of syncVault()) console.log(e);
    console.log(`done in ${((Date.now() - t) / 1000).toFixed(1)}s`);
    break;
  }
  case "vault": {
    const { scan } = await import("./tracker.ts");
    const { syncVault, vaultInfo } = await import("./vault.ts");
    const v = vaultInfo();
    if (!v.on) { console.log('No vault set. Add {"vault": "/path/to/vault"} to harness.config.json.'); break; }
    await scan();
    const ev = syncVault();
    console.log(`vault: ${v.vault}\n` + (ev.length ? ev.map((e) => "  " + e).join("\n") : "  nothing changed"));
    break;
  }
  case "work": {
    const { scan, summary } = await import("./tracker.ts");
    await scan();
    (await import("./vault.ts")).syncVault();
    const days = Number(args[0] ?? 7);
    const { projects, unfinished } = summary(days);
    const when = (ms: number) => ago(ms).padStart(4) + " ago";
    console.log(`\nProjects active in the last ${days} days\n`);
    for (const p of projects) {
      const g = p.git ? `  git: ${p.git.branch || "detached"}, ${p.git.commits_7d} commits/7d${p.git.dirty ? `, ${p.git.dirty} uncommitted` : ""}` : "";
      console.log(`  ${p.label}`);
      console.log(`    ${p.sessions} sessions, ${p.turns} prompts, +${p.lines_added}/-${p.lines_removed} lines, last ${when(p.last_activity)}${p.unfinished ? `, ${p.unfinished} unfinished` : ""}${g}`);
    }
    console.log(`\nLeft unfinished (${unfinished.length})\n`);
    for (const s of unfinished) {
      const why = s.state === "limit" ? `usage limit${s.reset_at ? ` (reset ${new Date(s.reset_at).toLocaleString()})` : ""}` : s.state === "error" ? "stopped on an error" : s.state === "stopped" ? "you stopped it mid-task" : "no reply to last prompt";
      console.log(`  [${s.source}] ${s.title ?? s.first_prompt?.slice(0, 60)} — ${when(s.last_activity)}, ${why}`);
      console.log(`    last ask: ${s.last_prompt?.slice(0, 110)}`);
      console.log(`    resume:   h resume ${s.session_id.slice(0, 8)}`);
    }
    console.log();
    break;
  }
  case "resume": {
    const { getSession } = await import("./tracker.ts");
    const s = getSession(args[0] ?? "");
    if (!s || !s.cwd) { console.error("No session with that id (run `h work` to see them)"); process.exit(1); }
    const via = s.source === "codex" || s.source === "gemini" ? s.source : "claude";
    const note = args.slice(1).join(" ");
    const id = addTask({ prompt: note || "Continue the work from where this session stopped, then say what you finished.", cwd: s.cwd, via });
    updateTask(id, { provider: via, session_id: s.session_id });
    console.log(`queued #${id}: resume ${via} session ${s.session_id.slice(0, 8)} in ${s.cwd}\nRun \`h daemon\` (or it runs on the next daemon tick).`);
    break;
  }
  case "dashboard": {
    const { serveDashboard } = await import("./dashboard.ts");
    serveDashboard(Number(args[0] ?? 4777));
    break;
  }
  case "remote": {
    const r = await import("./remote.ts");
    const sub = args[0];
    if (sub === "setup" || sub === "new-key") {
      const url = args[1] ?? r.loadRemote()?.url;
      if (!url) { console.log("Usage: h remote setup https://your-project.vercel.app"); process.exit(1); }
      const out = r.setupRemote(url, sub === "new-key");
      console.log(`${out.newKey ? "Made a new key" : "Kept your key"} and saved it in ${r.REMOTE_FILE} (only readable by you).

1. In your Vercel project, add this environment variable (Settings → Environment Variables), then redeploy:

   HARNESS_AUTH_HASH=${out.authHash}

   It's a fingerprint of the key, not the key itself.

2. Open this link on each phone or computer you want to use. Keep it private: it's the key.

   ${out.link}

The daemon picks this up within 30 seconds (h install if it isn't running).${sub === "new-key" ? "\nOld links stop working once you update HARNESS_AUTH_HASH." : ""}`);
    } else if (sub === "link") {
      const c = r.loadRemote();
      console.log(c ? r.link(c) : "Not set up yet. Run: h remote setup https://your-project.vercel.app");
    } else if (sub === "status") {
      const c = r.loadRemote();
      if (!c) { console.log("Off. Run: h remote setup https://your-project.vercel.app"); break; }
      console.log(`Relay: ${c.url}\nHARNESS_AUTH_HASH on Vercel should be: ${r.authHash(c)}`);
      try {
        const { snapshot } = await import("./dashboard.ts");
        const n = await r.pushSnapshot(c, snapshot());
        console.log(`Test push worked (${Math.round(n / 1024)} KB, encrypted).`);
      } catch (e) { console.log(`Test push failed: ${(e as Error).message}`); }
    } else if (sub === "off") {
      r.remoteOff();
      console.log("Stopped sending to the hosted dashboard and deleted the key here. To wipe what's stored, delete the Vercel project or its Redis database.");
    } else if (sub === "deploy") {
      const { execFileSync } = await import("node:child_process");
      const { HOME } = await import("./config.ts");
      const web = (await import("node:path")).join(HOME, "web");
      // Build here (the page comes from ../src) and upload the finished output.
      const v = (...a: string[]) => execFileSync("npx", ["--yes", "vercel@latest", ...a], { cwd: web, stdio: "inherit" });
      v("pull", "--yes", "--environment=production");
      v("build", "--prod");
      v("deploy", "--prebuilt", "--prod");
    } else {
      console.log(`h remote setup <url>   turn on the hosted dashboard (prints the link and the Vercel setting)
h remote link          print your private link again
h remote status        check the relay accepts this Mac
h remote new-key       replace the key (old links stop working)
h remote deploy        build web/ and deploy it with the Vercel CLI
h remote off           stop sending and delete the key here`);
    }
    break;
  }
  case "schedules": {
    const { scheduleStatus, SCHEDULES_FILE } = await import("./schedule.ts");
    const st = scheduleStatus();
    console.log(`${SCHEDULES_FILE}\n`);
    for (const x of st.schedules)
      console.log(`  ${x.on ? "on " : "off"}  ${x.when.padEnd(16)} ${x.name.padEnd(22)} ${x.on && x.next ? "next " + new Date(x.next).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : ""}${x.via ? "  via " + x.via : ""}`);
    for (const e of st.errors) console.log(`  ! ${e}`);
    console.log(`\nEdit that note (on your phone too) to change them. Test one now: h run-schedule "<name>"`);
    break;
  }
  case "run-schedule": {
    const { readSchedules } = await import("./schedule.ts");
    const s = readSchedules().schedules.find((x) => x.name.toLowerCase() === args.join(" ").toLowerCase());
    if (!s) { console.error("No schedule with that name. See: h schedules"); process.exit(1); }
    const { mkdirSync } = await import("node:fs");
    mkdirSync(s.cwd, { recursive: true });
    const id = addTask({ prompt: s.prompt, cwd: s.cwd, via: s.via, kind: "writing" });
    updateTask(id, { origin: `schedule:${s.name}` } as any);
    for (;;) {
      const t = getTask(id)!;
      if (t.status === "done") { console.log(`\n${t.result}\n\n— #${id} via ${t.provider}`); break; }
      if (t.status === "failed" || t.not_before > Date.now()) { console.error(`#${id} ${t.status}: ${t.error}`); break; }
      updateTask(id, { status: "queued" });
      await processOne();
    }
    break;
  }
  case "install":
  case "uninstall":
  case "logs": {
    const { install, uninstall, logs } = await import("./service.ts");
    if (cmd === "install") install(); else if (cmd === "uninstall") uninstall(); else logs();
    break;
  }
  case "unbench": clearCooldown(args[0]); console.log(`${args[0]} cleared`); break;
  case "remember": remember(args.join(" ")); console.log("saved to memory"); break;
  case "make": {
    const kind = args[0];
    const idea = args.slice(1).filter((a) => a !== "--no-images").join(" ").trim();
    if ((kind !== "video" && kind !== "game") || !idea) { console.error('Usage: h make video "<idea>"   or   h make game "<idea>"   [--no-images]'); process.exit(1); }
    const { queueMake } = await import("./make.ts");
    const m = queueMake(kind, idea, { images: !args.includes("--no-images") });
    console.log(`queued #${m.id}: ${kind} in ${m.dir}${m.imagesTask ? `\n  step 1 (#${m.imagesTask}): Gemini makes the images\n  step 2 (#${m.id}): Claude builds it in a sandbox` : ""}\nYou'll get a notification (and the file in Telegram) when it's done.`);
    break;
  }
  case "watch": {
    const [source, ...q] = args;
    if (!source) { console.error('Usage: h watch <video file or link> "<question>"   [--via claude|codex|gemini]'); process.exit(1); }
    const { queueWatch } = await import("./watch.ts");
    const { resolve: res } = await import("node:path");
    const vi = q.indexOf("--via"); const via = vi >= 0 ? q.splice(vi, 2)[1] : undefined;
    const src = /^https?:\/\//i.test(source) ? source : res(source);
    const w = queueWatch(src, q.join(" ").trim() || "Describe what happens in this video, with timestamps.", { via });
    console.log(`queued #${w.id}: watching ${source}\n  folder: ${w.dir}\nFrames, transcript and timeline go in watch/ there. h show ${w.id} for the answer.`);
    break;
  }
  case "skills": {
    const { listSkills, skillUses, SKILLS_DIR } = await import("./skills.ts");
    const all = listSkills(), uses = skillUses();
    if (!all.length) console.log(`No skills yet. They appear in ${SKILLS_DIR} as Orrery learns, or ask: h skill "<what>"`);
    for (const s of all) console.log(`${s.disabled ? "○" : "●"} ${s.name.padEnd(32)} used ${String(uses.get(s.name)?.uses ?? 0).padStart(3)}×  ${s.description.slice(0, 70)}`);
    break;
  }
  case "skill": {
    const what = args.join(" ").trim();
    if (!what) { console.error('Say what the skill is for, e.g. h skill "publishing a Roblox update"'); process.exit(1); }
    const { skillRequestPrompt } = await import("./skills.ts");
    const { INBOX_WORKDIR } = await import("./config.ts");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(INBOX_WORKDIR, { recursive: true });
    const id = addTask({ prompt: skillRequestPrompt(what), cwd: INBOX_WORKDIR, kind: "writing" });
    updateTask(id, { origin: "skill" } as any);
    console.log(`queued #${id}: write a skill for "${what}". The daemon will pick it up; see it with h skills.`);
    break;
  }
  default: console.log(HELP);
}

/** Strip terminal paste markers and other escape codes, plus whitespace, from pasted text. */
export function cleanPasted(s: string): string {
  return s.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, "").replace(/[\x00-\x1f\x7f\s]/g, "");
}

/** Read a line from the terminal, showing • for each character instead of the text itself. */
function readHidden(question: string): Promise<string> {
  return new Promise((done) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    if (!stdin.isTTY) { let d = ""; stdin.on("data", (c) => (d += c)); stdin.on("end", () => done(cleanPasted(d.split("\n")[0]))); return; }
    let s = "";
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding("utf8");
    const onData = (chunk: string) => {
      if (chunk === "\u0003") { process.stdout.write("\n"); process.exit(130); }
      // A paste can arrive in one chunk, wrapped in escape codes and ending in a newline.
      const enter = /[\r\n]/.test(chunk);
      for (const c of chunk.split(/[\r\n]/)[0]) {
        if (c === "\u007f" || c === "\b") { if (s.length) { s = s.slice(0, -1); process.stdout.write("\b \b"); } }
        else { s += c; }
      }
      const shown = cleanPasted(s).length;
      process.stdout.write(`\r${question}${"•".repeat(shown)}\x1b[K`);
      if (enter) { stdin.setRawMode(false); stdin.pause(); stdin.off("data", onData); process.stdout.write("\n"); done(cleanPasted(s)); }
    };
    stdin.on("data", onData);
  });
}
