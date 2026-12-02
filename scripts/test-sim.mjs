// Simulation + guardian playbook checks against hand-computed cases.
// SIMULATED POSITION — Drift devnet deployment unavailable, see BUILD-LOG.
// Usage: node scripts/test-sim.mjs
process.env.PERPSENTINEL_GUARDIAN = "1";
const { SIM } = await import("../src/config.mjs");
const { SimulatedDriftAccount } = await import("../src/sim/simulated-account.mjs");
const { evaluateAccount } = await import("../src/risk/engine.mjs");
const { planGuardianAction, projectSnapshot, meetsTarget } = await import(
  "../src/guardian/playbook.mjs"
);

let failures = 0;
function check(name, actual, expected, tol = 0.01) {
  const ok =
    expected === null
      ? actual === null
      : actual !== null && Math.abs(actual - expected) <= tol;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: got ${actual}, want ${expected}`);
  if (!ok) failures++;
}
function checkEq(name, actual, expected) {
  const ok = actual === expected;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: got ${actual}, want ${expected}`);
  if (!ok) failures++;
}

function freshSim(price = 90) {
  const sim = new SimulatedDriftAccount({
    collateralUsd: SIM.collateralUsd,
    reserveUsd: SIM.reserveUsd,
    maintenanceMarginRatio: SIM.maintenanceMarginRatio,
    initialMarginRatio: SIM.initialMarginRatio,
    startPriceUsd: price,
  });
  sim.openPosition({ baseSol: SIM.openBaseSol, entryUsd: price });
  return sim;
}

// Scenario account at open: long 150 SOL @ 90, collateral 5,000, mmr 5%.
// equity 5,000; req 150*90*0.05 = 675; HF 7.407;
// liq = (150*90 - 5,000) / (150*0.95) = 8,500/142.5 = 59.649; dist 33.72%.
{
  const sim = freshSim();
  const snap = sim.snapshot();
  const ev = evaluateAccount(snap.account, snap.positions);
  check("open equity", snap.account.equityUsd, 5000);
  check("open maintenance req", snap.account.maintenanceReqUsd, 675);
  check("open health factor", ev.healthFactor, 7.407, 0.001);
  check("open liquidation price", ev.positions[0].liquidationPriceUsd, 59.649, 0.001);
  check("open distance pct", ev.positions[0].distanceToLiquidationPct, 33.72, 0.01);
  checkEq("open band", ev.band, "SAFE");
  checkEq("snapshot labelled", snap.mode, "SIMULATION");
}

// Engine/sim consistency: at the engine's liquidation price, HF is 1.
{
  const sim = freshSim();
  const snap = sim.snapshot();
  const ev = evaluateAccount(snap.account, snap.positions);
  sim.setPrice(ev.positions[0].liquidationPriceUsd);
  const snap2 = sim.snapshot();
  const ev2 = evaluateAccount(snap2.account, snap2.positions);
  check("HF at liquidation price", ev2.healthFactor, 1, 0.002);
}

// Price 67: equity 1,550; dist (67-59.649)/67 = 10.97% -> DANGER.
{
  const sim = freshSim();
  sim.setPrice(67);
  const snap = sim.snapshot();
  const ev = evaluateAccount(snap.account, snap.positions);
  check("price-67 equity", snap.account.equityUsd, 1550);
  checkEq("price-67 band", ev.band, "DANGER");
}

// Reduce-only close preserves equity and settles PnL into collateral.
{
  const sim = freshSim();
  sim.setPrice(67);
  const before = sim.snapshot().account.equityUsd;
  const res = sim.reducePosition(0.5);
  check("reduce realized pnl", res.realizedPnlUsd, -1725); // 75 * (67-90)
  check("equity preserved by reduce", sim.snapshot().account.equityUsd, before);
  check("collateral after reduce", sim.collateralUsd, 3275); // 5,000 - 1,725
  check("base after reduce", sim.snapshot().positions[0].baseSol, 75);
}

// Top-up moves reserve -> collateral and lifts equity 1:1.
{
  const sim = freshSim();
  sim.setPrice(67);
  const res = sim.topUpMargin(400);
  check("topup amount", res.amountUsd, 400);
  check("reserve after topup", sim.reserveUsd, 4600);
  check("equity after topup", sim.snapshot().account.equityUsd, 1950);
}

// Projection must not mutate the snapshot it reads.
{
  const sim = freshSim();
  sim.setPrice(67);
  const snap = sim.snapshot();
  projectSnapshot(snap, { topUpUsd: 400, reduceFraction: 0.5 });
  check("projection leaves equity alone", snap.account.equityUsd, 1550);
  check("projection leaves base alone", snap.positions[0].baseSol, 150);
}

// Playbook at DANGER: plan reaches the restore target within the caps.
{
  const sim = freshSim();
  sim.setPrice(67);
  const snap = sim.snapshot();
  const ev = evaluateAccount(snap.account, snap.positions);
  const plan = planGuardianAction({ snapshot: snap, evaluation: ev, reserveUsd: sim.reserveUsd });
  checkEq("plan exists at DANGER", plan !== null, true);
  checkEq("plan reaches target", plan.reachesTarget, true);
  checkEq("projected meets target", meetsTarget(plan.projected), true);
  check("topup within cap", plan.topUpUsd <= 400 ? 1 : 0, 1, 0);
  check("reduce within cap", plan.reduceFraction <= 0.5 ? 1 : 0, 1, 0);
}

// Playbook at SAFE: no plan (nothing to do).
{
  const sim = freshSim();
  const snap = sim.snapshot();
  const ev = evaluateAccount(snap.account, snap.positions);
  const plan = planGuardianAction({ snapshot: snap, evaluation: ev, reserveUsd: sim.reserveUsd });
  checkEq("no plan at SAFE", plan, null);
}

console.log(failures ? `\n${failures} FAILURES` : "\nALL CHECKS PASSED");
process.exitCode = failures ? 1 : 0;
