// PerpSentinel — dashboard data exporter.
//
// Reads the hash-chained decision log (data/decision-log.jsonl) and the
// anchor index (data/anchor-index.jsonl) and emits a single static JSON
// snapshot for the public dashboard (docs/dashboard-data.json). The
// dashboard is fully static: this exporter is run by hand (or by the
// watcher) whenever the log grows, and the JSON is committed alongside
// the page.
//
// Honest labelling: the position data on the dashboard comes from the
// labelled simulation mode (SIMULATED POSITION — Drift devnet
// deployment unavailable, see BUILD-LOG). The memo anchor transactions
// referenced here are real Solana devnet transactions.
//
// Usage: node scripts/export-dashboard.mjs
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { canonicalJson } from "../src/risk/decisionlog.mjs";

const EXPLORER_TX = (sig) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;

// The three live (non-simulated) watcher cycles of 2026-12-02 anchored
// their digests before the anchor index file existed; their anchor
// transactions are recorded in BUILD-LOG.md ("Decision log + memo
// anchoring") and verified on-chain.
const LEGACY_REAL_ANCHORS = {
  "20261202-100157": "Cyj3Q53L6LEsuVeDuyLL6UqDiKHGtAM7Dkn8aoQEHohvia6TGGeNh9asbBHVcVR7cGXwh1ok2fiJxmasfccoM2x",
  "20261202-100207": "21JTS3YKSXEgAkzY3ZqCe2s3vUdqWHrANUJVV3jmFrdgcNHHa3AN2cx74ZVfmuutvUvdL9cTzSQm2qatjtwvDjZt",
  "20261202-100215": "4MoJwtwd3cZmkbsWyUPP9wufXJrXdcwCEneT9gkS9y76gamo1zBXeJgzTnyER4U3f5bLJX6SDPTok27Yi6VieGV4",
};

const readJsonl = (path) =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));

const log = readJsonl("data/decision-log.jsonl");
const anchorIndex = readJsonl("data/anchor-index.jsonl");
const anchors = new Map(anchorIndex.map((a) => [a.cycleId, a.anchorTx]));
for (const [cycleId, sig] of Object.entries(LEGACY_REAL_ANCHORS)) {
  if (!anchors.has(cycleId)) anchors.set(cycleId, sig);
}

// Re-validate the hash chain so the dashboard never publishes a broken
// record as if it were intact.
let prev = "GENESIS";
let chainValid = true;
for (const entry of log) {
  const { digest, prevDigest, ...rest } = entry;
  if (prevDigest !== prev) chainValid = false;
  // Same recipe as src/risk/decisionlog.mjs buildEntry():
  // digest = sha256(prevDigest || canonicalJson(content)).
  const recomputed = createHash("sha256")
    .update(prev)
    .update(canonicalJson(rest))
    .digest("hex");
  if (recomputed !== digest) chainValid = false;
  prev = digest;
}

const round = (n, d = 2) =>
  n === null || n === undefined || Number.isNaN(n) ? null : Number(n.toFixed(d));

function summarize(entry) {
  const ev = entry.evaluation;
  const after = entry.afterEvaluation ?? null;
  const pos = ev.positions?.[0] ?? null;
  const anchorTx = anchors.get(entry.cycleId) ?? entry.anchorTx ?? null;
  return {
    cycleId: entry.cycleId,
    cycleNumber: entry.cycleNumber,
    ts: entry.ts,
    mode: entry.mode ?? "LIVE",
    label: entry.label ?? null,
    priceUsd: entry.priceUsd ?? null,
    band: ev.band,
    bandAfter: after?.band ?? null,
    healthFactor: round(ev.healthFactor),
    healthFactorAfter: after ? round(after.healthFactor) : null,
    distancePct: pos ? round(pos.distanceToLiquidationPct) : null,
    distancePctAfter: after?.positions?.[0]
      ? round(after.positions[0].distanceToLiquidationPct)
      : null,
    equityUsd: round(ev.equityUsd),
    equityUsdAfter: after ? round(after.equityUsd) : null,
    position: pos
      ? {
          side: pos.side,
          baseSol: round(pos.baseSol, 4),
          entryUsd: round(pos.entryUsd),
          markUsd: round(pos.markUsd),
          notionalUsd: round(pos.notionalUsd),
          unrealizedPnlUsd: round(pos.unrealizedPnlUsd),
          liquidationPriceUsd: round(pos.liquidationPriceUsd),
        }
      : null,
    action: entry.action,
    actionReason: entry.actionReason,
    actionComponents: (entry.actionComponents ?? []).map((c) =>
      c.kind === "topup"
        ? { kind: "topup", amountUsd: round(c.amountUsd) }
        : {
            kind: "reduce",
            fractionPct: round(c.fraction * 100),
            closedSol: round(c.closedSol, 4),
            priceUsd: round(c.priceUsd),
            realizedPnlUsd: round(c.realizedPnlUsd),
            remainingBaseSol: round(c.remainingBaseSol, 4),
          }
    ),
    digest: entry.digest,
    anchorTx,
    anchorUrl: anchorTx ? EXPLORER_TX(anchorTx) : null,
  };
}

