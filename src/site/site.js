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
  // Each plan's logo, filled, on a 24-unit grid. Simple Icons (CC0); ChatGPT and Grok from
  // Lobe Icons (MIT, github.com/lobehub/lobe-icons), filled even-odd.
  const GLYPH = {
    claude: [["f", "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"]],
    codex: [["e", "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.970-3.473 1.950-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.070 3.473-2.760 4.163zM7.802 12.703l-1.950-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.950-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.230 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.570v-3.330L12 8.658l2.795 1.570v3.330L12 15.128zm1.796 7.230c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.210 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.950 1.118a.432.432 0 01-.476 0zm-.262 3.900c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.710c.286.167.571.167.856 0l5.970-3.448v2.260c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.830a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.840 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.260.095-1.880.310A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.490c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.260-.095 1.880-.309a5.960 5.960 0 004.162 1.713z"]],
    gemini: [["f", "M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.550 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81"]],
    copilot: [["f", "M23.922 16.997C23.061 18.492 18.063 22.02 12 22.02 5.937 22.02.939 18.492.078 16.997A.641.641 0 0 1 0 16.741v-2.869a.883.883 0 0 1 .053-.22c.372-.935 1.347-2.292 2.605-2.656.167-.429.414-1.055.644-1.517a10.098 10.098 0 0 1-.052-1.086c0-1.331.282-2.499 1.132-3.368.397-.406.89-.717 1.474-.952C7.255 2.937 9.248 1.98 11.978 1.98c2.731 0 4.767.957 6.166 2.093.584.235 1.077.546 1.474.952.85.869 1.132 2.037 1.132 3.368 0 .368-.014.733-.052 1.086.23.462.477 1.088.644 1.517 1.258.364 2.233 1.721 2.605 2.656a.841.841 0 0 1 .053.22v2.869a.641.641 0 0 1-.078.256Zm-11.75-5.992h-.344a4.359 4.359 0 0 1-.355.508c-.77.947-1.918 1.492-3.508 1.492-1.725 0-2.989-.359-3.782-1.259a2.137 2.137 0 0 1-.085-.104L4 11.746v6.585c1.435.779 4.514 2.179 8 2.179 3.486 0 6.565-1.4 8-2.179v-6.585l-.098-.104s-.033.045-.085.104c-.793.9-2.057 1.259-3.782 1.259-1.59 0-2.738-.545-3.508-1.492a4.359 4.359 0 0 1-.355-.508Zm2.328 3.25c.549 0 1 .451 1 1v2c0 .549-.451 1-1 1-.549 0-1-.451-1-1v-2c0-.549.451-1 1-1Zm-5 0c.549 0 1 .451 1 1v2c0 .549-.451 1-1 1-.549 0-1-.451-1-1v-2c0-.549.451-1 1-1Zm3.313-6.185c.136 1.057.403 1.913.878 2.497.442.544 1.134.938 2.344.938 1.573 0 2.292-.337 2.657-.751.384-.435.558-1.150.558-2.361 0-1.14-.243-1.847-.705-2.319-.477-.488-1.319-.862-2.824-1.025-1.487-.161-2.192.138-2.533.529-.269.307-.437.808-.438 1.578v.021c0 .265.021.562.063.893Zm-1.626 0c.042-.331.063-.628.063-.894v-.02c-.001-.77-.169-1.271-.438-1.578-.341-.391-1.046-.69-2.533-.529-1.505.163-2.347.537-2.824 1.025-.462.472-.705 1.179-.705 2.319 0 1.211.175 1.926.558 2.361.365.414 1.084.751 2.657.751 1.21 0 1.902-.394 2.344-.938.475-.584.742-1.44.878-2.497Z"]],
    cursor: [["f", "M11.503.131 1.891 5.678a.84.84 0 0 0-.42.726v11.188c0 .3.162.575.42.724l9.609 5.55a1 1 0 0 0 .998 0l9.61-5.55a.84.84 0 0 0 .42-.724V6.404a.84.84 0 0 0-.42-.726L12.497.131a1.01 1.01 0 0 0-.996 0M2.657 6.338h18.55c.263 0 .43.287.297.515L12.23 22.918c-.062.107-.229.064-.229-.06V12.335a.59.59 0 0 0-.295-.51l-9.11-5.257c-.109-.063-.064-.23.061-.23"]],
    grok: [["e", "M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815"]],
    ollama: [["f", "M16.361 10.26a.894.894 0 0 0-.558.47l-.072.148.001.207c0 .193.004.217.059.353.076.193.152.312.291.448.24.238.51.3.872.205a.86.86 0 0 0 .517-.436.752.752 0 0 0 .08-.498c-.064-.453-.33-.782-.724-.897a1.06 1.06 0 0 0-.466 0zm-9.203.005c-.305.096-.533.32-.65.639a1.187 1.187 0 0 0-.06.52c.057.309.31.59.598.667.362.095.632.033.872-.205.14-.136.215-.255.291-.448.055-.136.059-.16.059-.353l.001-.207-.072-.148a.894.894 0 0 0-.565-.472 1.020 1.020 0 0 0-.474.007Zm4.184 2c-.131.071-.223.25-.195.383.031.143.157.288.353.407.105.063.112.072.117.136.004.038-.01.146-.029.243-.02.094-.036.194-.036.222.002.074.07.195.143.253.064.052.076.054.255.059.164.005.198.001.264-.03.169-.082.212-.234.15-.525-.052-.243-.042-.28.087-.355.137-.08.281-.219.324-.314a.365.365 0 0 0-.175-.48.394.394 0 0 0-.181-.033c-.126 0-.207.03-.355.124l-.085.053-.053-.032c-.219-.13-.259-.145-.391-.143a.396.396 0 0 0-.193.032zm.39-2.195c-.373.036-.475.05-.654.086-.291.06-.68.195-.951.328-.94.46-1.589 1.226-1.787 2.114-.04.176-.045.234-.045.53 0 .294.005.357.043.524.264 1.16 1.332 2.017 2.714 2.173.3.033 1.596.033 1.896 0 1.11-.125 2.064-.727 2.493-1.571.114-.226.169-.372.22-.602.039-.167.044-.23.044-.523 0-.297-.005-.355-.045-.531-.288-1.290-1.539-2.304-3.072-2.497a6.873 6.873 0 0 0-.855-.031zm.645.937a3.283 3.283 0 0 1 1.44.514c.223.148.537.458.671.662.166.251.26.508.303.82.02.143.01.251-.043.482-.08.345-.332.705-.672.957a3.115 3.115 0 0 1-.689.348c-.382.122-.632.144-1.525.138-.582-.006-.686-.01-.853-.042-.57-.107-1.022-.334-1.35-.68-.264-.28-.385-.535-.45-.946-.03-.192.025-.509.137-.776.136-.326.488-.73.836-.963.403-.269.934-.46 1.422-.512.187-.02.586-.02.773-.002zm-5.503-11a1.653 1.653 0 0 0-.683.298C5.617.74 5.173 1.666 4.985 2.819c-.07.436-.119 1.04-.119 1.503 0 .544.064 1.24.155 1.721.02.107.031.202.023.208a8.12 8.12 0 0 1-.187.152 5.324 5.324 0 0 0-.949 1.020 5.490 5.490 0 0 0-.94 2.339 6.625 6.625 0 0 0-.023 1.357c.091.78.325 1.438.727 2.04l.13.195-.037.064c-.269.452-.498 1.105-.605 1.732-.084.496-.095.629-.095 1.294 0 .67.009.803.088 1.266.095.555.288 1.143.503 1.534.071.128.243.393.264.407.007.003-.014.067-.046.141a7.405 7.405 0 0 0-.548 1.873c-.062.417-.071.552-.071.991 0 .56.031.832.148 1.279L3.42 24h1.478l-.05-.091c-.297-.552-.325-1.575-.068-2.597.117-.472.25-.819.498-1.296l.148-.29v-.177c0-.165-.003-.184-.057-.293a.915.915 0 0 0-.194-.25 1.740 1.740 0 0 1-.385-.543c-.424-.92-.506-2.286-.208-3.451.124-.486.329-.918.544-1.154a.787.787 0 0 0 .223-.531c0-.195-.07-.355-.224-.522a3.136 3.136 0 0 1-.817-1.729c-.14-.96.114-2.005.69-2.834.563-.814 1.353-1.336 2.237-1.475.199-.033.57-.028.776.01.226.04.367.028.512-.041.179-.085.268-.19.374-.431.093-.215.165-.333.36-.576.234-.29.46-.489.822-.729.413-.27.884-.467 1.352-.561.17-.035.25-.04.569-.04.319 0 .398.005.569.04a4.070 4.070 0 0 1 1.914.997c.117.109.398.457.488.602.034.057.095.177.132.267.105.241.195.346.374.43.14.068.286.082.503.045.343-.058.607-.053.943.016 1.144.23 2.14 1.173 2.581 2.437.385 1.108.276 2.267-.296 3.153-.097.15-.193.27-.333.419-.301.322-.301.722-.001 1.053.493.539.801 1.866.708 3.036-.062.772-.26 1.463-.533 1.854a2.096 2.096 0 0 1-.224.258.916.916 0 0 0-.194.25c-.054.109-.057.128-.057.293v.178l.148.29c.248.476.38.823.498 1.295.253 1.008.231 2.010-.059 2.581a.845.845 0 0 0-.044.098c0 .006.329.009.732.009h.73l.02-.074.036-.134c.019-.076.057-.3.088-.516.029-.217.029-1.016 0-1.258-.11-.875-.295-1.57-.597-2.226-.032-.074-.053-.138-.046-.141.008-.005.057-.074.108-.152.376-.569.607-1.284.724-2.228.031-.26.031-1.378 0-1.628-.083-.645-.182-1.082-.348-1.525a6.083 6.083 0 0 0-.329-.7l-.038-.064.131-.194c.402-.604.636-1.262.727-2.040a6.625 6.625 0 0 0-.024-1.358 5.512 5.512 0 0 0-.939-2.339 5.325 5.325 0 0 0-.95-1.020 8.097 8.097 0 0 1-.186-.152.692.692 0 0 1 .023-.208c.208-1.087.201-2.443-.017-3.503-.19-.924-.535-1.658-.98-2.082-.354-.338-.716-.482-1.15-.455-.996.059-1.8 1.205-2.116 3.010a6.805 6.805 0 0 0-.097.726c0 .036-.007.066-.015.066a.96.96 0 0 1-.149-.078A4.857 4.857 0 0 0 12 3.03c-.832 0-1.687.243-2.456.698a.958.958 0 0 1-.148.078c-.008 0-.015-.03-.015-.066a6.710 6.710 0 0 0-.097-.725C8.997 1.392 8.337.319 7.46.048a2.096 2.096 0 0 0-.585-.041Zm.293 1.402c.248.197.523.759.682 1.388.03.113.06.244.069.292.007.047.026.152.041.233.067.365.098.76.102 1.24l.002.475-.12.175-.118.178h-.278c-.324 0-.646.041-.954.124l-.238.06c-.033.007-.038-.003-.057-.144a8.438 8.438 0 0 1 .016-2.323c.124-.788.413-1.501.696-1.711.067-.05.079-.049.157.013zm9.825-.012c.17.126.358.46.498.888.28.854.36 2.028.212 3.145-.019.14-.024.151-.057.144l-.238-.06a3.693 3.693 0 0 0-.954-.124h-.278l-.119-.178-.119-.175.002-.474c.004-.669.066-1.19.214-1.772.157-.623.434-1.185.68-1.382.078-.062.09-.063.159-.012z"]],
  };
  const LOGO_GRID = { claude: 24, codex: 24, gemini: 24, copilot: 24, cursor: 24, grok: 24, ollama: 24 };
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
    const g = LOGO_GRID[k] || 16, size = (g === 24 ? 15 : 13) * d;
    ctx.save(); ctx.translate(x, y); ctx.scale(size / g, size / g); ctx.translate(-g / 2, -g / 2);
    ctx.globalAlpha = dim; ctx.strokeStyle = ctx.fillStyle = p.color; ctx.lineWidth = 1.7; ctx.lineCap = ctx.lineJoin = "round";
    for (const [m, path] of GLYPH[k]) m === "s" ? ctx.stroke(path) : ctx.fill(path, m === "e" ? "evenodd" : "nonzero");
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
