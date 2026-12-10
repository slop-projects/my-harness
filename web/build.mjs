// Copies the dashboard page into public/, moving its inline CSS and JS into files so the
// Content-Security-Policy can forbid all inline script. Run by `h remote deploy` and by Vercel.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..", "src", "dashboard.html");
const out = join(here, "public");
if (!existsSync(src)) {
  if (existsSync(join(out, "index.html"))) { console.log("build: using the existing public/ (no ../src here)"); process.exit(0); }
  throw new Error("build: can't find ../src/dashboard.html");
}
let html = readFileSync(src, "utf8");
const css = /<style>([\s\S]*?)<\/style>/.exec(html);
const js = /<script>([\s\S]*?)<\/script>/.exec(html);
if (!css || !js) throw new Error("build: expected one <style> and one <script> in dashboard.html");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "app.css"), css[1].trim() + "\n");
writeFileSync(join(out, "app.js"), js[1].trim() + "\n");
html = html.replace(css[0], '<link rel="stylesheet" href="/app.css">').replace(js[0], '<script src="/app.js"></script>');
writeFileSync(join(out, "index.html"), html);
console.log("build: wrote public/index.html, app.css, app.js");
