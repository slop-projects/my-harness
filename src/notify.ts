// macOS notification. Text goes in as arguments, never into the script, so task text can't inject AppleScript.
import { spawn } from "node:child_process";
import { NOTIFY } from "./config.ts";

export function notify(title: string, message: string) {
  if (!NOTIFY || process.platform !== "darwin") return;
  const p = spawn("osascript", [
    "-e", "on run argv",
    "-e", "display notification (item 2 of argv) with title (item 1 of argv)",
    "-e", "end run",
    title.slice(0, 80), message.replace(/\s+/g, " ").slice(0, 200),
  ], { stdio: "ignore", detached: true });
  p.on("error", () => {});
  p.unref();
}
