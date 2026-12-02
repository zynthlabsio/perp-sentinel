// Drift devnet monitor: client factory + account snapshot reader.
//
// Environment constraints baked in (learned in slice 1, see BUILD-LOG):
//   - Polling account subscription (BulkAccountLoader over HTTP) — the
//     egress proxy kills websocket subscriptions.
//   - Polling transaction confirmation (RetryTxSender, Polling strategy)
//     for the same reason.
//   - SDK pinned to 2.156.0: newer betas cannot decode the devnet
//     program's accounts.
import { Connection, PublicKey } from "@solana/web3.js";
import {
  DriftClient,
  Wallet,
  BulkAccountLoader,
  RetryTxSender,
  ConfirmationStrategy,
  DRIFT_PROGRAM_ID,
  getUserAccountPublicKeySync,
  getMarketsAndOraclesForSubscription,
  convertToNumber,
  calculateEntryPrice,
  PRICE_PRECISION,
  QUOTE_PRECISION,
  BASE_PRECISION,
  MARGIN_PRECISION,
} from "@drift-labs/sdk";
import { RPC_URL, PERP_MARKET_INDEX, QUOTE_SPOT_MARKET_INDEX, assertDevnet } from "../config.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createConnection() {
  assertDevnet();
  return new Connection(RPC_URL, "confirmed");
}

export function createDriftClient(connection, keypair) {
  assertDevnet();
  const wallet = new Wallet(keypair);
  const { oracleInfos: allOracleInfos } = getMarketsAndOraclesForSubscription("devnet");
  return new DriftClient({
    connection,
    wallet,
    env: "devnet",
    perpMarketIndexes: [PERP_MARKET_INDEX],
    spotMarketIndexes: [QUOTE_SPOT_MARKET_INDEX],
    oracleInfos: allOracleInfos.slice(0, 1),
    accountSubscription: {
      type: "polling",
      accountLoader: new BulkAccountLoader(connection, "confirmed", 1000),
    },
    txSender: new RetryTxSender({
      connection,
      wallet,
      confirmationStrategy: ConfirmationStrategy.Polling,
      // The egress proxy makes status polling slow; the default ~38s
      // timeout reports landed transactions as unconfirmed.
      timeout: 120_000,
    }),
  });
}

// Subscribe the client and the work account's user (sub-account 0).
// Returns false when the Drift user account does not exist yet.
export async function subscribeWithUser(driftClient) {
  await driftClient.subscribe();
  // Derive the user PDA directly: DriftClient.getUserAccountPublicKey()
  // routes through the user map and throws before any user is registered.
  const userPubkey = getUserAccountPublicKeySync(
    new PublicKey(DRIFT_PROGRAM_ID),
    driftClient.wallet.publicKey,
    0
  );
  const info = await driftClient.connection.getAccountInfo(userPubkey);
  if (!info) return false;
  await driftClient.addUser(0);
  await driftClient.getUser(0).subscribe();
  return true;
}

// Read a plain-number snapshot of the account: collateral, margin
// requirements, spot USDC, and every open perp position in scope.
// Mark price = the market oracle price (Drift liquidations key off the
// oracle); the AMM mark TWAP is included for reference.
export async function readAccountSnapshot(driftClient) {
  const user = driftClient.getUser(0);
  await user.fetchAccounts();

  const totalCollateralUsd = convertToNumber(
    user.getTotalCollateral("Initial"),
    QUOTE_PRECISION
  );
  const equityUsd = convertToNumber(
    user.getTotalCollateral("Maintenance"),
    QUOTE_PRECISION
  );
  const initialReqUsd = convertToNumber(
    user.getInitialMarginRequirement(),
    QUOTE_PRECISION
  );
  const maintenanceReqUsd = convertToNumber(
    user.getMaintenanceMarginRequirement(),
    QUOTE_PRECISION
  );
  const spotUsdc = convertToNumber(
    user.getTokenAmount(QUOTE_SPOT_MARKET_INDEX),
    QUOTE_PRECISION
  );

  const positions = [];
  for (const marketIndex of [PERP_MARKET_INDEX]) {
    const pos = user.getPerpPosition(marketIndex);
    if (!pos || pos.baseAssetAmount.isZero()) continue;
    const market = driftClient.getPerpMarketAccount(marketIndex);
    const oracle = driftClient.getOraclePriceDataAndSlot(
      market.amm.oracle,
      market.amm.oracleSource
    )?.data;
    const oracleUsd = convertToNumber(oracle.price, PRICE_PRECISION);
    positions.push({
      marketIndex,
      baseSol: convertToNumber(pos.baseAssetAmount, BASE_PRECISION),
      entryUsd: convertToNumber(calculateEntryPrice(pos), PRICE_PRECISION),
      // Risk keys off the oracle price on Drift.
      markUsd: oracleUsd,
      oracleUsd,
      markTwapUsd: convertToNumber(market.amm.lastMarkPriceTwap, PRICE_PRECISION),
      unrealizedPnlUsd: convertToNumber(
        user.getUnrealizedPNL(true, marketIndex),
        QUOTE_PRECISION
      ),
      maintenanceMarginRatio: convertToNumber(
        market.marginRatioMaintenance,
        MARGIN_PRECISION
      ),
      settledPnlUsd: convertToNumber(pos.settledPnl, QUOTE_PRECISION),
    });
  }

  return {
    authority: user.getUserAccount().authority.toBase58(),
    subAccountId: 0,
    account: {
      equityUsd,
      totalCollateralUsd,
      maintenanceReqUsd,
      initialReqUsd,
      freeCollateralUsd: totalCollateralUsd - initialReqUsd,
      spotUsdcUsd: spotUsdc,
    },
    positions,
  };
}

export { sleep };
