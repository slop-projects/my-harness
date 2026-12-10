// Bank import for the Money ledger. Two ways in, both optional, both read-only:
//  1. SimpleFIN Bridge (beta-bridge.simplefin.org): you link your banks there yourself, then paste the one-time
//     setup token into the dashboard. Orrery swaps it for an access URL, keeps that in data/bank.json (readable
//     only by you), and fetches new transactions a few times a day. It never sees a bank password.
//  2. Statements: drop CSV, OFX or QFX exports into data/statements/ (or upload one in the dashboard).
// Imported entries carry `source` and an `ext` key so the same transaction is never added twice.
// Manual entries are untouched; "Manual only" mode stops both automatic paths.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DATA_DIR } from "./config.ts";

export const MONEY_FILE = join(DATA_DIR, "money.json");
export const BANK_FILE = join(DATA_DIR, "bank.json");
export const STATEMENTS_DIR = join(DATA_DIR, "statements");
const IMPORTED_DIR = join(STATEMENTS_DIR, "imported");

export type Entry = {
  id: string; at: number; business: string; kind: "income" | "spend"; amount: number; note: string;
  source?: "manual" | "bank" | "statement"; ext?: string; account?: string;
};
type Account = { name: string; org: string; business: string; include: boolean };
type Bank = { auto: boolean; access?: string; lastSync?: number; lastTry?: number; lastError?: string; accounts: Record<string, Account> };

export const readMoney = (): Entry[] => { try { const d = JSON.parse(readFileSync(MONEY_FILE, "utf8")); return Array.isArray(d?.entries) ? d.entries : []; } catch { return []; } };
export const writeMoney = (entries: Entry[]) => writeFileSync(MONEY_FILE, JSON.stringify({ entries }, null, 2));

const readBank = (): Bank => { try { const b = JSON.parse(readFileSync(BANK_FILE, "utf8")); return { auto: !!b.auto, access: b.access, lastSync: b.lastSync, lastTry: b.lastTry, lastError: b.lastError, accounts: b.accounts ?? {} }; } catch { return { auto: false, accounts: {} }; } };
function writeBank(b: Bank) {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(BANK_FILE, JSON.stringify(b, null, 2), { mode: 0o600 });
  chmodSync(BANK_FILE, 0o600); // the access URL works like a read-only password for your transactions
}

const MAX_ENTRIES = 5000;
const clean = (t: unknown, n: number) => (typeof t === "string" ? t : String(t ?? "")).replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

type Txn = { ext: string; at: number; amount: number; note: string; account: string };

/** Add transactions that aren't in the ledger yet. Returns how many were new. */
function addTxns(txns: Txn[], source: "bank" | "statement", businessFor: (account: string) => string): number {
  const entries = readMoney(), seen = new Set(entries.map((e) => e.ext).filter(Boolean));
  let added = 0;
  for (const t of txns) {
    if (!t.ext || seen.has(t.ext) || !Number.isFinite(t.amount) || t.amount === 0 || !Number.isFinite(t.at)) continue;
    if (entries.length >= MAX_ENTRIES) break;
    seen.add(t.ext);
    entries.push({ id: randomBytes(6).toString("hex"), at: t.at, business: businessFor(t.account), kind: t.amount < 0 ? "spend" : "income",
      amount: Math.round(Math.abs(t.amount) * 100) / 100, note: clean(t.note, 200) || "Bank transaction", source, ext: t.ext, account: t.account });
    added++;
  }
  if (added) writeMoney(entries);
  return added;
}

// ---------- SimpleFIN ----------

/** Turn an access URL (https://user:pass@host/path) into a fetch URL plus Basic auth, since fetch refuses credentials in URLs. */
function split(access: string) {
  const u = new URL(access);
  const auth = "Basic " + Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString("base64");
  u.username = ""; u.password = "";
  return { base: u.toString().replace(/\/$/, ""), auth };
}

