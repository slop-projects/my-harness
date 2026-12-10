// Copies the dashboard page into public/, moving its inline CSS and JS into files so the
// Content-Security-Policy can forbid all inline script. Run by `h remote deploy` and by Vercel.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..", "src", "dashboard.html");
const out = join(here, "public");
if (!existsSync(src)) {
  if (existsSync(join(out, "app", "index.html"))) { console.log("build: using the existing public/ (no ../src here)"); process.exit(0); }
  throw new Error("build: can't find ../src/dashboard.html");
}
let html = readFileSync(src, "utf8");
const css = /<style>([\s\S]*?)<\/style>/.exec(html);
const js = /<script>([\s\S]*?)<\/script>/.exec(html);
if (!css || !js) throw new Error("build: expected one <style> and one <script> in dashboard.html");
mkdirSync(join(out, "app"), { recursive: true });
writeFileSync(join(out, "app.css"), css[1].trim() + "\n");
writeFileSync(join(out, "app.js"), js[1].trim() + "\n");
html = html.replace(css[0], '<link rel="stylesheet" href="/app.css">').replace(js[0], '<script src="/app.js"></script>');
// The dashboard lives at /app/; the home page (src/site) takes /.
writeFileSync(join(out, "app", "index.html"), html);

const site = join(here, "..", "src", "site"), icons = join(here, "..", "brand", "icons");
cpSync(join(site, "index.html"), join(out, "index.html"));
for (const f of ["site.css", "site.js"]) cpSync(join(site, f), join(out, f));
cpSync(join(site, "fonts"), join(out, "fonts"), { recursive: true });
cpSync(join(icons, "logo.svg"), join(out, "favicon.svg"));
for (const f of ["favicon-32.png", "apple-touch-icon.png", "logo-192.png", "logo-512.png"]) cpSync(join(icons, f), join(out, f));
if (existsSync(join(here, "..", "brand", "banner.png"))) cpSync(join(here, "..", "brand", "banner.png"), join(out, "banner.png"));
console.log("build: wrote public/ (home page at /, dashboard at /app/)");
