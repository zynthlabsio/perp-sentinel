// Risk-engine unit checks against hand-computed cases.
// Usage: node scripts/test-risk.mjs
import {
  liquidationPriceUsd,
  distanceToLiquidationPct,
  healthFactor,
  classifyBand,
} from "../src/risk/engine.mjs";

let failures = 0;
function check(name, actual, expected, tol = 0.01) {
  const ok =
    expected === null
      ? actual === null
      : actual !== null && Math.abs(actual - expected) <= tol;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: got ${actual}, want ${expected}`);
  if (!ok) failures++;
}
function checkBand(name, actual, expected) {
  const ok = actual === expected;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: got ${actual}, want ${expected}`);
  if (!ok) failures++;
}

// Long 1 SOL @ 100, collateral 50, mmr 5%, mark 100.
// equity=50, req=5, otherReq=0 -> liq = (0-50+100)/(1-0.05) = 52.6316
check(
  "long liq price",
  liquidationPriceUsd({ baseSol: 1, markUsd: 100, equityUsd: 50, maintenanceReqUsd: 5, maintenanceMarginRatio: 0.05 }),
  52.6316,
  0.001
);
// Short 1 SOL @ 100, collateral 50, mmr 5%, mark 100.
// liq = (0-50-100)/(-1-0.05) = 142.857
check(
  "short liq price",
  liquidationPriceUsd({ baseSol: -1, markUsd: 100, equityUsd: 50, maintenanceReqUsd: 5, maintenanceMarginRatio: 0.05 }),
  142.857,
  0.001
);
// Fully backed long: collateral 200 on 1 SOL @ 100 -> liq clamps to 0.
check(
  "overcollateralized long liq",
  liquidationPriceUsd({ baseSol: 1, markUsd: 100, equityUsd: 200, maintenanceReqUsd: 5, maintenanceMarginRatio: 0.05 }),
  0
);
// Flat -> no liquidation price.
check(
  "flat liq",
  liquidationPriceUsd({ baseSol: 0, markUsd: 100, equityUsd: 50, maintenanceReqUsd: 0, maintenanceMarginRatio: 0.05 }),
  null
);
check("distance long", distanceToLiquidationPct({ baseSol: 1, markUsd: 100, liquidationPriceUsd: 75 }), 25);
check("distance short", distanceToLiquidationPct({ baseSol: -1, markUsd: 100, liquidationPriceUsd: 125 }), 25);
check("health", healthFactor(50, 5), 10);
check("health no req", healthFactor(50, 0), null);
checkBand("band safe", classifyBand({ healthFactor: 3, distancePct: 40 }), "SAFE");
checkBand("band watch by distance", classifyBand({ healthFactor: 3, distancePct: 15 }), "WATCH");
checkBand("band danger by health", classifyBand({ healthFactor: 1.3, distancePct: 40 }), "DANGER");
checkBand("band critical", classifyBand({ healthFactor: 1.1, distancePct: 40 }), "CRITICAL");
checkBand("band unbounded", classifyBand({ healthFactor: null, distancePct: null }), "SAFE");

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("All risk-engine checks passed.");
