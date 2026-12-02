// Open the first small test position (SOL-PERP market long) on Drift
// devnet and read it back through PerpSentinel's own monitor + risk
// engine. Canonical SDK flow: placeAndTake fills immediately against
// the AMM/makers, no keeper required.
// Usage: node scripts/open-position.mjs [--size-sol 0.5] [--side long|short]
//
// KNOWN BLOCKER (2026-12-02, see BUILD-LOG): the Drift devnet program
// was redeployed on 2026-04-22 (post-exploit patch) and its market-map
// loaders reject every market account — deposits and order placements
// fail chain-wide with SpotMarketNotFound / PerpMarketNotFound,
// including for independent third parties. This script is the correct
// flow and will work unchanged once the deployment is repaired; today
// it exits non-zero with that on-chain error.
import { BN, getMarketOrderParams, MarketType, PositionDirection, convertToNumber, PRICE_PRECISION } from "@drift-labs/sdk";
import { TEST_POSITION } from "../src/config.mjs";
import { loadWorkKeypair } from "../src/monitor/wallet.mjs";
import {
  createConnection,
  createDriftClient,
  subscribeWithUser,
  readAccountSnapshot,
  sleep,
} from "../src/monitor/drift.mjs";
import { evaluateAccount } from "../src/risk/engine.mjs";

const args = process.argv.slice(2);
const sizeSol = Number(args[args.indexOf("--size-sol") + 1]) || TEST_POSITION.baseSol;
const side = args.includes("--side")
  ? args[args.indexOf("--side") + 1]
  : TEST_POSITION.side;

const keypair = loadWorkKeypair();
const connection = createConnection();
const driftClient = createDriftClient(connection, keypair);
try {
  const exists = await subscribeWithUser(driftClient);
  if (!exists) throw new Error("Drift user account missing — run fund-devnet.mjs first.");

  const market = driftClient.getPerpMarketAccount(0);
  const oracle = driftClient.getOraclePriceDataAndSlot(
    market.amm.oracle,
    market.amm.oracleSource
  )?.data;
  const oracleUsd = convertToNumber(oracle.price, PRICE_PRECISION);
  const direction = side === "short" ? PositionDirection.SHORT : PositionDirection.LONG;
  // Auction band around the oracle so the order can take against the AMM.
  const startPct = side === "short" ? 1.005 : 0.995;
  const endPct = side === "short" ? 0.99 : 1.01;
  const orderParams = getMarketOrderParams({
    marketIndex: 0,
    marketType: MarketType.PERP,
    direction,
    baseAssetAmount: new BN(Math.round(sizeSol * 1e9)),
    auctionStartPrice: new BN(Math.round(oracleUsd * startPct * 1e6)),
    auctionEndPrice: new BN(Math.round(oracleUsd * endPct * 1e6)),
    auctionDuration: 30,
  });

  let orderTx = null;
  let orderError = null;
  try {
    orderTx = await driftClient.placeAndTakePerpOrder(orderParams);
  } catch (err) {
    orderError = String(err.message).split("\n")[0];
  }
  await sleep(3000);
  const snapshot = await readAccountSnapshot(driftClient);
  const evaluation = evaluateAccount(snapshot.account, snapshot.positions);
  console.log(
    JSON.stringify(
      {
        action: `placeAndTake ${side} ${sizeSol} SOL`,
        oracleUsd,
        orderTx,
        orderError,
        readback: snapshot,
        evaluation,
      },
      null,
      2
    )
  );
  if (orderError) process.exitCode = 2;
} finally {
  await driftClient.unsubscribe();
}
