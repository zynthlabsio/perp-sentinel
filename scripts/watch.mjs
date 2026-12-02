// PerpSentinel watcher: the guardian loop.
//
// Each cycle: read the Drift devnet account through the monitor,
// evaluate every open position with the risk engine, append a
// hash-chained entry to the decision log, and anchor the cycle digest
// in a Solana devnet memo transaction. In guardian mode (milestone:
// protective playbook) DANGER+ bands will trigger actions; today the
// loop observes, classifies and records — and says so in the log.
//
// Usage:
//   node scripts/watch.mjs              # loop every WATCH_INTERVAL_MS
//   node scripts/watch.mjs --once       # a single cycle
//   node scripts/watch.mjs --cycles 3   # N cycles then exit
//   node scripts/watch.mjs --no-anchor  # skip memo anchoring
import { GUARDIAN, WATCH_INTERVAL_MS, assertDevnet } from "../src/config.mjs";
import { loadWorkKeypair } from "../src/monitor/wallet.mjs";
import {
  createConnection,
  createDriftClient,
  subscribeWithUser,
  readAccountSnapshot,
  sleep,
} from "../src/monitor/drift.mjs";
import { evaluateAccount } from "../src/risk/engine.mjs";
import { cycleIdNow, logCycle } from "../src/risk/decisionlog.mjs";
import { anchorDigest } from "../src/chain/anchor.mjs";

const args = process.argv.slice(2);
const once = args.includes("--once");
const noAnchor = args.includes("--no-anchor");
const maxCycles = once
  ? 1
  : args.includes("--cycles")
    ? Number(args[args.indexOf("--cycles") + 1])
    : Infinity;

assertDevnet();
const keypair = loadWorkKeypair();
const connection = createConnection();
const driftClient = createDriftClient(connection, keypair);

async function runCycle(cycleNumber) {
  const cycleId = cycleIdNow();
  const snapshot = await readAccountSnapshot(driftClient);
  const evaluation = evaluateAccount(snapshot.account, snapshot.positions);

  let action = "none";
  let actionReason = "observe-only: guardian playbook not armed in this build";
  if (GUARDIAN.killSwitch) {
    actionReason = "kill switch engaged";
  } else if (evaluation.positions.length === 0) {
    actionReason = "no open positions to guard";
  } else if (evaluation.band === "SAFE" || evaluation.band === "WATCH") {
    actionReason = `band ${evaluation.band}: no protective action required`;
  }

  const entry = logCycle({
    cycleId,
    cycleNumber,
    ts: new Date().toISOString(),
    kind: "watch",
    account: snapshot.account,
    evaluation,
    action,
    actionReason,
    guardian: { enabled: GUARDIAN.enabled, killSwitch: GUARDIAN.killSwitch },
  });

  let anchor = null;
  if (!noAnchor) {
    anchor = await anchorDigest({ cycleId, sha256: entry.digest });
    entry.anchorTx = anchor.signature;
  }
  console.log(
    JSON.stringify(
      {
        cycleId,
        band: evaluation.band,
        healthFactor: evaluation.healthFactor,
        positions: evaluation.positions.length,
        digest: entry.digest,
        anchorTx: anchor?.signature || null,
      },
      null,
      2
    )
  );
  return entry;
}

try {
  const exists = await subscribeWithUser(driftClient);
  if (!exists) throw new Error("Drift user account missing — run fund-devnet.mjs first.");
  let n = 0;
  while (n < maxCycles) {
    n++;
    await runCycle(n);
    if (n < maxCycles) await sleep(WATCH_INTERVAL_MS);
  }
} finally {
  await driftClient.unsubscribe();
}
