import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** Where the harness keeps its database. Override with HARNESS_HOME. */
export const HOME = resolve(process.env.HARNESS_HOME ?? join(here, ".."));
export const DATA_DIR = join(HOME, "data");
export const DB_PATH = join(DATA_DIR, "harness.db");

/** Optional settings in harness.config.json next to package.json. */
type FileConfig = {
  vault?: string;
  inboxDefaultFolder?: string;
  /** Resume Claude Code / Codex sessions that stopped on a usage limit, once the limit resets. */
  autoResume?: { enabled?: boolean; withinHours?: number; exclude?: string[] };
  /** macOS notifications when background tasks finish. */
  notify?: boolean;
};
const CONFIG_PATH = join(HOME, "harness.config.json");
const fileConfig: FileConfig = existsSync(CONFIG_PATH) ? JSON.parse(readFileSync(CONFIG_PATH, "utf8")) : {};

/** Obsidian vault root (HARNESS_VAULT overrides the config file). Undefined = no vault. */
export const VAULT: string | undefined = process.env.HARNESS_VAULT ?? fileConfig.vault;
if (VAULT && !existsSync(VAULT)) console.error(`warning: vault not found at "${VAULT}" — using local memory/`);
export const VAULT_ON = !!VAULT && existsSync(VAULT);

/** The only folder in the vault the harness and its agents may write to. */
export const VAULT_HARNESS = VAULT_ON ? join(VAULT!, "Harness") : undefined;
/** Memory lives in the vault when one is set, so it syncs to your phone. */
export const MEMORY_DIR = VAULT_HARNESS ?? join(HOME, "memory");
/** Where Inbox tasks run when the line doesn't name a folder with @path. */
export const INBOX_WORKDIR = resolve(fileConfig.inboxDefaultFolder ?? join(DATA_DIR, "inbox-work"));

export const AUTO_RESUME = {
  enabled: fileConfig.autoResume?.enabled ?? true,
  /** Only sessions that hit the limit this recently; older ones you've probably moved on from. */
  withinHours: fileConfig.autoResume?.withinHours ?? 24,
  /** Folder substrings to never auto-resume, e.g. ["OpenBot"]. */
  exclude: fileConfig.autoResume?.exclude ?? [],
};
export const NOTIFY = fileConfig.notify ?? true;
export const CONFIG_FILE = CONFIG_PATH;

/** How long a provider is benched after a usage-limit hit when it doesn't say when it resets. */
export const DEFAULT_COOLDOWN_MIN = 60;
/** Give up on a task after this many attempts. */
export const MAX_ATTEMPTS = 6;
/** Kill a single provider run after this long. */
export const RUN_TIMEOUT_MIN = Number(process.env.HARNESS_RUN_TIMEOUT_MIN ?? 30);
/** Daemon poll interval. */
export const POLL_SECONDS = 20;
/** How often the daemon rescans sessions, refreshes vault notes and reads the Inbox. */
export const VAULT_SYNC_SECONDS = 120;
