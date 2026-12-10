# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
- People who already pay for Claude, ChatGPT and/or Google AI plans and own a Mac, who find the GitHub repo and want one assistant that uses those plans instead of API keys. They decide whether to install it.
- The owner and other people already running it, who open the hosted dashboard on their phone to check work and send tasks.

## Product Purpose
Orrery is a personal agent harness that runs on your Mac. You give it a task (from the dashboard, the `h` command, or Telegram) and it runs it on whichever subscription fits best, queues it when every plan is at its usage limit, and resumes work that stopped. The dashboard tracks projects, sessions, queue, finished work, drafts and money. Success: a newcomer understands what it does within seconds and installs it; an existing user gets to their dashboard in one tap.

## Positioning
Runs on subscriptions you already pay for, by driving the official CLIs (Claude Code, Codex, Antigravity) signed in to your own accounts. No API keys, never reads login tokens. Your data stays on your Mac; the phone dashboard is end-to-end encrypted, so the server only stores locked data.

## Operating Context
macOS with launchd, Node 23.6+, no npm dependencies. Optional Obsidian vault for memory, Telegram for phone chat, ffmpeg/yt-dlp/whisper for video work. Hosted dashboard on the user's own Vercel project with Upstash Redis as an encrypted relay.

## Capabilities and Constraints
- Routes tasks: Claude for code/media/writing, ChatGPT as backup and quick questions, Gemini for research and watching videos.
- Usage limits bench a subscription until reset; tasks wait in the queue.
- Pick a specific model per subscription. Schedules, auto-resume, skills it learns, project renaming, a manual money ledger.
- Only Claude, ChatGPT and Gemini can run tasks; adding MCPs/other agents from the page is not built yet.
- No updater: installs are a git clone, updated with git pull.
- Demo imagery must use invented data; never the owner's real projects, folders or numbers.
- Open: login with Google is not built.

## Brand Commitments
- Name: Orrery (formerly Harness). Command: `h`.
- Logo: a sun with an orbit ring, a planet and a small moon (brand/icons). Palette: brand/palette.css (graphite, slate, glow, signal colours).
- Provider colours: Claude amber, ChatGPT mint, Gemini violet.
- Voice: plain, direct, second person, no hype.
