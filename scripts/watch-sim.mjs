// PerpSentinel watcher — SIMULATION mode.
//
// SIMULATED POSITION — Drift devnet deployment unavailable, see BUILD-LOG.
//
// The Drift devnet program deployment is broken chain-wide (deposits
// and orders fail for every user since the 2026-04-22 redeploy), so the
// guardian danger scenario runs against a local simulated Drift-like
// account (src/sim/simulated-account.mjs) that feeds the SAME risk
// engine, guardian playbook, hash-chained decision log and Solana
// devnet memo anchoring as the real watcher (scripts/watch.mjs). Only
// the account feed is simulated; every digest anchor below is a real
// devnet transaction. The real watcher takes over unchanged the moment
// the Drift deployment accepts a deposit again.
//
// Usage:
//   node scripts/watch-sim.mjs                # scripted scenario, guardian on
//   node scripts/watch-sim.mjs --no-guardian  # observe only
//   node scripts/watch-sim.mjs --no-anchor    # skip memo anchoring
//   node scripts/watch-sim.mjs --prices 90,80,70   # custom price path
import { appendFileSync, mkdirSync } from "node:fs";

const args = process.argv.slice(2);
const noAnchor = args.includes("--no-anchor");
const guardianOff = args.includes("--no-guardian");
if (!guardianOff) process.env.PERPSENTINEL_GUARDIAN = "1";

// Config reads env at module load, so everything config-dependent is
// imported dynamically after the env above is set.
const { SIM, SIM_LABEL, GUARDIAN, PERP_MARKET_INDEX } = await import("../src/config.mjs");
const { SimulatedDriftAccount } = await import("../src/sim/simulated-account.mjs");
const { evaluateAccount } = await import("../src/risk/engine.mjs");
const { executeGuardian } = await import("../src/guardian/playbook.mjs");
const { cycleIdNow, logCycle } = await import("../src/risk/decisionlog.mjs");
const { anchorDigest } = await import("../src/chain/anchor.mjs");

const prices = args.includes("--prices")
  ? args[args.indexOf("--prices") + 1].split(",").map(Number)
  : SIM.pricePathUsd;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log(`# ${SIM_LABEL}`);
console.log(
  `# PerpSentinel SIMULATION scenario: ${SIM.collateralUsd} USDC collateral, ` +
    `${SIM.reserveUsd} USDC reserve, long ${SIM.openBaseSol} SOL-PERP, ` +
    `guardian ${guardianOff ? "OFF" : "ON"}, anchoring ${noAnchor ? "OFF" : "ON"}`
);

const sim = new SimulatedDriftAccount({
  collateralUsd: SIM.collateralUsd,
  reserveUsd: SIM.reserveUsd,
  maintenanceMarginRatio: SIM.maintenanceMarginRatio,
  initialMarginRatio: SIM.initialMarginRatio,
  startPriceUsd: prices[0],
});
sim.openPosition({ baseSol: SIM.openBaseSol, entryUsd: prices[0] });

const executor = {
  snapshot: () => sim.snapshot(),
  reserveUsd: () => sim.reserveUsd,
  topUpMargin: (usd) => sim.topUpMargin(usd),
  reducePosition: (f) => sim.reducePosition(f),
};

mkdirSync("data", { recursive: true });
const summary = [];
let cycleNumber = 0;
for (const price of prices) {
  cycleNumber++;
  sim.setPrice(price);
  const snapshot = sim.snapshot();
  const evaluation = evaluateAccount(snapshot.account, snapshot.positions);
  const result = executeGuardian({ executor, snapshot, evaluation });

  const entry = logCycle({
    cycleId: cycleIdNow(),
    cycleNumber,
    ts: new Date().toISOString(),
    kind: "watch",
    mode: "SIMULATION",
    label: SIM_LABEL,
    source: "simulated-account",
    marketIndex: PERP_MARKET_INDEX,
    priceUsd: price,
    account: snapshot.account,
    evaluation,
    action: result.action,
    actionReason: result.actionReason,
    ...(result.components ? { actionComponents: result.components } : {}),
    ...(result.plan ? { actionPlan: result.plan } : {}),
    ...(result.afterEvaluation ? { afterEvaluation: result.afterEvaluation } : {}),
    guardian: { enabled: GUARDIAN.enabled, killSwitch: GUARDIAN.killSwitch },
  });

  let anchorTx = null;
  if (!noAnchor) {
    const anchor = await anchorDigest({ cycleId: entry.cycleId, sha256: entry.digest });
    anchorTx = anchor.signature;
    appendFileSync(
      "data/anchor-index.jsonl",
      JSON.stringify({ cycleId: entry.cycleId, digest: entry.digest, anchorTx, mode: "SIMULATION" }) + "\n"
    );
  }

  const row = {
    cycle: cycleNumber,
    cycleId: entry.cycleId,
    priceUsd: price,
    band: evaluation.band,
    healthFactor: evaluation.healthFactor,
    distancePct: evaluation.positions[0]?.distanceToLiquidationPct ?? null,
    action: result.action,
    components: result.components?.map((c) => c.kind) ?? [],
    bandAfter: result.afterEvaluation?.band ?? evaluation.band,
    digest: entry.digest,
    anchorTx,
  };
  summary.push(row);
  console.log(JSON.stringify(row));
  if (cycleNumber < prices.length) await sleep(1200);
}

console.log("# scenario complete");
console.log(JSON.stringify({ label: SIM_LABEL, cycles: summary }, null, 2));
