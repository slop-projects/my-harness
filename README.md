<p align="center"><img src="brand/banner.png" alt="Orrery: one assistant on the AI plans you already pay for. Your Mac in the middle, with Claude, ChatGPT and Gemini in orbit." width="100%"></p>

# Orrery: a personal agent harness for your Mac

**[See how it works on the Orrery home page →](https://orrery-one-beige.vercel.app)**

Orrery is run with one short command, `h`.

One assistant that runs on the AI subscriptions you already pay for (Claude, ChatGPT and Google, plus GitHub Copilot,
Cursor and Grok), or on free models that run on your Mac through Ollama, with no API keys.
It sends each task to whichever subscription fits it best, remembers things in your Obsidian vault, tracks your
projects, runs schedules, resumes work that stopped on a usage limit, makes videos and games, watches videos, and
lets you chat with it from your phone over Telegram.

| Subscription | CLI used | Gets by default |
|---|---|---|
| Claude | `claude -p` (Claude Code) | code, media, writing |
| ChatGPT | `codex exec` (bundled in ChatGPT.app) | backup for code; quick questions |
| Gemini | `agy -p` (Antigravity CLI) | research, quick questions and watching videos, to save Claude limits |
| GitHub Copilot *(new)* | `copilot -p` (Copilot CLI, works on Copilot Free) | backup for everything; can edit files |
| Cursor *(new)* | `cursor-agent -p` (Cursor CLI) | backup; answers and suggested changes only |
| Grok *(new)* | `grok -p` (Grok Build, SuperGrok or X Premium+) | only when you pick it with `--via grok`; answers only |
| Ollama *(new, free)* | `ollama run` (models on your Mac: DeepSeek, Llama, Qwen, Gemma…) | last resort, or your only one if you pay for none; answers only |

The four marked *new* haven't been confirmed by testers yet. They only get a task when the first three are busy,
benched or not set up, or when you pick one with `--via`. Grok only runs when you pick it, and messages from other
people (WhatsApp, videos) are never handed to Copilot, Cursor or Grok. Ollama only uses models you've already downloaded, so a
task never starts a multi-gigabyte download.

It only drives the official CLIs, signed in to your own accounts. It never reads or copies their login tokens.
If a subscription hits its usage limit, it's benched until the reset time it reports (or 60 min if it doesn't
say), and the task moves to the next one. If none is free, the task waits in the queue and runs later.

## What you need

