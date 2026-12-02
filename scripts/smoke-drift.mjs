// Slice 1 smoke test: connect to Drift on Solana devnet (read-only, dummy
// wallet — no funds, no signing) and print live SOL-PERP market data:
// oracle price, mark price, funding, open interest. Proves the data path
// the monitor will use, end to end.
// Usage: node scripts/smoke-drift.mjs
import { Connection, Keypair } from "@solana/web3.js";
import {
  DriftClient,
  Wallet,
  BulkAccountLoader,
  getMarketsAndOraclesForSubscription,
  convertToNumber,
  PRICE_PRECISION,
  QUOTE_PRECISION,
  BASE_PRECISION,
} from "@drift-labs/sdk";

const RPC = process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
const connection = new Connection(RPC, "confirmed");
// Read-only: a throwaway wallet that never signs and holds nothing.
const wallet = new Wallet(Keypair.generate());
// Subscribe to SOL-PERP (perp 0) + USDC spot (spot 0) only. Subscribing to
// every market pulls in oracle accounts whose layouts this SDK beta cannot
// decode (Union decode crash); the monitor only needs the markets it guards.
const { oracleInfos: allOracleInfos } = getMarketsAndOraclesForSubscription("devnet");
const driftClient = new DriftClient({
  connection,
  wallet,
  env: "devnet",
  perpMarketIndexes: [0],
  spotMarketIndexes: [0],
  oracleInfos: allOracleInfos.slice(0, 1),
  // Polling, not websocket: this build environment's egress proxy breaks
  // wss connections (TLS interception), so accounts are fetched over HTTP.
  accountSubscription: {
    type: "polling",
    accountLoader: new BulkAccountLoader(connection, "confirmed", 1000),
  },
});

try {
  await driftClient.subscribe();
  // SOL-PERP is perp market index 0 on Drift.
  const market = driftClient.getPerpMarketAccount(0);
  const oracle = driftClient.getOraclePriceDataAndSlot(
    market.amm.oracle,
    market.amm.oracleSource
  )?.data;
  if (!market || !oracle) throw new Error("market/oracle data not loaded");

  const out = {
    env: "devnet",
    market: Buffer.from(market.name).toString("utf8").trim(),
    oraclePriceUsd: convertToNumber(oracle.price, PRICE_PRECISION),
    markPriceUsd: convertToNumber(
      driftClient.getPerpMarketAccount(0).amm.lastMarkPriceTwap,
      PRICE_PRECISION
    ),
    fundingRatePctPerHour:
      convertToNumber(market.amm.lastFundingRate, QUOTE_PRECISION) * 100,
    openInterestBase: convertToNumber(
      market.amm.baseAssetAmountLong.sub(market.amm.baseAssetAmountShort),
      BASE_PRECISION
    ),
    slot: oracle.slot.toString(),
  };
  console.log(JSON.stringify(out, null, 2));
} finally {
  await driftClient.unsubscribe();
}
