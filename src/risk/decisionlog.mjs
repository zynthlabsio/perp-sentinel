// Decision log: an append-only JSONL record of every watcher cycle —
// what the agent saw, how it classified the risk, and what it did (or
// deliberately did not do). Entries form a hash chain: each entry's
// digest covers the previous entry's digest plus its own canonical
// content, and each cycle's digest is anchored in a Solana devnet memo
// transaction (see src/chain/anchor.mjs). History cannot be quietly
// rewritten: any edit breaks the chain and the on-chain anchor.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { DECISION_LOG_PATH, DATA_DIR } from "../config.mjs";

// Canonical JSON: stable key order at every depth, so a digest means the
// same thing no matter who recomputes it.
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
    .join(",")}}`;
}

export function cycleIdNow(date = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return (
    `${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}` +
    `-${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}`
  );
}

export function lastEntry() {
  if (!existsSync(DECISION_LOG_PATH)) return null;
  const lines = readFileSync(DECISION_LOG_PATH, "utf8").trim().split("\n");
  if (!lines.length || !lines[lines.length - 1]) return null;
  return JSON.parse(lines[lines.length - 1]);
}

// Build a chained entry: digest = sha256(prevDigest || canonical(content)).
export function buildEntry(content) {
  const prev = lastEntry();
  const prevDigest = prev?.digest || "GENESIS";
  const digest = createHash("sha256")
    .update(prevDigest)
    .update(canonicalJson(content))
    .digest("hex");
  return { ...content, prevDigest, digest };
}

export function appendEntry(entry) {
  mkdirSync(DATA_DIR, { recursive: true });
  appendFileSync(DECISION_LOG_PATH, JSON.stringify(entry) + "\n");
  return entry;
}

export function logCycle(content) {
  return appendEntry(buildEntry(content));
}
