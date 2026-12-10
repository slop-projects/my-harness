// Keep the daemon running in the background: starts at login, restarts if it crashes (macOS launchd).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DATA_DIR, HOME } from "./config.ts";

const LABEL = "com.personal.harness";
const PLIST = join(homedir(), "Library/LaunchAgents", `${LABEL}.plist`);
const LOG = join(DATA_DIR, "daemon.log");
const uid = () => spawnSync("id", ["-u"], { encoding: "utf8" }).stdout.trim();
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Homebrew's versionless node link (Cellar/<version>/ paths vanish on every upgrade); else whatever is running now. */
function stableNode() {
  const real = (p: string) => { try { return realpathSync(p); } catch { return ""; } };
  for (const p of ["/usr/local/opt/node/bin/node", "/opt/homebrew/opt/node/bin/node", "/usr/local/bin/node", "/opt/homebrew/bin/node"])
    if (real(p) && real(p) === real(process.execPath)) return p;
  return process.execPath;
}

export function install() {
  // launchd starts with a bare PATH; give it the places claude, gemini and node live.
  const path = [join(homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>
    <string>${xml(stableNode())}</string><string>--no-warnings</string>
    <string>${xml(join(HOME, "src/cli.ts"))}</string><string>daemon</string>
  </array>
  <key>WorkingDirectory</key><string>${xml(HOME)}</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>${xml(path)}</string>
    <key>HOME</key><string>${xml(homedir())}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>${xml(LOG)}</string>
  <key>StandardErrorPath</key><string>${xml(LOG)}</string>
</dict></plist>
`;
  mkdirSync(join(homedir(), "Library/LaunchAgents"), { recursive: true });
  mkdirSync(DATA_DIR, { recursive: true });
  if (existsSync(PLIST)) spawnSync("launchctl", ["bootout", `gui/${uid()}`, PLIST]);
  writeFileSync(PLIST, plist);
  const r = spawnSync("launchctl", ["bootstrap", `gui/${uid()}`, PLIST], { encoding: "utf8" });
  if (r.status !== 0) { console.error(`launchctl failed: ${r.stderr || r.stdout}`); process.exit(1); }
  console.log(`Installed. The harness daemon now runs in the background and starts when you log in.
  runs from: ${HOME}
  log:       ${LOG}   (h logs)
  remove:    h uninstall
If you move this folder, run h install again from the new place.`);
}

export function uninstall() {
  if (!existsSync(PLIST)) { console.log("Not installed."); return; }
  spawnSync("launchctl", ["bootout", `gui/${uid()}`, PLIST]);
  unlinkSync(PLIST);
  console.log("Removed. The background daemon is stopped and won't start at login.");
}

export function logs() {
  if (!existsSync(LOG)) { console.log("No log yet (the daemon hasn't run in the background)."); return; }
  spawnSync("tail", ["-n", "40", "-f", LOG], { stdio: "inherit" });
}
