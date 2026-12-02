// SIMULATED POSITION — Drift devnet deployment unavailable, see BUILD-LOG.
//
// A local, deterministic simulation of a Drift-like account: spot USDC
// collateral, a wallet reserve, and one SOL-PERP position, marked to a
// controllable price. It exists because the Drift devnet program
// deployment is broken chain-wide (BUILD-LOG, 2026-12-02): deposits and
// orders fail for every user, so the guardian scenario cannot run
// against the real venue today.
//
// The simulation is deliberately shaped exactly like the real monitor:
// snapshot() returns the same object shape as
// src/monitor/drift.mjs readAccountSnapshot(), so the risk engine
// (src/risk/engine.mjs), the decision log and the memo anchoring consume
// it unchanged. Margin math is the standard linear model the risk
// engine's liquidation-price solve assumes:
//   equity          = collateral + base * (mark - entry)
//   maintenance req = |base| * mark * maintenanceMarginRatio
//   initial req     = |base| * mark * initialMarginRatio
// Guardian actions map 1:1 onto the real playbook's verbs:
//   topUpMargin(amount)  — move USDC from the wallet reserve into
//                          collateral (Drift: deposit from wallet).
//   reducePosition(frac) — reduce-only partial close at the current
//                          mark; realized PnL settles into collateral
//                          (Drift: placeAndTake reduce-only order).
import { PERP_MARKET_INDEX, SIM_LABEL } from "../config.mjs";

const round2 = (n) => Math.round(n * 100) / 100;

export class SimulatedDriftAccount {
  constructor({
    collateralUsd,
    reserveUsd,
    maintenanceMarginRatio,
    initialMarginRatio,
    startPriceUsd,
  }) {
    this.mode = "SIMULATION";
    this.label = SIM_LABEL;
    this.collateralUsd = collateralUsd; // deposited spot USDC
    this.reserveUsd = reserveUsd; // wallet USDC held back for top-ups
    this.maintenanceMarginRatio = maintenanceMarginRatio;
    this.initialMarginRatio = initialMarginRatio;
    this.priceUsd = startPriceUsd;
    this.position = null; // { baseSol, entryUsd }
    this.settledPnlUsd = 0;
    this.liquidated = false;
  }

  setPrice(usd) {
    if (!(usd > 0)) throw new Error(`sim price must be positive, got ${usd}`);
    this.priceUsd = usd;
    return this.priceUsd;
  }

  openPosition({ baseSol, entryUsd }) {
    if (this.position) throw new Error("sim account already has a position");
    if (!baseSol) throw new Error("sim position size must be non-zero");
    this.position = { baseSol, entryUsd: entryUsd ?? this.priceUsd };
    return this.position;
  }

  unrealizedPnlUsd() {
    if (!this.position) return 0;
    return this.position.baseSol * (this.priceUsd - this.position.entryUsd);
  }

  equityUsd() {
    return this.collateralUsd + this.unrealizedPnlUsd();
  }

  maintenanceReqUsd() {
    if (!this.position) return 0;
    return Math.abs(this.position.baseSol) * this.priceUsd * this.maintenanceMarginRatio;
  }

  initialReqUsd() {
    if (!this.position) return 0;
    return Math.abs(this.position.baseSol) * this.priceUsd * this.initialMarginRatio;
  }

  // Guardian verb: top up margin from the wallet reserve.
  topUpMargin(amountUsd) {
    const amount = Math.min(Math.max(0, amountUsd), this.reserveUsd);
    this.reserveUsd -= amount;
    this.collateralUsd += amount;
    return {
      kind: "topup",
      amountUsd: round2(amount),
      reserveAfterUsd: round2(this.reserveUsd),
      collateralAfterUsd: round2(this.collateralUsd),
    };
  }

  // Guardian verb: reduce-only partial close at the current mark.
  reducePosition(fraction) {
    if (!this.position) throw new Error("no sim position to reduce");
    const f = Math.min(Math.max(0, fraction), 1);
    const closedSol = this.position.baseSol * f;
    const realizedPnlUsd = closedSol * (this.priceUsd - this.position.entryUsd);
    this.collateralUsd += realizedPnlUsd;
    this.settledPnlUsd += realizedPnlUsd;
    const remaining = this.position.baseSol - closedSol;
    const result = {
      kind: "reduce",
      fraction: f,
      closedSol: round2(closedSol),
      priceUsd: this.priceUsd,
      realizedPnlUsd: round2(realizedPnlUsd),
      remainingBaseSol: round2(remaining),
    };
    this.position =
      Math.abs(remaining) < 1e-9
        ? null
        : { baseSol: remaining, entryUsd: this.position.entryUsd };
    return result;
  }

  // Same shape as the real monitor's readAccountSnapshot() return value,
  // plus explicit simulation labelling on every snapshot.
  snapshot() {
    const equity = this.equityUsd();
    const maintenanceReq = this.maintenanceReqUsd();
    const initialReq = this.initialReqUsd();
    if (this.position && equity < maintenanceReq) this.liquidated = true;
    const positions = [];
    if (this.position) {
      positions.push({
        marketIndex: PERP_MARKET_INDEX,
        baseSol: this.position.baseSol,
        entryUsd: this.position.entryUsd,
        markUsd: this.priceUsd,
        oracleUsd: this.priceUsd,
        markTwapUsd: this.priceUsd,
        unrealizedPnlUsd: round2(this.unrealizedPnlUsd()),
        maintenanceMarginRatio: this.maintenanceMarginRatio,
        settledPnlUsd: round2(this.settledPnlUsd),
      });
    }
    return {
      authority: "SIMULATED",
      subAccountId: 0,
      mode: "SIMULATION",
      label: SIM_LABEL,
      account: {
        equityUsd: round2(equity),
        totalCollateralUsd: round2(equity),
        maintenanceReqUsd: round2(maintenanceReq),
        initialReqUsd: round2(initialReq),
        freeCollateralUsd: round2(equity - initialReq),
        spotUsdcUsd: round2(this.collateralUsd),
        reserveUsdcUsd: round2(this.reserveUsd),
      },
      positions,
    };
  }
}
