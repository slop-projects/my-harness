// Orrery home page. Demo only: every task and number here is invented.
"use strict";

// Old phone links pointed at /#k=…; the dashboard now lives at /app/.
if (/[#&]k=/.test(location.hash)) location.replace("/app/" + location.hash);

const $ = (id) => document.getElementById(id);
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// ---------- the orrery: Mac in the middle, the plans in orbit, tasks flying out ----------
(() => {
  const cv = $("orrery"), ctx = cv.getContext("2d"), feed = $("feed");
  // Four rings, up to two plans each. Every plan shares one slow turn and keeps its own slot (seven slots around
  // the circle), with a small sway that never closes the gap, so no planet can park behind another.
  // Ollama sits closest: its models run on the Mac itself.
  const P = {
    ollama: { name: "Ollama", r: 0.22, slot: 0 },
    gemini: { name: "Gemini", r: 0.30, slot: 3 },
    grok: { name: "Grok", r: 0.30, slot: 6 },
    claude: { name: "Claude", r: 0.38, slot: 1, awake: false },
    cursor: { name: "Cursor", r: 0.38, slot: 4 },
    codex: { name: "ChatGPT", r: 0.46, slot: 5 },
    copilot: { name: "Copilot", r: 0.46, slot: 2 },
  };
  Object.values(P).forEach((p, i) => Object.assign(p, { color: "", awake: p.awake ?? true, base: p.slot * (Math.PI * 2 / 7) + 0.6, a: 0, sway: 0.7 + i * 0.13 }));
  const RINGS = [...new Set(Object.values(P).map((p) => p.r))];
  const OUTER = 0.46, TURN = 0.00009, SWAY = 0.16; // SWAY stays well under half a slot (0.45 rad)
  const JOBS = [
    ["gemini", "Research laptops for school"],
    ["claude", "Fix the double jump in my platformer"],
    ["codex", "Rename these photos by date"],
    ["claude", "Cut a Short from yesterday's stream", "video"],
    ["gemini", "Watch this lecture and take notes"],
    ["claude", "Write the launch post for the update"],
    ["codex", "Quick question: 40 °C in Fahrenheit?"],
    ["copilot", "Fix the failing test in my repo"],
    ["ollama", "Summarize my journal, offline"],
    ["gemini", "What's new in Roblox this week?"],
    ["cursor", "Suggest a cleaner layout for this page"],
    ["grok", "Ask Grok: what are people saying about the update?"],
  ];
  // Each plan's mark, the same glyphs the dashboard uses (16-unit grid). "s" = stroked, "f" = filled.
  const GLYPH = {
    claude: [["s", "M8 1.5v13M1.5 8h13M3.4 3.4l9.2 9.2M12.6 3.4l-9.2 9.2"]],
    codex: [["s", "M8 1.8 13.4 4.9v6.2L8 14.2 2.6 11.1V4.9z"], ["f", "M9.6 8a1.6 1.6 0 1 1-3.2 0 1.6 1.6 0 1 1 3.2 0z"]],
    gemini: [["f", "M8 1c.6 3.6 3.4 6.4 7 7-3.6.6-6.4 3.4-7 7-.6-3.6-3.4-6.4-7-7 3.6-.6 6.4-3.4 7-7z"]],
    copilot: [["s", "M8.4 8a3.2 3.2 0 1 1-6.4 0 3.2 3.2 0 1 1 6.4 0zM14 8a3.2 3.2 0 1 1-6.4 0 3.2 3.2 0 1 1 6.4 0z"]],
    cursor: [["s", "M8 2 14 13H2z"]],
    grok: [["s", "M13.8 8a5.8 5.8 0 1 1-11.6 0 5.8 5.8 0 1 1 11.6 0zM11.6 3.2 4.4 12.8"]],
    ollama: [["s", "M14 8a6 6 0 1 1-12 0 6 6 0 1 1 12 0z"], ["f", "M10.4 8a2.4 2.4 0 1 1-4.8 0 2.4 2.4 0 1 1 4.8 0z"]],
  };
  for (const k in GLYPH) GLYPH[k] = GLYPH[k].map(([m, path]) => [m, new Path2D(path)]);
  const sphere = [];
  for (let i = 0, N = 360; i < N; i++) { const y = 1 - (i / (N - 1)) * 2, r = Math.sqrt(1 - y * y), t = i * 2.399963; sphere.push([Math.cos(t) * r, y, Math.sin(t) * r]); }
  let W = 0, H = 0, d = 1, spin = 0, last = 0, jobI = 1, nextJob = 1800, clock = 0, cycle = 0, turn = 0;
  const flights = [], waiting = [];
  const CYCLE = 26000, WAKE = 11000;
  let TILT = 0.5; // flattened further on wide stages so the outer orbit and its label fit the height

  function size() {
    d = Math.min(2, devicePixelRatio || 1);
    W = cv.width = Math.round(cv.clientWidth * d); H = cv.height = Math.round(cv.clientHeight * d);
    for (const k of Object.keys(P)) P[k].color = css("--" + k) || "#ccc";
    TILT = Math.min(0.5, (0.78 * H) / unit());
  }
  const center = () => [W / 2, H * 0.46];
  const unit = () => Math.min(W, H * 2);
  function pos(p) {
    const [cx, cy] = center(), R = unit() * p.r;
    return [cx + Math.cos(p.a) * R, cy + Math.sin(p.a) * R * TILT, Math.sin(p.a)];
  }
  function say(text, p, cls) {
    const li = document.createElement("li");
    if (p) li.dataset.p = p;
    if (cls) li.className = cls;
    li.innerHTML = p ? `<svg class="i g" aria-hidden="true"><use href="#p-${p}"/></svg>` : "<i></i>";
    li.append(text);
    feed.append(li);
    while (feed.children.length > 3) feed.firstElementChild.remove();
    [...feed.children].forEach((x, i, all) => x.classList.toggle("old", i < all.length - 1));
  }
  function route([want, title, kind]) {
    if (P[want].awake) return want;
    if (kind === "video") return null; // only Claude makes videos: wait for it
    return want === "claude" ? "codex" : want;
  }
  function launch(job) {
    const to = route(job);
    if (!to) { waiting.push({ job, t: 0 }); say(`${job[1]}: waits for Claude`, null, "wait"); return; }
    flights.push({ to, t: 0, job });
    const note = to !== job[0] ? ` (Claude is resting)` : "";
    say(`${job[1]} → ${P[to].name}${note}`, to);
  }
  function drawSun(cx, cy, R) {
    const g = ctx.createRadialGradient(cx, cy, R * 0.3, cx, cy, R * 3.2);
    g.addColorStop(0, "rgba(96,144,192,.20)"); g.addColorStop(1, "rgba(96,144,192,0)");
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R * 3.2, 0, 7); ctx.fill();
    const ca = Math.cos(spin), sa = Math.sin(spin), ct = Math.cos(0.4), st = Math.sin(0.4);
    for (const [x0, y0, z0] of sphere) {
      const x = x0 * ca + z0 * sa, z1 = -x0 * sa + z0 * ca, y = y0 * ct - z1 * st, z = y0 * st + z1 * ct, depth = (z + 1) / 2;
      const s = (0.6 + depth * 1.3) * d;
      ctx.fillStyle = `rgba(230,236,242,${0.14 + depth * depth * 0.8})`;
      ctx.fillRect(cx + x * R - s / 2, cy + y * R - s / 2, s, s);
    }
    ctx.fillStyle = "rgba(201,204,205,.9)"; ctx.font = `500 ${12 * d}px -apple-system, system-ui, sans-serif`; ctx.textAlign = "center";
    ctx.fillText("Your Mac", cx, cy + unit() * OUTER * TILT + 30 * d); // under the outer orbit, clear of the inner planets' labels
  }
  function drawPlanet(k) {
    const p = P[k], [x, y] = pos(p), r = 12 * d, dim = p.awake ? 1 : 0.4;
    if (p.pulse > 0) { ctx.strokeStyle = p.color; ctx.lineWidth = 1.5 * d; ctx.globalAlpha = p.pulse; ctx.beginPath(); ctx.arc(x, y, r + (1 - p.pulse) * 18 * d, 0, 7); ctx.stroke(); }
    // A dark disc tinted with the plan's colour, a thin ring, and the plan's mark inside.
    ctx.globalAlpha = 1; ctx.fillStyle = "rgba(10,11,12,.94)"; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
    ctx.fillStyle = p.color; ctx.globalAlpha = 0.16 * dim; ctx.fill();
    ctx.strokeStyle = p.color; ctx.globalAlpha = 0.6 * dim; ctx.lineWidth = 1.2 * d; ctx.stroke();
    ctx.save(); ctx.translate(x, y); ctx.scale((13 * d) / 16, (13 * d) / 16); ctx.translate(-8, -8);
    ctx.globalAlpha = dim; ctx.strokeStyle = ctx.fillStyle = p.color; ctx.lineWidth = 1.7; ctx.lineCap = ctx.lineJoin = "round";
    for (const [m, path] of GLYPH[k]) m === "f" ? ctx.fill(path) : ctx.stroke(path);
    ctx.restore(); ctx.globalAlpha = 1;
    ctx.textAlign = "left"; ctx.font = `600 ${13 * d}px -apple-system, system-ui, sans-serif`;
    ctx.fillStyle = p.awake ? "rgba(237,238,238,.95)" : "rgba(237,238,238,.5)";
    // Labels sit to the right of the planet, or to the left when that would leave the canvas.
    const sub = p.awake ? "" : "resting until 4:00 pm";
    const wName = ctx.measureText(p.name).width;
    ctx.font = `400 ${11.5 * d}px -apple-system, system-ui, sans-serif`;
    const wide = Math.max(wName, sub ? ctx.measureText(sub).width : 0);
    const left = x + r + 8 * d + wide > W - 4 * d;
    const lx = left ? x - r - 8 * d : x + r + 8 * d;
    ctx.textAlign = left ? "right" : "left";
    ctx.font = `600 ${13 * d}px -apple-system, system-ui, sans-serif`;
    ctx.fillText(p.name, lx, y + 4 * d);
    if (sub) { ctx.font = `400 ${11.5 * d}px -apple-system, system-ui, sans-serif`; ctx.fillStyle = "rgba(240,194,75,.85)"; ctx.fillText(sub, lx, y + 19 * d); }
  }
  function frame(t) {
    const dt = Math.min(64, t - (last || t)); last = t;
    if (!document.hidden && W) step(still() ? 0 : dt);
    requestAnimationFrame(frame);
  }
  function step(dt) {
    clock += dt; cycle += dt; spin += dt * 0.0003;
    turn += dt;
    for (const k in P) { const p = P[k]; p.a = p.base + turn * TURN + Math.sin(turn * 0.00017 * p.sway + p.slot) * SWAY; if (p.pulse > 0) p.pulse = Math.max(0, p.pulse - dt / 700); }
    // Claude rests at the start of every cycle and wakes partway through.
    if (cycle > CYCLE) { cycle = 0; P.claude.awake = false; say("Claude hit its usage limit", "claude", "wait"); }
    if (!P.claude.awake && cycle > WAKE) {
      P.claude.awake = true; say("Claude's limit reset", "claude");
      while (waiting.length) { const w = waiting.shift(); flights.push({ to: "claude", t: 0, job: w.job, from: w }); say(`${w.job[1]} resumes on Claude`, "claude"); }
    }
    if (dt) { nextJob -= dt; if (nextJob <= 0) { launch(JOBS[jobI++ % JOBS.length]); nextJob = 2600; } }

    ctx.clearRect(0, 0, W, H);
    const [cx, cy] = center(), U = unit();
    ctx.lineWidth = d;
    ctx.strokeStyle = "rgba(168,192,216,.2)";
    for (const r of RINGS) { ctx.beginPath(); ctx.ellipse(cx, cy, U * r, U * r * TILT, 0, 0, 7); ctx.stroke(); }
    const order = Object.keys(P).sort((a, b) => pos(P[a])[2] - pos(P[b])[2]);
    for (const k of order) if (pos(P[k])[2] < 0) drawPlanet(k);
    drawSun(cx, cy, Math.min(U * 0.085, U * TILT * 0.22 * 0.62)); // stays inside the innermost orbit
    for (const k of order) if (pos(P[k])[2] >= 0) drawPlanet(k);
    // waiting tasks circle close to the Mac
    waiting.forEach((w, i) => { w.t += dt; const a = w.t / 900 + i * 2; const x = cx + Math.cos(a) * U * 0.14, y = cy + Math.sin(a) * U * 0.14 * TILT; ctx.fillStyle = css("--wait") || "#F0C24B"; ctx.beginPath(); ctx.arc(x, y, 3.2 * d, 0, 7); ctx.fill(); });
    // tasks in flight: an eased arc from the Mac to the planet's current spot, with a fading trail
    for (let i = flights.length - 1; i >= 0; i--) {
      const f = flights[i]; f.t += dt / 1500;
      const [px, py] = pos(P[f.to]);
      for (let k = 6; k >= 0; k--) {
        const tt = Math.max(0, Math.min(1, f.t - k * 0.025)), e = 1 - Math.pow(1 - tt, 3);
        const mx = (cx + px) / 2, my = Math.min(cy, py) - U * 0.12;
        const x = (1 - e) * (1 - e) * cx + 2 * (1 - e) * e * mx + e * e * px, y = (1 - e) * (1 - e) * cy + 2 * (1 - e) * e * my + e * e * py;
        ctx.globalAlpha = k ? 0.5 - k * 0.07 : 1; ctx.fillStyle = P[f.to].color;
        ctx.beginPath(); ctx.arc(x, y, (k ? 2 : 3.4) * d, 0, 7); ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (f.t >= 1.15) { P[f.to].pulse = 1; flights.splice(i, 1); }
    }
  }
  function staticScene() { // reduced motion: one readable moment instead of motion
    flights.length = 0; waiting.length = 0; feed.textContent = "";
    say("Research laptops for school → Gemini", "gemini");
    say("Fix the double jump → ChatGPT (Claude is resting)", "codex");
    say("Cut a Short from yesterday's stream: waits for Claude", null, "wait");
    waiting.push({ job: JOBS[3], t: 0 }); flights.push({ to: "gemini", t: 0.6, job: JOBS[0] });
    feed.querySelectorAll("li").forEach((x) => x.classList.remove("old"));
  }
  let rt = 0;
  addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(size, 120); });
  size();
  say("Claude is resting on a usage limit", "claude", "wait");
  say(`${JOBS[0][1]} → Gemini`, "gemini");
  flights.push({ to: "gemini", t: 0.55, job: JOBS[0] }); // one task is always mid-flight in the first frame
  if (still()) staticScene();
  step(0);
  requestAnimationFrame(frame);
})();

