---
name: Orrery
description: One assistant on your Mac, running on the Claude, ChatGPT and Gemini plans you already pay for.
colors:
  night: "#0A0B0C"
  void: "#000000"
  terminal-black: "#050606"
  carbon: "#121314"
  coal: "#1A1B1D"
  ash: "#26282A"
  smoke: "#3A3D40"
  iron: "#8E9296"
  pewter: "#A8ACB0"
  bone: "#C9CCCD"
  chalk: "#EDEEEE"
  deep: "#11212D"
  harbor: "#253745"
  ice: "#A8C0D8"
  tide: "#6090C0"
  current: "#1878A8"
  line: "rgb(255 255 255 / .08)"
  line-strong: "rgb(255 255 255 / .14)"
  fill: "rgb(255 255 255 / .035)"
  fill-strong: "rgb(255 255 255 / .07)"
  claude: "oklch(0.74 0.12 50)"
  codex: "oklch(0.80 0.11 168)"
  gemini: "oklch(0.74 0.12 275)"
  go: "#4CC38A"
  wait: "#F0C24B"
  info: "#78AEF0"
  stop: "#F27A5E"
typography:
  display:
    fontFamily: "Young Serif, Iowan Old Style, Georgia, serif"
    fontSize: "clamp(38px, 5.4vw, 72px)"
    fontWeight: 400
    lineHeight: 1.04
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "Young Serif, Iowan Old Style, Georgia, serif"
    fontSize: "clamp(30px, 3.6vw, 46px)"
    fontWeight: 400
    lineHeight: 1.08
    letterSpacing: "-0.015em"
  headline-product:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Display, Segoe UI Variable Display, Segoe UI, system-ui, sans-serif"
    fontSize: "clamp(30px, 4.2vw, 44px)"
    fontWeight: 300
    lineHeight: 1.1
    letterSpacing: "-0.03em"
  title-page:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Display, Segoe UI Variable Display, Segoe UI, system-ui, sans-serif"
    fontSize: "clamp(26px, 3vw, 32px)"
    fontWeight: 400
    lineHeight: 1.1
    letterSpacing: "-0.025em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Segoe UI, system-ui, sans-serif"
    fontSize: "19px"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Segoe UI, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.55
  body-product:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Segoe UI, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.4
  mono:
    fontFamily: "ui-monospace, SF Mono, Menlo, monospace"
    fontSize: "13.5px"
    fontWeight: 400
    lineHeight: 1.7
rounded:
  code: "6px"
  control: "12px"
  card-sm: "14px"
  card: "16px"
  panel: "20px"
  composer: "26px"
  device: "38px"
  pill: "999px"
spacing:
  page-pad-brand: "clamp(18px, 4vw, 56px)"
  page-pad-product: "clamp(16px, 3.2vw, 44px)"
  row-y: "14px"
  row-x: "20px"
  gap-sm: "8px"
  gap-md: "12px"
  gap-lg: "16px"
  section-y: "clamp(72px, 12vh, 140px)"
  content-brand: "1200px"
  content-product: "1180px"
  composer: "780px"
components:
  button-primary:
    backgroundColor: "{colors.chalk}"
    textColor: "{colors.night}"
    rounded: "{rounded.pill}"
    padding: "10px 20px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "#FFFFFF"
    textColor: "{colors.night}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.chalk}"
    rounded: "{rounded.pill}"
    padding: "10px 20px"
    height: "44px"
  button-ghost-hover:
    backgroundColor: "{colors.fill-strong}"
  button-product:
    backgroundColor: "transparent"
    textColor: "{colors.chalk}"
    rounded: "{rounded.pill}"
    padding: "6px 14px"
  button-product-hover:
    backgroundColor: "{colors.chalk}"
    textColor: "{colors.night}"
  chip:
    backgroundColor: "{colors.fill}"
    textColor: "{colors.bone}"
    rounded: "{rounded.pill}"
    padding: "6px 14px"
    height: "36px"
  chip-hover:
    backgroundColor: "{colors.fill-strong}"
  input-field:
    backgroundColor: "rgb(0 0 0 / .35)"
    textColor: "{colors.chalk}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
    height: "40px"
  panel:
    backgroundColor: "rgb(18 19 20 / .78)"
    rounded: "{rounded.panel}"
  list-row:
    padding: "14px 20px"
  composer:
    rounded: "{rounded.composer}"
    padding: "6px"
    width: "{spacing.composer}"
  send-button:
    backgroundColor: "{colors.chalk}"
    textColor: "{colors.night}"
    rounded: "{rounded.pill}"
    size: "42px"
  menu:
    backgroundColor: "rgb(22 23 25 / .94)"
    rounded: "18px"
    padding: "6px"
    width: "300px"