/** Swap the one-time setup token for an access URL and save it. */
export async function connectBank(token: string, fetcher: typeof fetch = fetch): Promise<{ ok?: boolean; error?: string }> {
  let claim: URL;
  try { claim = new URL(Buffer.from(token.trim(), "base64").toString("utf8").trim()); } catch { return { error: "that doesn't look like a SimpleFIN setup token" }; }
  if (claim.protocol !== "https:") return { error: "the setup token must point to an https address" };
  const r = await fetcher(claim, { method: "POST", headers: { "content-length": "0" }, signal: AbortSignal.timeout(20_000) }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }) as const);
  if (!r.ok) return { error: r.status === 403 ? "that setup token was already used or has expired; make a new one in SimpleFIN" : `SimpleFIN didn't accept the token (${r.status || "no answer"})` };
  const access = (await r.text()).trim();
  try { const u = new URL(access); if (u.protocol !== "https:" || !u.username) throw 0; } catch { return { error: "SimpleFIN sent back something unexpected" }; }
  const b = readBank();
  writeBank({ ...b, access, auto: true, lastError: undefined });
  return { ok: true };
}

export function disconnectBank() { const b = readBank(); delete b.access; b.lastSync = undefined; b.lastError = undefined; writeBank(b); }

/** Fetch transactions since the last sync (with a week of overlap, deduped) and add new ones. */
export async function syncBank(fetcher: typeof fetch = fetch): Promise<{ added?: number; error?: string }> {
  const b = readBank();
  if (!b.access) return { error: "no bank connected" };
  const { base, auth } = split(b.access);
  writeBank({ ...b, lastTry: Date.now() });
  const since = Math.floor(((b.lastSync ?? Date.now() - 90 * 86400e3) - 7 * 86400e3) / 1000);
  let data: any;
  try {
    const r = await fetcher(`${base}/accounts?start-date=${since}`, { headers: { authorization: auth }, signal: AbortSignal.timeout(60_000) });
    if (r.status === 403) throw new Error("SimpleFIN refused the saved access; connect your bank again");
    if (!r.ok) throw new Error(`SimpleFIN answered ${r.status}`);
    data = await r.json();
  } catch (e) {
    writeBank({ ...readBank(), lastError: (e as Error).message });
    return { error: (e as Error).message };
  }
  const accounts = { ...b.accounts }, txns: Txn[] = [];
  for (const a of Array.isArray(data?.accounts) ? data.accounts : []) {
    const id = clean(a?.id, 120);
    if (!id) continue;
    accounts[id] ??= { name: clean(a.name, 80) || "Account", org: clean(a.org?.name ?? a.org?.domain, 80), business: "Personal", include: true };
    if (!accounts[id].include) continue;
    for (const t of Array.isArray(a.transactions) ? a.transactions : []) {
      if (t?.pending) continue;
      const posted = Number(t.posted) || Number(t.transacted_at);
      txns.push({ ext: `sfin:${id}:${clean(t.id, 120)}`, at: posted * 1000, amount: Number(t.amount), note: t.payee || t.description || t.memo, account: id });
    }
  }
  const warn = Array.isArray(data?.errors) && data.errors.length ? clean(data.errors.join("; "), 300) : undefined;
  writeBank({ ...readBank(), accounts, lastSync: Date.now(), lastError: warn });
  const added = addTxns(txns, "bank", (acct) => accounts[acct]?.business || "Personal");
  return { added };
}

// ---------- statements ----------

/** Split one CSV line, honouring quotes. */
function csvRow(line: string): string[] {
  const out: string[] = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}
const money = (s: string) => { if (!s) return NaN; const neg = /^\(.*\)$/.test(s) || /^-/.test(s.replace(/[$\s]/g, "")); const n = Number(s.replace(/[^0-9.]/g, "")); return neg ? -n : n; };
function date(s: string): number {
  s = s.trim();
  let m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})/); // 2026-12-01 or 20261201 (OFX)
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], 12).getTime();
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/); // 12/01/2026 (US order)
  if (m) return new Date(+m[3] < 100 ? 2000 + +m[3] : +m[3], +m[1] - 1, +m[2], 12).getTime();
  return Date.parse(s);
}