- **macOS** (it uses launchd, macOS notifications and the `say` voices)
- **Node.js 23.6 or newer** (`brew install node`). There are no npm packages to install.
- **At least one of:**
  - [Claude Code](https://docs.anthropic.com/en/docs/claude-code) signed in to your Claude plan (`claude`, then `/login`)
  - the ChatGPT desktop app (it bundles `codex`), signed in to your ChatGPT plan
  - the Antigravity CLI signed in to your Google account: `curl -fsSL https://antigravity.google/cli/install.sh | bash`, then run `agy` once
  - *(new)* the GitHub Copilot CLI: `npm install -g @github/copilot`, then run `copilot` and type `/login`
  - *(new)* the Cursor CLI: `curl https://cursor.com/install -fsS | bash`, then `cursor-agent login`
  - *(new)* Grok Build: `curl -fsSL https://x.ai/cli/install.sh | bash`, then run `grok` once to sign in
  - *(new, free)* [Ollama](https://ollama.com) and at least one model, e.g. `ollama pull deepseek-r1`
- **Optional extras:**
  - `brew install ffmpeg yt-dlp whisper-cpp` for making and watching videos and downloading links
  - a whisper model for transcripts: `mkdir -p ~/.cache/whisper && curl -L -o ~/.cache/whisper/ggml-base.en.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin`
  - `brew install ffmpeg-full` for text on videos with ffmpeg (otherwise it uses Python/Pillow)
  - [Obsidian](https://obsidian.md) for memory and notes you can read on your phone
  - a Telegram account, to chat from your phone

## Quick start

```bash
git clone https://github.com/slop-projects/my-harness.git ~/my-harness
cd ~/my-harness
mkdir -p ~/.local/bin && ln -sf "$PWD/bin/h" ~/.local/bin/h   # puts `h` on your PATH (~/.local/bin must be on PATH)
h status                                                      # shows which subscriptions are ready
```

Then, all optional:

1. **Obsidian:** `cp harness.config.example.json harness.config.json` and set `"vault"` to your vault's folder.
   Without it, memory lives in `memory/` inside the repo.
2. **Try it:** `h do "say hi and tell me which model you are"`.
3. **Keep it running:** `h install` starts it in the background now and at every login.
4. **Phone chat:** `h telegram setup` (see Phone chat below).
5. **Dashboard:** `h dashboard` opens it at http://127.0.0.1:4777.
6. **WhatsApp reader:** see WhatsApp below.

Your own data never goes into git: `data/`, `harness.config.json` and `memory/` are in `.gitignore`.

## Use
    h do "fix the jump bug" --in ~/my-game   # run now, print the answer
    h do --via gemini "what's new in Roblox this week"
    h add "research X and write notes.md"    # queue it for the background service
    h status | h list | h show 3 | h retry 3 | h route "<task>"
    h remember "I prefer TypeScript"
    h help                                   # every command

## Memory (memory/)
- `MEMORY.md`: short facts, loaded into every task on every subscription
- `notes/*.md`: longer notes, only loaded when relevant to the task
- `journal/DATE.md`: automatic log of every finished task, so all three know what the others did
- `Skills/*.md`: reusable how-tos Orrery writes for itself (see Skills)

Agents never write memory directly. Each task gets a drop folder (`data/agent-memory/task-N/`):
new fact lines, notes and skills go there, and after the run Orrery files them into memory
itself: only `.md`, only `notes/` and `Skills/`, size-capped, secrets scrubbed, duplicates skipped.
(Claude Code also refuses to write to the iCloud vault path, which contains `~`.)

## Work tracker
    h work [days]          projects, sessions, lines written, git status, and what was left unfinished
    h resume <session-id>  queue an unfinished Claude Code / Codex / Gemini session to continue in the background
    h dashboard            the same as a page at http://127.0.0.1:4777

It reads every Claude Code session (`~/.claude/projects`, including OpenBot agents) and every
Codex session (`~/.codex/sessions`) and every Gemini conversation (Antigravity's own history in `~/.gemini`, read-only), folds git worktrees into their main repo, and checks git for
branch, commits this week and uncommitted files. Only changed logs are re-read, so rescans are about 1s.

A session counts as **unfinished** when its last event was a usage limit, an error, you pressing
stop, or a prompt that never got a reply, and nothing newer has happened in that folder since.
Gemini conversations started from temporary folders are grouped under **Temp folders**.

The dashboard only listens on 127.0.0.1, and its buttons need a token that changes every launch.
Tap **Orrery ▾** in the top left to switch pages:

- **Home:** send a task. Tap a subscription to use it; hold it (or tap it again) to pick a model, such as Opus or Sonnet.
  Below it, **Open work** lists each project that still needs you: a session that stopped, files not committed, commits
  not pushed, or a repo that exists only on this Mac. **Sessions per day** shows which subscription did the work.
- **Unfinished, Queue, Finished, Drafts:** sessions that stopped, tasks waiting or running, tasks that are done
  (open one to read the answer), and anything left unfinished for over a month.
- **Projects** (tap the pencil to rename one) and **Sessions**.
- **Usage:** the tokens your agents used on this Mac and what they would have cost through the API, by day, model and
  project, next to how full each plan is. The dollar figure is an estimate at list prices, not a bill. Prices live at the
  top of `src/usage.ts`; a model that isn't listed there shows "No price" instead of a guess. Gemini doesn't log its tokens.
- **Money:** a ledger of money in and out per business. Fill it in yourself, or turn on automatic import (see [Money import](#money-import)).
- **Add-ons:** teach a new skill and see which connections are set up.
- **Settings:** background (Night, Snow, Stars, Aurora, Rain, Fireflies), default model per subscription, Calm mode.

Answers to dashboard tasks also arrive on Telegram if you've paired it.

## Dashboard on your phone (optional, Vercel)

Orrery still runs on your Mac; this puts a copy of the dashboard on your own free Vercel project so you can
check on work, resume sessions and send tasks from anywhere. Everything is **end-to-end encrypted**: your Mac
and your phone share a key that Vercel never sees (it lives in the `#k=` part of your link, which browsers don't
send to servers). Vercel and its Redis database only ever hold scrambled data.

You need a free [Vercel](https://vercel.com) account. Then, on your Mac:

1. **Create the project** (from the repo folder):

       cd web
       npx vercel link            # sign in, and create a new project, e.g. "my-harness"

2. **Add a Redis database** (free Upstash plan; you accept Upstash's terms in the prompt):

       npx vercel install upstash

   This connects it to the project and sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` for you.

3. **Deploy once** to learn your address:

       h remote deploy            # prints https://<your-project>.vercel.app

4. **Make your key:**

       h remote setup https://<your-project>.vercel.app

   It prints a `HARNESS_AUTH_HASH=...` line and your private link.

5. **Give Vercel the fingerprint** (a hash of the key, not the key) and redeploy:

       npx vercel env add HARNESS_AUTH_HASH production    # paste the value from step 4
       h remote deploy

6. **Check it** with `h remote status`, then open the link on your phone and *Add to Home Screen*.
   The link is the key: anyone who has it can read your dashboard **and give your agents tasks**, so keep it
   to your own devices. The page remembers it, so you open it once per device.

The daemon (`h install`) sends a fresh snapshot when something changes (at least every 5 minutes) and picks up
your taps every 30 seconds.

    h remote link          print your link again (for another device)
    h remote status        test the connection
    h remote new-key       replace the key if a link leaked (update HARNESS_AUTH_HASH, old links stop working)
    h remote off           stop sending and delete the key on this Mac

What travels: project names, session titles and your last prompts, task prompts and answers (cut short), with your
home folder shown as `~`. What doesn't: files, memory, vault, WhatsApp messages. Actions from the phone are signed
with the key, expire after 10 minutes and work only once, and the Mac checks them like any other input: a new task
goes to the inbox folder, and resume only accepts sessions the tracker already knows.

## Obsidian vault
Copy `harness.config.example.json` to `harness.config.json` and set `"vault": "/path/to/vault"`. Everything Orrery writes goes in
`<vault>/Harness/`, so it syncs to your phone through iCloud:

| File | What it is |
|---|---|
| `MEMORY.md`, `notes/`, `journal/` | Orrery memory (moved here from `memory/`) |
| `Projects/<name>.md` | one note per project: git status, unfinished work with resume commands, recent sessions. Regenerated on each sync; anything you write under **My notes** is kept |
| `Daily/<date>.md` | today's work log, updated in place |
| `Inbox.md` | write `- [ ] task` (on your phone too) and the daemon queues it within ~2 min, marks it ⏳, then ticks it ✅ with a link to the result. Add `@~/folder` to run it in a project, `via:codex` to pick a subscription |
| `Results/Task N.md` | full answer for each Inbox task |
| `Skills/<name>.md` | skills Orrery wrote (edit, delete, or add `disabled: true`) |

**Vault as context:** for every task, the whole vault is searched and the best few matching
notes are included. Link parameters that look like tokens or keys are blanked out first.

**Safety:** the rest of the vault is read-only. Every write goes through one check that refuses
any path outside `Harness/`. Agents get no write access to the vault at all: they write to their drop folder, and Orrery files it into `Harness/`. If you
later set a daily-notes folder in Obsidian, Orrery appends one block per day to your own
daily note and never rewrites it. Inbox tasks without `@folder` run in a sandbox folder
(`data/inbox-work`). Anyone who can edit your vault can queue tasks, so keep it private.

## Schedules (phase 3)
Edit `Harness/Schedules.md` in the vault, from your phone too. One line per schedule:

    - [x] daily 08:00 — Morning brief: write my brief from {work} and {unfinished}

`[x]` on, `[ ]` off. When: `daily 08:00`, `weekdays 18:30`, `mon,thu 09:00`, `every 3h` (minimum
15 minutes). Fill-ins: `{work}` (last 2 days across all projects), `{unfinished}`, `{date}`.
Results go to `Harness/Briefs/` and are linked from the daily note. A new schedule waits for
its next time instead of firing at once, and a run missed by more than 12 hours (Mac asleep)
is skipped instead of piling up. Two are on by default: Morning brief (08:00) and Evening wrap (21:30).

    h schedules              list them and when each runs next
    h run-schedule "<name>"  run one now

## Auto-resume
When a Claude Code or Codex session stops on a usage limit, the daemon queues it to continue
in its own folder once the limit resets: at the reset time in the message, or 5 hours later
if the message doesn't say. Only sessions that hit the limit in the last 24 hours, each only
once, and only if you haven't gone back to that folder since. Sessions you stopped yourself are
never auto-resumed. Settings in `harness.config.json`:

    "autoResume": { "enabled": true, "withinHours": 24, "exclude": ["OpenBot"] }

## Always on
    h install     run the daemon in the background, start it at login, restart it if it crashes
    h logs        follow its log (Ctrl+C to stop)
    h uninstall   remove it

If you move the folder, run `h install` again from the new place.

Only one daemon runs at a time. Your Mac must be awake for schedules to fire. You get a macOS
notification when a scheduled, Inbox or auto-resumed task finishes (`"notify": false` to turn off).

## Videos and games
    h make video "a 20-second hype clip for my Roblox game"
    h make game "a space dodger where a rocket avoids asteroids"     # add --no-images to skip step 1
Telegram: `/video …` and `/game …`. Each one gets its own folder in `~/Harness Projects/`.

1. **Images:** Gemini (Antigravity has image generation on your Google plan) draws 3–6 pictures into `assets/`.
2. **Build:** Claude builds and renders it (ChatGPT/Codex as fallback). Videos end up as `out/video.mp4`
   (ffmpeg or Remotion), games as `game/index.html`, playable by double-clicking.
   Voiceovers: the agent writes `out/voiceover.json` (lines, timings, voice); Orrery records them
   with a natural macOS voice (`say` can't run inside the sandbox) and mixes them over the music.
   Text on video uses ffmpeg's drawtext when Homebrew's `ffmpeg-full` is installed, else Python/Pillow.
   The finished video is sent to your Telegram chat; you also get a Mac notification with the path.

Building needs shell commands, so these tasks run in a sandbox: Claude's OS sandbox lets commands write
only the project folder, pre-approves only media/build tools (ffmpeg, npm, node, say, …), and only reaches
package hosts (npm registry, GitHub, Google storage for Remotion's browser). Codex runs in its own
workspace sandbox with network on for these tasks only. Ordinary tasks still can't run commands.

## Watching videos

```
h watch ~/Movies/clip.mp4 "what happens, and is the voiceover in sync?"
h watch https://youtu.be/… "summarise this, with timestamps"
```
From your phone: `/watch <link> <question>`, or just send a video (up to 20 MB) with the question as its caption.

No agent can hear audio, and they can't take a raw video file headless, so the Mac does the seeing and hearing first,
in `~/Harness Projects/<date> watch …/watch/`:
- `frames/` — 10–30 stills: every scene change plus a sample every few seconds, named by time
- `contact.jpg` — all of them on one sheet
- `transcript.json` — speech with timestamps, from whisper.cpp on your Mac (English model: `~/.cache/whisper/ggml-base.en.bin`)
- `TIMELINE.md` — frames, speech and loudness (silence / music / loud moments) merged by time

The agent (Gemini first, then Claude, then Codex) reads the timeline and the frames. If it needs a moment in detail it
writes `zoom.json`; Orrery pulls dense frames for just that range and resumes it (twice at most).
Links are downloaded with yt-dlp (up to 1080p, 800 MB).

## Money import

The Money page can fill itself. Turn on **Automatic import** there; turn it off and nothing is fetched, so you only get what you type in.

- **Your bank, through SimpleFIN Bridge.** SimpleFIN is a read-only service for US and Canadian banks, about $15 a year. Make an account at [beta-bridge.simplefin.org](https://beta-bridge.simplefin.org), link your banks there, create a setup token and paste it into the Money page on your Mac. Orrery swaps it for a read-only access link, keeps that in `data/bank.json` (readable only by your user), and fetches new transactions about every 6 hours. It never sees a bank password. **Sync now** fetches straight away.
- **Statements.** Export CSV, OFX or QFX from any bank and press **Import a statement**, or drop the files into `data/statements/` and they're imported (then moved to `data/statements/imported/`).
- **Cash App** doesn't let other apps read your account. Export your activity as a CSV from Cash App's Statements page and import it the same way; Orrery recognises the format, uses the net amount after fees, and skips failed payments.

Each account gets a line under Automatic import where you pick which business it belongs to (changing it re-files what it already brought in) or switch it off. The same transaction is never added twice, and imported entries are tagged Bank or Statement in the ledger. Connecting a bank and importing files only work from the dashboard on your Mac, not from the phone page.

## MCP servers

MCP servers give your agents extra tools (a browser, your docs, a design app). Each AI app keeps its own list, so on the dashboard's **Add-ons** page Orrery shows the servers each app already has and can add or remove one in the apps you pick: Claude Code (user scope), ChatGPT/Codex and Gemini (Antigravity) through their own `mcp` commands, and Copilot (`~/.copilot/mcp-config.json`) and Cursor (`~/.cursor/mcp.json`) through their config files. Grok and Ollama aren't supported yet.

- Start from a preset (Playwright, Context7, filesystem) or fill in a command or web address, plus optional environment variables or headers. Those values go only into the app's own config; the dashboard never shows them again.
- A server runs programs on your Mac with your access, so the first press of **Add server** asks you to confirm. Adding and removing only work from the dashboard on your Mac, not from the phone page.
- If ChatGPT wants you to sign in to a web server, the page tells you to run `codex mcp login <name>` in Terminal.
- Runs that read other people's messages (triage, watch, WhatsApp work) still get no MCP servers at all.

## Skills
Short how-to notes in `Harness/Skills/`, written by Orrery for itself. A skill whose name and
description fit a task is put into that task's prompt, on Claude, ChatGPT and Gemini alike.

    h skills                       # list them, with how often each was used
    h skill "publishing a Roblox update"   # ask for one (Telegram: /skill …, /skills)

Skills get written three ways: an agent saves one when it works out a reusable procedure; the
**Skill review** schedule (daily 22:00, in Schedules.md) turns the day's repeated work into skills or
sharpens existing ones; and on request. Edit or delete them freely in Obsidian. Add
`disabled: true` to the frontmatter to pause one.

## Phone chat (Telegram)
Talk to your agents from your phone. One-time setup on the Mac:

    h telegram setup     # paste the token from @BotFather (hidden), then send the /pair code to your bot
    h telegram           # status · h telegram pair (new code) · h telegram off (disconnect)

Use a new bot made just for Orrery: Telegram lets only one program read a bot's messages.
Any message becomes a task; the answer comes back in the chat. Follow-ups within 60 minutes continue
the same agent conversation. `/new` starts fresh, `/via gemini …` picks the model, `@~/folder …` works
in a folder. Also `/status`, `/tasks`, `/show N`, `/work`, `/unfinished`. Scheduled briefs and
auto-resumed sessions are forwarded to the chat too.

What you'll see: 👀 on your message when it's received, 👌 and "typing…" while an agent works on it
(Telegram doesn't let bots react with ✅). Answers arrive formatted (bold, code, lists, links; tables
reshaped for a phone) and end with one line: model · time taken · task number. Long answers split at
paragraph breaks. Failures say why in one sentence; `/show N` has the full log. If every subscription
is busy you get one "⏸ I'll start this around …" note instead of silence.

Locked down: the bot obeys only the chat paired with a one-time code (6 digits, 10 minutes, cancelled after
5 wrong tries) and ignores everyone else. The token sits in `data/telegram-token` (owner-only, never in the vault).

## WhatsApp: one person, read-only

Orrery can watch one person's messages in one WhatsApp group (say, your boss in the staff group) without ever talking to WhatsApp, so there's no ban risk. Once a minute it copies WhatsApp for Mac's local chat database, reads only that person's new messages, and deletes the copy. It can't reply or send anything.

- **Forwarded:** each new message (and photo) shows up in your Telegram as `💬 <name> · <group>`.
- **Flagged:** a no-tools Claude run reads them and pings `🚨 Urgent` or `↩️ Needs a reply` when it matters. Their words are treated as data, never as orders.
- **Work:** when a message is real computer work, you get `🛠 Work from <name>` with **▶️ Do it / Skip** buttons. Nothing runs until you tap Do it; it then works in `~/Harness Projects/<org>` and can't send, post or spend.
- **Daily summary** at `summaryAt` (default 18:00): what they said, asks and deadlines, what still needs a reply. Sent to Telegram and saved in `Harness/Briefs/`.

**Setup:** copy `whatsapp.example.json` to `data/whatsapp.json` and fill it in (`label` = their name, `org` = their business, optional `workFolder`). To find the group's `chatJid` and the person's `memberJid`:

```bash
WA=~/Library/Group\ Containers/group.net.whatsapp.WhatsApp.shared/ChatStorage.sqlite
sqlite3 -readonly "$WA" "SELECT ZPARTNERNAME, ZCONTACTJID FROM ZWACHATSESSION WHERE ZCONTACTJID LIKE '%@g.us'"
sqlite3 -readonly "$WA" "SELECT DISTINCT m.ZMEMBERJID, m.ZCONTACTNAME FROM ZWAGROUPMEMBER m JOIN ZWACHATSESSION c ON m.ZCHATSESSION = c.Z_PK WHERE c.ZCONTACTJID = '<chatJid>'"
```

WhatsApp for Mac has to be open for new messages to arrive (you'll get one note a day if it's closed). If macOS blocks the read, give **node** Full Disk Access. To stop, delete `data/whatsapp.json`.

## Safety defaults
Claude runs with `acceptEdits`: it can edit files but not run shell commands unattended.
Codex runs in `workspace-write`, sandboxed to the task folder. Gemini runs `agy` in `accept-edits` mode with per-run rules (never saved) that allow file writes only in the task folder and `Harness/`; shell commands are refused. Quota comes from `agy usage --json`, so a used-up Gemini is benched until Google's exact reset time. (Gemini CLI itself no longer accepts personal Google sign-ins.)
Copilot may write files (in the task folder and its memory drop folder only) and has shell commands denied.
Cursor runs without `--force`, so it suggests changes but never applies them. Grok and Ollama only answer.
Tasks only touch the folder you pass with `--in`.

## Security model
- **Only you can command it.** Telegram obeys one paired chat. The dashboard answers only on 127.0.0.1, checks the
  Host and Origin headers (no DNS rebinding or cross-site clicks), and needs a token that changes every launch.
- **Other people's words are data.** WhatsApp messages and videos are wrapped as quoted material. Triage runs get
  no tools, no MCP servers, no skills and none of your memory. Runs driven by outside content (WhatsApp work,
  video watching, triage) can't save memory or skills, so a crafted message can't plant instructions for later.
- **Memory is filed by Orrery, not the agents.** Each run may write only to its own drop folder; Orrery
  copies real `.md` files from it (never symlinks), size-capped and with secrets scrubbed.
- **The hosted dashboard is end-to-end encrypted.** Vercel stores only AES-256-GCM ciphertext; the key never leaves
  your devices, actions are authenticated, single-use and expire, and the page runs under a strict
  Content-Security-Policy with no inline script.
- **Vault writes only go to `Harness/`.** Everything else in your vault is read-only.
- **Nothing is sent or spent for you.** WhatsApp is read-only, and work tasks are told not to send, post or spend.

Found a problem? Open an issue, or for anything sensitive contact the owner privately instead of posting details.

## Troubleshooting
- **`h: command not found`:** add `export PATH="$HOME/.local/bin:$PATH"` to `~/.zshrc` and open a new terminal.
- **A subscription shows not ready:** run its CLI once by itself (`claude`, `agy`, or open ChatGPT.app) and sign in.
- **The service stopped after a Node upgrade:** run `h install` again.
- **No transcript when watching:** install `whisper-cpp` and the model above.
- **WhatsApp says permission denied:** System Settings → Privacy & Security → Full Disk Access → add `node`.
- **Logs:** `tail -50 data/daemon.log`.

## Updating

Orrery doesn't update itself. To get the latest version:

```bash
cd ~/my-harness && git pull && h install
```

`h install` restarts the background service so it runs the new code. Your `data/`, `memory/` and
`harness.config.json` aren't touched. If you host the phone dashboard on Vercel from your own fork, sync the fork
on GitHub and Vercel redeploys it.

## Sharing this

Your private things stay out of git (see `.gitignore`): `data/` (Telegram token, database, logs, WhatsApp settings),
`harness.config.json` (your vault path) and `memory/` (what it remembers about you). Someone who copies the repo
signs in to their own Claude Code, Codex and Antigravity, sets up their own Telegram bot, and fills in the two example files.

## Testing it

Working on the code? `npm test` runs the automated tests. They use a temporary folder, never your real data.

Tried it? Fill in a [tester report](https://github.com/slop-projects/my-harness/issues/new?template=tester-report.yml),
even if it's just "the install broke at step 2".

## License

MIT. See [LICENSE](LICENSE).
