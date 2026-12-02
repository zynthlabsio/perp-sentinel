// PerpSentinel risk engine — pure, deterministic, unit-tested.
//
// Inputs are plain numbers (USD / SOL units, already converted from chain
// precision by the monitor). Outputs per position and for the account:
//   - healthFactor: equity / maintenance margin requirement
//     (Infinity when nothing is owed; serialized as null)
//   - liquidationPriceUsd: the mark price at which equity exactly equals
//     the maintenance margin requirement, solving the linear equation
//       equity(p) = equity + base * (p - mark)
//       req(p)    = otherReq + |base| * maintenanceMarginRatio * p
//     i.e. the price at which this market's move alone liquidates the
//     account, holding every other market and the spot collateral fixed.
//     This is the standard single-market liquidation-price approximation;
//     the account-level health factor above remains the ground truth the
//     bands also consume.
//   - distanceToLiquidationPct: how far mark can move against the
//     position, in percent, before that price is reached.
//   - band: SAFE / WATCH / DANGER / CRITICAL — the worse of the health
//     and distance dimensions (thresholds in config.mjs).
import { RISK_BANDS, BAND_ORDER } from "../config.mjs";

export function liquidationPriceUsd({
  baseSol,
  markUsd,
  equityUsd,
  maintenanceReqUsd,
  maintenanceMarginRatio,
}) {
  if (!baseSol) return null;
  const absBase = Math.abs(baseSol);
  const thisReq = absBase * markUsd * maintenanceMarginRatio;
  const otherReq = Math.max(0, maintenanceReqUsd - thisReq);
  const numerator = otherReq - equityUsd + baseSol * markUsd;
  const denominator = baseSol - absBase * maintenanceMarginRatio;
  if (denominator === 0) return null;
  const price = numerator / denominator;
  // A long liquidates on the way down, a short on the way up. A computed
  // price on the wrong side of zero means price alone cannot liquidate.
  if (baseSol > 0) return Math.max(0, price);
  return price;
}

export function distanceToLiquidationPct({ baseSol, markUsd, liquidationPriceUsd: liq }) {
  if (!baseSol || liq == null || !markUsd) return null;
  if (baseSol > 0) return ((markUsd - liq) / markUsd) * 100;
  return ((liq - markUsd) / markUsd) * 100;
}

export function healthFactor(equityUsd, maintenanceReqUsd) {
  if (!maintenanceReqUsd) return null; // nothing owed => unbounded health
  return equityUsd / maintenanceReqUsd;
}

export function classifyBand({ healthFactor: hf, distancePct }) {
  const dimBand = (value, key) => {
    if (value == null) return "SAFE"; // unbounded dimension
    if (value >= RISK_BANDS.SAFE[key]) return "SAFE";
    if (value >= RISK_BANDS.WATCH[key]) return "WATCH";
    if (value >= RISK_BANDS.DANGER[key]) return "DANGER";
    return "CRITICAL";
  };
  const byHealth = dimBand(hf, "minHealthFactor");
  const byDistance = dimBand(distancePct, "minDistancePct");
  return BAND_ORDER[Math.max(BAND_ORDER.indexOf(byHealth), BAND_ORDER.indexOf(byDistance))];
}

// Evaluate one position snapshot (numbers in USD/SOL) plus the account
// context it lives in. Returns the full risk record used by the watcher,
// the dashboard and the decision log.
export function evaluatePosition(position, account) {
  const liq = liquidationPriceUsd({
    baseSol: position.baseSol,
    markUsd: position.markUsd,
    equityUsd: account.equityUsd,
    maintenanceReqUsd: account.maintenanceReqUsd,
    maintenanceMarginRatio: position.maintenanceMarginRatio,
  });
  const distancePct = distanceToLiquidationPct({
    baseSol: position.baseSol,
    markUsd: position.markUsd,
    liquidationPriceUsd: liq,
  });
  const hf = healthFactor(account.equityUsd, account.maintenanceReqUsd);
  return {
    marketIndex: position.marketIndex,
    side: position.baseSol > 0 ? "long" : position.baseSol < 0 ? "short" : "flat",
    baseSol: position.baseSol,
    entryUsd: position.entryUsd,
    markUsd: position.markUsd,
    oracleUsd: position.oracleUsd,
    unrealizedPnlUsd: position.unrealizedPnlUsd,
    notionalUsd: Math.abs(position.baseSol) * position.markUsd,
    liquidationPriceUsd: liq,
    distanceToLiquidationPct: distancePct,
    healthFactor: hf,
    band: classifyBand({ healthFactor: hf, distancePct }),
  };
}

export function evaluateAccount(account, positions) {
  const hf = healthFactor(account.equityUsd, account.maintenanceReqUsd);
  const evaluated = positions.map((p) => evaluatePosition(p, account));
  // Account band: worst position band, also bounded by raw health.
  let band = classifyBand({ healthFactor: hf, distancePct: null });
  for (const p of evaluated) {
    if (BAND_ORDER.indexOf(p.band) > BAND_ORDER.indexOf(band)) band = p.band;
  }
  return {
    equityUsd: account.equityUsd,
    totalCollateralUsd: account.totalCollateralUsd,
    maintenanceReqUsd: account.maintenanceReqUsd,
    initialReqUsd: account.initialReqUsd,
    freeCollateralUsd:
      account.freeCollateralUsd ?? account.equityUsd - account.initialReqUsd,
    healthFactor: hf,
    band,
    positions: evaluated,
  };
}