// ---------- the day: the rail fills as you scroll through it ----------
(() => {
  const tl = $("timeline");
  const update = () => {
    const r = tl.getBoundingClientRect(), v = innerHeight * 0.62;
    tl.style.setProperty("--fill", Math.max(0, Math.min(1, (v - r.top) / r.height)).toFixed(3));
  };
  addEventListener("scroll", update, { passive: true }); addEventListener("resize", update); update();
})();

// ---------- terminal and phone: one task typed on the Mac shows up on the phone ----------
(() => {
  const pre = $("termText"), dev = $("devices"), item = $("pItem"), sub = $("pSub"), st = $("pState");
  const CMD = `h do "summarise this week's commits" --in ~/games/skyhop`;
  const setState = (cls, icon, text) => { st.className = "st " + cls; st.innerHTML = `<svg class="i"><use href="#i-${icon}"/></svg>${text}`; };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const line = (html) => { pre.insertAdjacentHTML("beforeend", html); };
  const finished = () => {
    pre.innerHTML = `<span class="pr">~ %</span> ${CMD}\n<span class="mut">queued as #42, sending to</span> <span class="cl">Claude (Sonnet)</span>\n<span class="mut">reading 23 commits…</span>\n<span class="mut">writing the summary to notes/week-49.md</span>\n<span class="ok">✓ done in 1:12</span>`;
    item.classList.remove("live"); setState("ok", "check", "Done"); sub.textContent = "#42, Claude (Sonnet), 1:12";
  };
  finished(); // visible by default; the replay only runs while it is on screen
  let running = false, visible = false;
  async function play() {
    if (running) return; running = true;
    while (visible) {
      if (still()) { finished(); break; }
      await wait(2200);
      if (!visible) break;
      pre.innerHTML = `<span class="prev">${pre.innerHTML}</span>\n<span class="pr">~ %</span> `; item.classList.remove("live"); sub.textContent = "#42, Claude"; setState("", "hour", "Queued");
      await wait(700);
      const typed = document.createElement("span"); pre.append(typed); const caret = document.createElement("span"); caret.className = "caret"; pre.append(caret);
      for (const ch of CMD) { typed.textContent += ch; await wait(28 + Math.random() * 40); if (!visible) break; }
      caret.remove(); await wait(350);
      line(`\n<span class="mut">queued as #42, sending to</span> <span class="cl">Claude (Sonnet)</span>`);
      dev.classList.remove("sending"); void dev.offsetWidth; dev.classList.add("sending");
      await wait(900); item.classList.add("live"); setState("run", "run", "Running");
      await wait(1300); line(`\n<span class="mut">reading 23 commits…</span>`);
      await wait(1800); line(`\n<span class="mut">writing the summary to notes/week-49.md</span>`);
      await wait(1500); line(`\n<span class="ok">✓ done in 1:12</span>`); setState("ok", "check", "Done"); sub.textContent = "#42, Claude (Sonnet), 1:12";
      await wait(4200);
    }
    running = false;
  }
  new IntersectionObserver((es) => { visible = es[0].isIntersecting; if (visible) play(); }, { threshold: 0.35 }).observe(dev);
})();

// ---------- copy the install commands ----------
$("copy").addEventListener("click", async () => {
  const b = $("copy"), label = b.querySelector("span");
  try { await navigator.clipboard.writeText($("cmds").textContent.trim() + "\n"); label.textContent = "Copied"; b.classList.add("done"); }
  catch { label.textContent = "Select and copy"; }
  setTimeout(() => { label.textContent = "Copy"; b.classList.remove("done"); }, 2200);
});