/** Read a bank statement export. Knows common CSV layouts (one amount column, or debit and credit columns) and OFX/QFX. */
export function parseStatement(name: string, text: string): Txn[] {
  const account = `file:${clean(basename(name).replace(/\.(csv|ofx|qfx)$/i, ""), 60)}`;
  const key = (...p: unknown[]) => createHash("sha256").update(p.join("|")).digest("hex").slice(0, 24);
  if (/<OFX>|OFXHEADER/i.test(text)) {
    const acct = (text.match(/<ACCTID>([^<\r\n]+)/i)?.[1] ?? "").trim();
    return [...text.matchAll(/<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>)|(?=<\/BANKTRANLIST>))/gi)].map(([, b]) => {
      const f = (t: string) => (b.match(new RegExp(`<${t}>([^<\\r\\n]*)`, "i"))?.[1] ?? "").trim();
      const fit = f("FITID"), at = date(f("DTPOSTED")), amount = Number(f("TRNAMT"));
      return { ext: `ofx:${acct || account}:${fit || key(at, amount, f("NAME"))}`, at, amount, note: [f("NAME"), f("MEMO")].filter(Boolean).join(" · "), account: acct ? `ofx:${acct}` : account };
    });
  }
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  const hi = lines.findIndex((l) => /date/i.test(l) && /(amount|debit|credit|withdrawal|deposit)/i.test(l));
  if (hi < 0) return [];
  const head = csvRow(lines[hi]).map((h) => h.toLowerCase());
  const col = (...re: RegExp[]) => { for (const r of re) { const i = head.findIndex((h) => r.test(h)); if (i >= 0) return i; } return -1; };
  // Cash App's export ("cash_app_report.csv"): its own ids, net of fees, and failed or pending payments left out.
  if (head.includes("transaction id") && head.includes("net amount")) {
    const cId = col(/^transaction id$/), cDate = col(/^date$/), cNet = col(/^net amount$/), cStatus = col(/^status$/);
    const cWho = col(/name of sender/, /receiver/), cNotes = col(/^notes$/), cType = col(/^transaction type$/);
    return lines.slice(hi + 1).map(csvRow).filter((r) => cStatus < 0 || /^(complete|completed|paid)$/i.test(r[cStatus] ?? "complete"))
      .map((r) => ({ ext: `cashapp:${r[cId]}`, at: date(r[cDate] ?? ""), amount: money(r[cNet] ?? ""), note: [r[cWho], r[cNotes] || r[cType]].filter(Boolean).join(" · "), account: "file:Cash App" }))
      .filter((t) => t.ext !== "cashapp:" && Number.isFinite(t.at) && t.amount);
  }
  const cDate = col(/^(posted|posting|transaction)?\s*date/, /date/), cAmt = col(/^amount/, /^net amount/, /amount/);
  const cDebit = col(/debit|withdrawal|money out|paid out/), cCredit = col(/credit|deposit|money in|paid in/);
  const cDesc = col(/description/, /payee|merchant/, /name|details/, /memo|notes/);
  const out: Txn[] = [], counts = new Map<string, number>();
  for (const l of lines.slice(hi + 1)) {
    const r = csvRow(l);
    const at = date(r[cDate] ?? "");
    const amount = cAmt >= 0 && r[cAmt] ? money(r[cAmt]) : (money(r[cCredit] ?? "") || 0) - Math.abs(money(r[cDebit] ?? "") || 0);
    const note = r[cDesc] ?? "";
    if (!Number.isFinite(at) || !Number.isFinite(amount) || !amount) continue;
    const base = key(account, at, amount, note), n = (counts.get(base) ?? 0) + 1; // two identical coffees on one day are two entries
    counts.set(base, n);
    out.push({ ext: `csv:${base}:${n}`, at, amount, note, account });
  }
  return out;
}

