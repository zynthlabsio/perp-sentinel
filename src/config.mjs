// PerpSentinel — central configuration.
//
// Everything the guardian does is bounded by this file: devnet only, one
// market, capped sizes, explicit risk-band thresholds. Guardian actions
// (milestone: protective playbook) may only ever reduce risk.

export const CLUSTER = "devnet";
export const RPC_URL =
  process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";

// Work-account keypair (local file only; never printed, logged or sent).
// Default is the shared Zynth Labs devnet work wallet.
export const KEYPAIR_PATH =
  process.env.PERPSENTINEL_KEYPAIR_PATH ||
  `${process.env.HOME}/workspace/makefun/makefun-keypair.json`;

// Markets in scope for the guardian.
export const PERP_MARKET_INDEX = 0; // SOL-PERP
export const QUOTE_SPOT_MARKET_INDEX = 0; // USDC

// Drift devnet mock-USDC faucet (program verified on-chain: its
// mint_authority PDA owns the Drift devnet USDC mint below).
export const DEVNET_USDC_MINT = "8zGuJQqwhZafTah7Uc7Z4tXRnguqkn5KLFAP8oV6PHe2";
export const TOKEN_FAUCET_PROGRAM_ID =
  "V4v1mQiAdLz4qwckEb45WqHYceYizoib39cDBHSWfaB";

// Funding targets (devnet play money).
export const FAUCET_MINT_USDC = 10_000; // minted to the wallet
export const DRIFT_DEPOSIT_USDC = 5_000; // deposited as collateral; the
// remainder stays in the wallet as the guardian's top-up reserve.

// First test position.
export const TEST_POSITION = { side: "long", baseSol: 0.5 };

// Risk bands. A position/account is classified by the WORSE of its two
// dimensions: health factor (equity / maintenance margin requirement) and
// distance-to-liquidation in percent of mark price.
//   SAFE     — comfortably collateralized
//   WATCH    — trend matters; check in more often
//   DANGER   — guardian playbook arms (protective action threshold)
//   CRITICAL — liquidation is close; act immediately
export const RISK_BANDS = {
  SAFE: { minHealthFactor: 2.0, minDistancePct: 25 },
  WATCH: { minHealthFactor: 1.5, minDistancePct: 12 },
  DANGER: { minHealthFactor: 1.2, minDistancePct: 6 },
  // below DANGER on either dimension => CRITICAL
};
export const BAND_ORDER = ["SAFE", "WATCH", "DANGER", "CRITICAL"];

// Watcher loop.
export const WATCH_INTERVAL_MS = Number(
  process.env.PERPSENTINEL_WATCH_INTERVAL_MS || 30_000
);

// Guardian hard caps (used by the protective playbook milestone; the agent
// can only reduce risk — never open or increase a position).
export const GUARDIAN = {
  enabled: process.env.PERPSENTINEL_GUARDIAN === "1",
  triggerBand: "DANGER",
  targetBand: "WATCH",
  // "Restored" means solidly inside the target band, not on its edge:
  // the playbook sizes actions until both dimensions clear these.
  targetHealthFactor: 1.8,
  targetDistancePct: 16,
  maxReduceFractionPerAction: 0.5,
  maxTopUpUsdPerAction: 400,
  killSwitch: process.env.PERPSENTINEL_KILL_SWITCH === "1",
};

// Simulation mode (added 2026-12-02, parent decision — see BUILD-LOG).
// The Drift devnet program deployment is broken chain-wide (deposits and
// orders fail with SpotMarketNotFound / PerpMarketNotFound for every
// user since the 2026-04-22 redeploy), so the guardian danger scenario
// runs against a local simulated Drift-like account that feeds the SAME
// risk engine, decision log and memo anchoring as the real monitor.
// Every sim artifact — code, log entries, dashboard text — carries the
// label below. The moment the real deployment accepts a deposit, the
// real path (scripts/fund-devnet.mjs + open-position.mjs + watch.mjs)
// takes over unchanged.
export const SIM_LABEL =
  "SIMULATED POSITION — Drift devnet deployment unavailable, see BUILD-LOG";
export const SIM = {
  label: SIM_LABEL,
  // Mirrors the intended real funding split: 5,000 USDC collateral
  // deposited, 5,000 USDC held back as the guardian's top-up reserve.
  collateralUsd: 5_000,
  reserveUsd: 5_000,
  // SOL-PERP margin ratios (Drift-style): maintenance is half of initial.
  maintenanceMarginRatio: 0.05,
  initialMarginRatio: 0.1,
  // Scenario: a 150 SOL long opened at $90 (≈2.7x) rides a scripted
  // price path down through WATCH and DANGER, gaps to CRITICAL, the
  // guardian acts at each trigger, and the price recovers.
  openBaseSol: 150,
  pricePathUsd: [90, 86, 81, 76, 71, 67, 57, 62, 68, 74],
};

// Runtime data (gitignored).
export const DATA_DIR = "data";
export const DECISION_LOG_PATH = "data/decision-log.jsonl";

export function assertDevnet() {
  if (CLUSTER !== "devnet" || RPC_URL.includes("mainnet")) {
    throw new Error(`PerpSentinel is devnet-only (rpc=${RPC_URL}).`);
  }
}
