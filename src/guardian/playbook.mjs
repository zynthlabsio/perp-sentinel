// PerpSentinel guardian playbook — the protective-action brain.
//
// Given a monitor-shaped snapshot (real Drift or the simulated account
// in src/sim/) plus its risk-engine evaluation, decide whether a
// protective action is required and, if so, size and execute it through
// an executor. The playbook can only ever REDUCE risk:
//   - topUpMargin(amountUsd): move reserve USDC into collateral
//     (reinforce), capped per action and by the reserve balance;
//   - reducePosition(fraction): reduce-only partial close at the mark
//     (de-risk), capped per action by config.
// It can never open or increase a position. Sizing is done by projecting
// candidate actions through the real risk engine (evaluateAccount) and
// picking the smallest action that restores the target thresholds —
// solidly inside the target band, not on its edge. If the per-action
// caps cannot reach the target, the capped action is still taken
// (partial progress); the next watcher cycle re-triggers and acts again.
//
// Executor interface (implemented for the sim in watch-sim.mjs; a Drift
// executor can be dropped in unchanged once the devnet deployment is
// repaired):
//   snapshot()          -> monitor-shaped snapshot
//   reserveUsd()        -> USDC available for top-ups
//   topUpMargin(usd)    -> action result record
//   reducePosition(f)   -> action result record
import { GUARDIAN, BAND_ORDER } from "../config.mjs";
import { evaluateAccount } from "../risk/engine.mjs";

const bandIndex = (band) => BAND_ORDER.indexOf(band);

// Does this evaluation clear the guardian's restore target on both
// dimensions (account health + worst position distance)?
export function meetsTarget(evaluation) {
  if (evaluation.healthFactor != null && evaluation.healthFactor < GUARDIAN.targetHealthFactor)
    return false;
  for (const p of evaluation.positions) {
    if (p.distanceToLiquidationPct != null && p.distanceToLiquidationPct < GUARDIAN.targetDistancePct)
      return false;
  }
  return true;
}

// Project a snapshot through a hypothetical action, without mutating
// anything. Single-market scope: margin requirements scale linearly
// with the remaining position size at a fixed mark.
export function projectSnapshot(snapshot, { topUpUsd = 0, reduceFraction = 0 } = {}) {
  const account = { ...snapshot.account };
  delete account.freeCollateralUsd; // evaluateAccount derives it
  if (topUpUsd) {
    account.equityUsd += topUpUsd;
    account.totalCollateralUsd += topUpUsd;
    account.spotUsdcUsd += topUpUsd;
    if (account.reserveUsdcUsd != null) account.reserveUsdcUsd -= topUpUsd;
  }
  const positions = snapshot.positions.map((p) => ({ ...p }));
  if (reduceFraction && positions.length) {
    const keep = 1 - reduceFraction;
    for (const p of positions) {
      p.baseSol *= keep;
      p.unrealizedPnlUsd *= keep;
    }
    account.maintenanceReqUsd *= keep;
    account.initialReqUsd *= keep;
  }
  return { account, positions };
}

function projectedEvaluation(snapshot, action) {
  const { account, positions } = projectSnapshot(snapshot, action);
  return evaluateAccount(account, positions);
}

// Smallest value in (0, cap] whose projection meets the target, by
// binary search over the real engine; null when even the cap fails.
function searchMin(snapshot, cap, meets, vary) {
  if (cap <= 0) return null;
  if (!meets(projectedEvaluation(snapshot, vary(cap)))) return null;
  let lo = 0;
  let hi = cap;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (meets(projectedEvaluation(snapshot, vary(mid)))) hi = mid;
    else lo = mid;
  }
  return hi;
}

// Plan the smallest sufficient protective action. Returns
// { topUpUsd, reduceFraction, reachesTarget, projected } or null when
// no action can help (e.g. nothing to guard).
export function planGuardianAction({ snapshot, evaluation, reserveUsd }) {
  if (!snapshot.positions.length) return null;
  if (meetsTarget(evaluation)) return null;

  const topUpCap = Math.max(0, Math.min(GUARDIAN.maxTopUpUsdPerAction, reserveUsd));
  // 1) Reinforce first: a top-up keeps the position intact.
  const topUpOnly = searchMin(snapshot, topUpCap, (ev) => meetsTarget(ev), (x) => ({ topUpUsd: x }));
  if (topUpOnly != null) {
    const topUpUsd = Math.ceil(topUpOnly * 100) / 100;
    return {
      topUpUsd,
      reduceFraction: 0,
      reachesTarget: true,
      projected: projectedEvaluation(snapshot, { topUpUsd }),
    };
  }
  // 2) Top-up at cap, then de-risk: smallest reduce fraction on top.
  const reduceNeeded = searchMin(
    snapshot,
    GUARDIAN.maxReduceFractionPerAction,
    (ev) => meetsTarget(ev),
    (f) => ({ topUpUsd: topUpCap, reduceFraction: f })
  );
  if (reduceNeeded != null) {
    return {
      topUpUsd: topUpCap,
      reduceFraction: Math.ceil(reduceNeeded * 10_000) / 10_000,
      reachesTarget: true,
      projected: projectedEvaluation(snapshot, {
        topUpUsd: topUpCap,
        reduceFraction: Math.ceil(reduceNeeded * 10_000) / 10_000,
      }),
    };
  }
  // 3) Caps cannot reach the target: take the capped action anyway.
  return {
    topUpUsd: topUpCap,
    reduceFraction: GUARDIAN.maxReduceFractionPerAction,
    reachesTarget: false,
    projected: projectedEvaluation(snapshot, {
      topUpUsd: topUpCap,
      reduceFraction: GUARDIAN.maxReduceFractionPerAction,
    }),
  };
}

// Decide + execute one guardian step against an executor. Returns the
// action record the watcher writes into the decision log.
export function executeGuardian({ executor, snapshot, evaluation }) {
  const base = { band: evaluation.band, healthFactor: evaluation.healthFactor };
  if (!GUARDIAN.enabled) return { ...base, action: "none", actionReason: "guardian not enabled" };
  if (GUARDIAN.killSwitch) return { ...base, action: "none", actionReason: "kill switch engaged" };
  if (!snapshot.positions.length)
    return { ...base, action: "none", actionReason: "no open positions to guard" };
  if (bandIndex(evaluation.band) < bandIndex(GUARDIAN.triggerBand))
    return {
      ...base,
      action: "none",
      actionReason: `band ${evaluation.band}: no protective action required`,
    };

  const plan = planGuardianAction({
    snapshot,
    evaluation,
    reserveUsd: executor.reserveUsd(),
  });
  if (!plan) return { ...base, action: "none", actionReason: "no protective action available" };

  const components = [];
  if (plan.topUpUsd > 0) components.push(executor.topUpMargin(plan.topUpUsd));
  if (plan.reduceFraction > 0) components.push(executor.reducePosition(plan.reduceFraction));

  const afterSnapshot = executor.snapshot();
  const afterEvaluation = evaluateAccount(afterSnapshot.account, afterSnapshot.positions);
  return {
    ...base,
    action: "guardian",
    actionReason:
      `band ${evaluation.band} at/beyond trigger ${GUARDIAN.triggerBand}: ` +
      `protective playbook executed (${components.map((c) => c.kind).join(" + ")})`,
    components,
    plan: {
      topUpUsd: plan.topUpUsd,
      reduceFraction: plan.reduceFraction,
      reachesTarget: plan.reachesTarget,
      targetHealthFactor: GUARDIAN.targetHealthFactor,
      targetDistancePct: GUARDIAN.targetDistancePct,
    },
    afterEvaluation,
  };
}