/** Import one statement's text. Statements always go to the business picked for that file, Personal by default. */
export function importStatement(name: string, text: string): { added?: number; found?: number; error?: string } {
  if (!/\.(csv|ofx|qfx)$/i.test(name)) return { error: "use a CSV, OFX or QFX file from your bank" };
  const txns = parseStatement(name, text);
  if (!txns.length) return { error: "couldn't find any transactions in that file" };
  const b = readBank();
  for (const t of txns) b.accounts[t.account] ??= { name: t.account === "file:Cash App" ? "Cash App" : basename(name), org: "Statement", business: "Personal", include: true };
  writeBank(b);
  const keep = txns.filter((t) => b.accounts[t.account]?.include !== false);
  return { added: addTxns(keep, "statement", (acct) => b.accounts[acct]?.business || "Personal"), found: txns.length };
}

/** Import anything new in data/statements/, then move it to data/statements/imported/. */
export function importFolder(say: (m: string) => void = () => {}) {
  mkdirSync(IMPORTED_DIR, { recursive: true });
  for (const f of readdirSync(STATEMENTS_DIR)) {
    const p = join(STATEMENTS_DIR, f);
    if (!/\.(csv|ofx|qfx)$/i.test(f) || !statSync(p).isFile() || statSync(p).size > 5e6) continue;
    const r = importStatement(f, readFileSync(p, "utf8"));
    say(r.error ? `money: ${f}: ${r.error}` : `money: imported ${r.added} new of ${r.found} from ${f}`);
    if (!r.error) renameSync(p, join(IMPORTED_DIR, `${Date.now()}-${f}`));
  }
}

// ---------- settings, status, daemon ----------

export function setAuto(auto: boolean) { writeBank({ ...readBank(), auto }); }

export function setAccount(id: string, business: string | undefined, include: boolean | undefined): { ok?: boolean; error?: string } {
  const b = readBank(), a = b.accounts[id];
  if (!a) return { error: "no such account" };
  if (business !== undefined) {
    a.business = clean(business, 60) || "Personal";
    // Re-file what this account already brought in, so the totals follow the change.
    const entries = readMoney();
    let n = 0;
    for (const e of entries) if (e.account === id && e.source !== "manual") { e.business = a.business; n++; }
    if (n) writeMoney(entries);
  }
  if (include !== undefined) a.include = include;
  writeBank(b);
  return { ok: true };
}

/** What the page shows. Never includes the access URL. */
export function bankStatus() {
  const b = readBank();
  return {
    auto: b.auto, connected: !!b.access, lastSync: b.lastSync ?? null, lastError: b.lastError ?? "",
    folder: STATEMENTS_DIR.replace(process.env.HOME ?? "\0", "~"),
    accounts: Object.entries(b.accounts).map(([id, a]) => ({ id, ...a })),
  };
}

const SYNC_EVERY = 6 * 3600e3; // 4 a day, well inside SimpleFIN's 24-a-day limit
let lastFolder = 0;
/** Called from the daemon loop. Does nothing in Manual only mode. */
export async function bankTick(say: (m: string) => void) {
  const b = readBank();
  if (!b.auto) return;
  if (Date.now() - lastFolder > 60_000) { lastFolder = Date.now(); try { importFolder(say); } catch (e) { say(`money: statements folder: ${e}`); } }
  const failedLast = !!b.lastTry && (b.lastSync ?? 0) < b.lastTry;
  if (b.access && Date.now() - (failedLast ? b.lastTry! : b.lastSync ?? 0) > (failedLast ? 3600e3 : SYNC_EVERY)) {
    const r = await syncBank();
    say(r.error ? `money: bank sync failed (${r.error})` : `money: bank sync added ${r.added} new`);
  }
}

if (!existsSync(STATEMENTS_DIR)) mkdirSync(STATEMENTS_DIR, { recursive: true });