---

# Design System: Orrery

## Overview

**Creative North Star: "The Working Orrery"**

Orrery is a small brass-and-glass machine seen at night: a lit sun (your Mac) at the centre, three provider planets on tilted slate orbits, and tasks travelling between them. The system is graphite ground, chalk type and one cool steel-blue light; colour beyond that is reserved for the three planets and for state. Everything that moves is the machine working, never decoration for its own sake.

Two registers share one palette. The **brand register** (the public home page) is editorial: Young Serif display, generous section rhythm, a live canvas orrery as the hero, one vertical timeline rail, a terminal and a phone. The **product register** (the dashboard at /app) is a calm native-feeling instrument: system type, translucent graphite panels over a chosen sky background, pill controls, dense list rows. Both are dark-only (`color-scheme: dark`).

The build ships under a strict CSP (`default-src 'none'; script-src 'self'; style-src 'self'`) with no build-time dependencies. That is a design constraint as much as a security one: no inline `style=""`, no inline script, no web-font CDNs, no icon fonts. Dynamic visuals are canvas or CSS custom properties set through CSSOM (`el.style.setProperty("--fill", ...)`).

**Key Characteristics:**
- Graphite near-black ground (#0A0B0C) with chalk text and a single cool accent (ice).
- Provider identity carried by three equal-lightness OKLCH hues: Claude amber, ChatGPT mint, Gemini violet.
- Pills everywhere a thing is pressed; soft, large radii on containers; hairline white-alpha borders.
- Young Serif is the only display voice on brand surfaces; system UI type in the product.
- Motion is mechanical and purposeful (orbiting, travelling, filling a rail) and stops fully under reduced motion or Calm mode.
- All demo imagery on public pages is invented data.

## Colors

A graphite-and-slate night with one steel-blue light, three planet hues for providers, and four signal colours used only for state.

### Primary
- **Ice** (ice): the one lit thing. Focus rings, links, the timeline fill, orbit strokes (as `rgb(168 192 216 / .22)`), the current-page icon in the menu, terminal prompts, the logo ring. Never a large fill.

### Secondary
- **Claude Amber** (claude): Claude's planet, dot, model pill, live task highlight, and the composer tint when Claude is chosen.
- **ChatGPT Mint** (codex): ChatGPT/Codex planet and pill. Token name stays `codex` to match the code.
- **Gemini Violet** (gemini): Gemini planet and pill.

### Tertiary
- **Tide** (tide), **Current** (current), **Deep** (deep), **Harbor** (harbor): the slate ramp, used only inside atmospheric radial glows (the Night sky, the phone screen) and never as UI fills.

### Neutral
- **Night** (night): page ground on every surface; also `theme-color`.
- **Void** (void) and **Terminal Black** (terminal-black): wells that sit below the ground: answer blocks, terminal, code block, phone bezel.
- **Carbon** (carbon): raised cards and timeline fragments; panels use it at 78% alpha.
- **Coal** (coal), **Ash** (ash): terminal title bar, inline code, the active menu row, the segmented-control knob.
- **Smoke** (smoke): off switches, dashed link lines, scrollbar thumb.
- **Iron** (iron): tertiary text: fine print, timestamps, placeholders, sublines.
- **Pewter** (pewter): secondary text and unselected controls.
- **Bone** (bone): ledes, chip text, body inside cards.
- **Chalk** (chalk): primary text and the primary button fill.
- **Line / Line Strong** (line, line-strong): hairline borders as white alpha, never a solid grey.
- **Fill / Fill Strong** (fill, fill-strong): resting and hover tint for chips, menu rows and options.

### Signal
- **Go** (go) done, income, switch on. **Wait** (wait) usage limit, queued, "resting". **Info** (info) running. **Stop** (stop) failed, spend, destructive.

### Named Rules
**The One Light Rule.** Ice is the only accent that is not a provider or a state. If something is lit and it is not a planet or a status, it is ice.

**The Planets Are Equals Rule.** The seven provider hues share lightness and chroma (L 0.74 to 0.80, C 0.11 to 0.12), and each provider is drawn with its own logo on the home page (Simple Icons paths, plus Lobe Icons for ChatGPT and Grok), never as a plain sphere. Never brighten one provider to make it the hero; prominence comes from state (awake vs resting), not hue.

**The Signal Is State Rule.** Go, wait, info and stop mark status, money direction, or destructive intent only. A resting provider shows wait text, not a red planet.

**The Alpha Line Rule.** Borders and dividers are white at 7 to 16% alpha so they sit correctly over any sky background.

## Typography

**Display Font:** Young Serif 400, self-hosted woff2 (latin and latin-ext subsets, `font-display: swap`, preloaded), fallback Iowan Old Style, Georgia.
**Body Font:** the Apple system text stack (SF Pro Text, Segoe UI fallbacks).
**Label/Mono Font:** ui-monospace / SF Mono / Menlo for terminal, install commands, paths, elapsed timers.

**Character:** a warm, slightly bookish serif speaks for the brand; the system face does the work. On the dashboard everything is system type so it feels like part of the Mac.

### Hierarchy
- **Display** (Young Serif 400, clamp 38 to 72px, 1.04, balanced): the home-page h1 only.
- **Headline** (Young Serif 400, clamp 30 to 46px, 1.08): home-page section h2s.
- **Headline, product** (SF Pro Display 300, clamp 30 to 44px, 1.1, -0.03em): the dashboard Home greeting h1 and the lock screen.
- **Title, page** (SF Pro Display 400, clamp 26 to 32px): dashboard inner-page headings.
- **Title** (600, 19px): timeline beats; dashboard section h3s run 500 at 16px.
- **Body** (16px/1.55 brand, 15px/1.5 product): ledes cap at 52ch, beat copy at 46ch, page intros at 62 to 64ch.
- **Label** (12.5 to 14px, 400 to 500, sentence case): statuses, sublines, table heads, pill text. No uppercase tracking.
- **Mono** (13.5px/1.7 terminal, 14px/1.85 install, 12 to 13px paths and timers).

### Named Rules
**The One Serif Rule.** Young Serif is used at display and headline sizes on brand surfaces and nowhere else: never for body, labels, buttons, or numbers.

**The Tabular Numbers Rule.** Every count, time, amount and elapsed timer sets `font-variant-numeric: tabular-nums`.

## Layout

**Brand register.** A content column of 1200px plus `clamp(18px, 4vw, 56px)` side padding, centred; the sticky nav and footer share the column. The hero is a two-column grid (1fr pitch, 1.15fr orrery canvas) at min(820px, 100svh minus 70px). Sections open with `clamp(72px, 12vh, 140px)` of top space and a head capped at 640px. The day timeline is a 92px time column, a 1px rail, a beat column and a fragment column. At 920px the hero stacks with the orrery first, the timeline drops to two columns, and the terminal and phone stack with a vertical dashed link; at 640px everything is one column and the nav keeps only the GitHub icon and the dashboard pill.

**Product register.** The top bar deliberately spans the full viewport width with the logo-menu at the far left and the status, day-range and rescan controls at the right (an owner decision; it is not aligned to the content grid). Page content sits in a 1180px column, centred. Home is a centred stack: orb (150px), h1, a 780px composer, summary, glance chips, then "Working now" at the same 780px, then Open work and Sessions per day (side by side at 1180px from 1080px wide, stacked at 780px below that). Inner pages use a head row and full-width panels of rows; Money splits 1.5fr / 1fr above 860px. At 640px rows stack their side cluster beneath the title, tables become labelled blocks, and secondary top-bar text hides.

Rhythm: 8, 12 and 16px gaps between controls; rows pad 14px by 20px; panels and cards pad 14 to 22px. Safe-area insets are respected at top and bottom on both surfaces.

### Named Rules
**The Full-Width Bar Rule.** The dashboard top bar runs edge to edge while content is a centred 1180px column. Do not "fix" this by boxing the bar into the grid.

## Elevation & Depth

Depth is tonal and atmospheric first: wells darker than the ground (void, terminal black), raised surfaces one step lighter (carbon), and translucent panels over a fixed sky layer. Shadows are long, soft and very dark, falling below the object; they read as distance, never as an outline. Floating overlays (page menu, model sheet, toast) are the only frosted elements.

### Shadow Vocabulary
- **Fragment drop** (`box-shadow: 0 18px 40px -24px rgb(0 0 0 / .9)`): timeline fragments on the home page.
- **Device drop** (`box-shadow: 0 40px 80px -40px rgb(0 0 0 / .9)`): terminal, phone.
- **Composer lift** (`box-shadow: 0 30px 80px -30px rgb(0 0 0 / .8), inset 0 1px 0 rgb(255 255 255 / .06)`): the dashboard task composer.
- **Overlay** (`box-shadow: 0 24px 60px -12px rgb(0 0 0 / .7)` with `backdrop-filter: blur(20px) saturate(1.3)`): menu and model sheet; the toast uses `0 18px 40px -10px` with `blur(16px)`.

### Sky backgrounds
The dashboard renders a fixed layer behind everything: Night (the default: two radial glows, current at 16% from top-left and harbor at 45% from top-right, over night; the glow is a kept owner preference), Snow, Stars, Aurora (three blurred drifting OKLCH blobs), Rain and Fireflies (canvas). All stop under Calm mode or reduced motion.

### Named Rules
**The Frost Is For Floating Rule.** Backdrop blur belongs only to things that float above the page (menu, sheet, toast). Resting panels are translucent graphite without blur, and the brand register uses no glass.

## Shapes

Round and soft. Anything pressed is a full pill (999px): primary and ghost buttons, chips, segmented controls, model pills, the key row, feed items, the demo tag. Containers step up in radius with size: inline code 6px, fields 12px, small cards 14px, fragments and code blocks 16px, panels 20px, the composer 26px (22px on phones), the phone frame 38px. Status dots and planets are circles. Icons are 16px line glyphs on a 16-unit grid, stroke 1.6, round caps and joins, drawn as inline SVG symbols. The logo is a sun with a tilted, masked orbit ring, a planet and a small moon.

## Components

### Buttons
Quiet, confident pills; the light one is the only filled thing on a screen.
- **Shape:** full pill (999px), 44px tall on the brand register, 38px in the nav.
- **Primary:** chalk fill, night text, 500 weight (Install, Unlock, solid dashboard buttons). Hover goes to pure white.
- **Ghost:** transparent with a line-strong border and chalk text; hover adds 6% white and a 24% border.
- **Product button:** transparent, line-strong border, 13px; hover inverts to a chalk fill with night text.
- **Send:** a 42px chalk circle that blends 55% toward the selected provider hue.
- **Press:** `transform: scale(.97)` on active, 150ms on the shared out-curve.

### Chips
- **Style:** fill-tinted pill, line border, bone 13px text, 36px minimum height; glance chips pair a bold chalk count with a label.
- **State:** hover to fill-strong and line-strong. Rescan shows a spinning icon when busy and turns go-green when done.

### Model pills (provider picker)
Each provider is a pill carrying `data-p` that sets `--pc`. Selected: chalk text over a 16% provider tint with a 42% provider border; the model name is drawn at 70% provider into chalk. Press-and-hold opens the model sheet. An unavailable provider dims its glyph to 45%.

### Segmented control
A dark recessed track (black at 45%, line border, 3px inset) with a sliding ash knob positioned through CSSOM (width plus translateX, 420ms on the out-curve). Used for the day-range switch, which is hidden on pages it does not filter.

### Cards / Containers
- **Corner Style:** 20px panels, 18px work cards, 16px fragments.
- **Background:** carbon, or `rgb(18 19 20 / .78)` over the sky.
- **Shadow Strategy:** none on resting panels; see Elevation for fragments, devices, composer.
- **Border:** 1px line; fragments mix 28% of their provider hue into the line.
- **Internal Padding:** list rows 14px by 20px separated by top hairlines; fragments 14px by 16px.

### Inputs / Fields
- **Style:** black at 35% over the panel, line-strong border, 12px radius, 40px minimum height, 15px text.
- **Focus:** the border shifts to ice at 50%; the composer border takes the selected provider at 45%.
- **Error:** form notes and answer blocks turn stop-coloured; success notes turn go.

### Navigation
- **Brand:** sticky nav with a night-to-transparent gradient (no blur); logo plus wordmark at left, pewter text links and a small ghost pill at right.
- **Product:** the logo is the menu button (wordmark, current page name in pewter, a chevron that flips). It opens a 300px frosted menu of icon rows; the current page is an ash row with an ice icon, and counts sit right-aligned in tabular iron.

### Status
An icon plus a short word at 12.5px pewter; the icon carries the signal: running (info, spinning), done (go), waiting, queued or limit (wait), failed or stopped (stop), draft or open (ice).

### Switch
A 46 by 28px pill: smoke when off, go when on, with a 22px chalk knob that slides 18px.

### The Orrery (signature)
A canvas hero on the home page: the Mac as a glowing sun with "Your Mac" labelled beneath it (beneath the outer orbit on narrow canvases), three tilted ice orbits (tilt applied to the y radius), labelled provider planets, task particles with trails that travel to the chosen planet, and a pulse ring on arrival. One plan is always shown resting at 35% opacity with wait-coloured "resting until 4:00 pm", and a task is always mid-flight. A feed of pills under the canvas narrates the routing, and a "Demo, made-up tasks" tag sits at top right.

### The Dotted Orb (signature)
A canvas sphere of dots that sits above the dashboard greeting and on the lock screen (150px, 132px on phones). Work cards in "Working now" run a moving dot field behind their text, and loading skeletons use slow-drifting dot grids with a sweep. All of it stops in Calm mode.

### Timeline rail (signature, brand)
A 1px line-strong rail with an ice overlay that scales to the scroll position through a `--fill` custom property, 11px hollow ice nodes (wait for the limit beat), times in tabular pewter, and a dashboard fragment beside each beat.

## Do's and Don'ts

### Do:
- **Do** keep every surface on night (#0A0B0C) with chalk text, and let ice be the single accent.
- **Do** use the chart steps for filled bars: Claude `oklch(0.66 0.135 50)`, ChatGPT `oklch(0.695 0.115 168)`, Gemini `oklch(0.62 0.15 275)`. They are the provider hues a step darker, so large fills pass contrast and colour-blind checks on a panel. Stack them in that order with 2px gaps, and keep the legend, tooltip and table.
- **Do** colour providers only through `data-p` and `--pc` with the three OKLCH tokens, mixing tints with `color-mix(in oklab, ...)`.
- **Do** set dynamic visuals through CSSOM (`style.setProperty`) or canvas; the CSP forbids inline style and script.
- **Do** self-host every font and asset; no third-party origins, no build step, no npm dependencies.
- **Do** use invented tasks, projects and numbers in any public demo, and label the demo as made up.
- **Do** make every animation stop under `prefers-reduced-motion` and the dashboard's Calm mode.
- **Do** use pills for anything pressed and hairline alpha borders for anything contained.
- **Do** keep the dashboard top bar full-width and the content at 1180px, and keep the Night background's radial glow.

### Don't:
- **Don't** use Young Serif for body, buttons, labels or numbers, or put it on the dashboard.
- **Don't** add a feature-card grid, a pricing scaffold or glass panels to the brand register.
- **Don't** use signal colours decoratively, or a fourth hue for a provider.
- **Don't** add `style=""` attributes, inline `<script>`, or external font, icon or analytics origins.
- **Don't** show the owner's real projects, folders or money in public imagery.
- **Don't** blur resting panels; frost is only for the menu, sheet and toast.
