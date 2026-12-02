// Verify the PerpSentinel decision log end to end:
//   1. Recompute the hash chain over data/decision-log.jsonl — every
//      entry's digest must equal sha256(prevDigest || canonical(rest)).
//   2. For every cycle in data/anchor-index.jsonl, fetch the anchor
//      transaction from Solana devnet and check its memo text is
//      exactly `perpsentinel:<cycleId>:<digest>`.
// Usage: node scripts/verify-log.mjs [--offline]   (offline: chain only)
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { canonicalJson } from "../src/risk/decisionlog.mjs";
import { DECISION_LOG_PATH, RPC_URL } from "../src/config.mjs";

const offline = process.argv.includes("--offline");
const lines = readFileSync(DECISION_LOG_PATH, "utf8").trim().split("\n").filter(Boolean);
const entries = lines.map((l) => JSON.parse(l));

let prev = "GENESIS";
let failures = 0;
for (const entry of entries) {
  const { digest, prevDigest, ...content } = entry;
  const recomputed = createHash("sha256")
    .update(prevDigest)
    .update(canonicalJson(content))
    .digest("hex");
  const ok = prevDigest === prev && recomputed === digest;
  if (!ok) failures++;
  console.log(
    `${ok ? "PASS" : "FAIL"} chain ${entry.cycleId} (${entry.mode || "REAL"}) digest ${digest.slice(0, 12)}…`
  );
  prev = digest;
}
console.log(`chain: ${entries.length} entries, ${failures} failures`);

let anchorChecked = 0;
if (!offline && existsSync("data/anchor-index.jsonl")) {
  const index = readFileSync("data/anchor-index.jsonl", "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  // Raw JSON-RPC: this web3.js version's jsonParsed struct rejects the
  // public devnet RPC's accountKeys shape, so parse the response here.
  async function fetchMemoText(signature) {
    const res = await fetch(RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getTransaction",
        params: [
          signature,
          { encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 0 },
        ],
      }),
    });
    const j = await res.json();
    for (const ix of j.result?.transaction.message.instructions ?? []) {
      if (ix.program === "spl-memo" && typeof ix.parsed === "string") return ix.parsed;
      if (ix.programId === "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr" && ix.data)
        return Buffer.from(ix.data, "base64").toString("utf8");
    }
    return null;
  }
  for (const rec of index) {
    const memo = await fetchMemoText(rec.anchorTx);
    const expected = `perpsentinel:${rec.cycleId}:${rec.digest}`;
    const ok = memo === expected;
    if (!ok) failures++;
    anchorChecked++;
    console.log(`${ok ? "PASS" : "FAIL"} anchor ${rec.cycleId} tx ${rec.anchorTx.slice(0, 12)}…`);
  }
}
console.log(
  `anchors checked: ${anchorChecked}; total failures: ${failures}`
);
process.exitCode = failures ? 1 : 0;