const timeline = log.map(summarize);
const simEntries = timeline.filter((t) => t.mode === "SIMULATION");
const latest = simEntries[simEntries.length - 1] ?? timeline[timeline.length - 1];
const lastRaw = log[log.length - 1];
const lastPos = lastRaw.evaluation.positions?.[0] ?? null;
const afterEval = lastRaw.afterEvaluation ?? null;
const afterPos = afterEval?.positions?.[0] ?? null;

const snapshot = {
  generatedAt: new Date().toISOString(),
  product: "PerpSentinel",
  network: "Solana devnet",
  venue: "Drift (devnet)",
  positionDataMode: "SIMULATION",
  positionDataLabel:
    "SIMULATED POSITION — Drift devnet deployment unavailable, see BUILD-LOG",
  disclosure:
    "The position shown here is simulated: the Drift devnet program deployment has rejected every market load chain-wide since its 2026-04-22 redeploy, so no real deposit or position can exist on it today. The risk engine, guardian playbook and decision log are the real production code, and every decision digest below is anchored in a real Solana devnet memo transaction — open any anchor link and check.",
  chainValid,
  cycleCount: timeline.length,
  current: {
    cycleId: latest.cycleId,
    ts: latest.ts,
    band: latest.bandAfter ?? latest.band,
    bandBeforeAction: latest.band,
    priceUsd: latest.priceUsd,
    equityUsd: latest.equityUsdAfter ?? latest.equityUsd,
    healthFactor: latest.healthFactorAfter ?? latest.healthFactor,
    account: {
      totalCollateralUsd: round(lastRaw.account.totalCollateralUsd),
      spotUsdcUsd: round(lastRaw.account.spotUsdcUsd),
      reserveUsdcUsd: round(lastRaw.account.reserveUsdcUsd),
      freeCollateralUsd: round(
        (afterEval ?? lastRaw.evaluation).freeCollateralUsd
      ),
      maintenanceReqUsd: round(
        (afterEval ?? lastRaw.evaluation).maintenanceReqUsd
      ),
    },
    position: afterPos
      ? {
          side: afterPos.side,
          baseSol: round(afterPos.baseSol, 4),
          entryUsd: round(afterPos.entryUsd),
          markUsd: round(afterPos.markUsd),
          notionalUsd: round(afterPos.notionalUsd),
          unrealizedPnlUsd: round(afterPos.unrealizedPnlUsd),
          liquidationPriceUsd: round(afterPos.liquidationPriceUsd),
          distancePct: round(afterPos.distanceToLiquidationPct),
        }
      : lastPos
        ? { ...latest.position, distancePct: latest.distancePct }
        : null,
  },
  timeline,
  links: {
    repo: "https://github.com/zynthlabsio/perp-sentinel",
    hackathon:
      "https://hackathons.solana.com/hackathons/perps-and-prediction-markets",
    drift: "https://www.drift.trade",
  },
};

mkdirSync("docs", { recursive: true });
writeFileSync("docs/dashboard-data.json", JSON.stringify(snapshot, null, 2) + "\n");
console.log(
  `docs/dashboard-data.json written: ${timeline.length} cycles, chainValid=${chainValid}, ` +
    `current band ${snapshot.current.band}, equity $${snapshot.current.equityUsd}, ` +
    `position ${snapshot.current.position?.baseSol} SOL @ $${snapshot.current.priceUsd}`
);
