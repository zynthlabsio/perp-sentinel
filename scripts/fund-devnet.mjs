// Fund the PerpSentinel devnet work account, end to end:
//   1. devnet SOL (airdrop only if the balance is low — it is play money)
//   2. Drift devnet USDC from the on-chain mock-USDC faucet program
//      (the SDK's TokenFaucet; program id verified against the mint's
//      on-chain mint-authority PDA)
//   3. Drift user account initialized if needed, USDC deposited as
//      collateral; the rest stays in the wallet as guardian reserve.
// Usage: node scripts/fund-devnet.mjs
import { PublicKey } from "@solana/web3.js";
import { BN, Wallet, TokenFaucet } from "@drift-labs/sdk";
import {
  getAssociatedTokenAddress,
  getAccount,
} from "@solana/spl-token";
import {
  FAUCET_MINT_USDC,
  DRIFT_DEPOSIT_USDC,
  DEVNET_USDC_MINT,
  TOKEN_FAUCET_PROGRAM_ID,
  assertDevnet,
} from "../src/config.mjs";
import { loadWorkKeypair } from "../src/monitor/wallet.mjs";
import {
  createConnection,
  createDriftClient,
  subscribeWithUser,
  readAccountSnapshot,
  sleep,
} from "../src/monitor/drift.mjs";
import { sendAndConfirmPolling, confirmByPolling } from "../src/chain/tx.mjs";

assertDevnet();
const keypair = loadWorkKeypair();
const connection = createConnection();
const pubkey = keypair.publicKey;
const out = { wallet: pubkey.toBase58(), steps: [] };

// --- 1. devnet SOL -------------------------------------------------------
let sol = (await connection.getBalance(pubkey)) / 1e9;
if (sol < 1) {
  const sig = await connection.requestAirdrop(pubkey, 2e9);
  const { lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  await confirmByPolling(connection, sig, lastValidBlockHeight);
  sol = (await connection.getBalance(pubkey)) / 1e9;
  out.steps.push(`airdrop 2 SOL (${sig})`);
}
out.solBalance = sol;

// --- 2. devnet USDC from the faucet --------------------------------------
const mint = new PublicKey(DEVNET_USDC_MINT);
const ata = await getAssociatedTokenAddress(mint, pubkey);
async function walletUsdc() {
  try {
    const acct = await getAccount(connection, ata);
    return Number(acct.amount) / 1e6;
  } catch {
    return 0;
  }
}
let usdc = await walletUsdc();
if (usdc < FAUCET_MINT_USDC) {
  const faucet = new TokenFaucet(
    connection,
    new Wallet(keypair),
    new PublicKey(TOKEN_FAUCET_PROGRAM_ID),
    mint
  );
  const amount = new BN(Math.round((FAUCET_MINT_USDC - usdc) * 1e6));
  const [, createIx, mintIx] =
    await faucet.createAssociatedTokenAccountAndMintToInstructions(pubkey, amount);
  const ixs = createIx ? [createIx, mintIx] : [mintIx];
  const sig = await sendAndConfirmPolling(connection, keypair, ixs);
  out.steps.push(`faucet mint ${(FAUCET_MINT_USDC - usdc).toLocaleString()} USDC (${sig})`);
  out.faucetTx = sig;
  usdc = await walletUsdc();
}
out.walletUsdc = usdc;

// --- 3. Drift account + deposit ------------------------------------------
const driftClient = createDriftClient(connection, keypair);
try {
  const userExists = await subscribeWithUser(driftClient);
  if (!userExists) {
    // The SDK sender can report a landed tx as unconfirmed through this
    // environment's proxy; verify by state, not by the exception.
    try {
      const [sig] = await driftClient.initializeUserAccount(0, "PerpSentinel");
      out.initTx = sig;
    } catch (err) {
      out.initNote = `init sender reported: ${err.message.split("\n")[0]}`;
    }
    await sleep(3000);
    const nowExists = await subscribeWithUser(driftClient);
    if (!nowExists) throw new Error("Drift user account still missing after init.");
    out.steps.push(`initialized Drift user account (${out.initTx || "verified by state"})`);
  }
  let snap = await readAccountSnapshot(driftClient);
  const deposited = snap.account.spotUsdcUsd;
  if (deposited < DRIFT_DEPOSIT_USDC - 0.01) {
    const topUp = Math.min(DRIFT_DEPOSIT_USDC - deposited, await walletUsdc());
    if (topUp <= 0) throw new Error("No wallet USDC available to deposit.");
    try {
      const sig = await driftClient.deposit(
        new BN(Math.round(topUp * 1e6)),
        0,
        ata
      );
      out.depositTx = sig;
    } catch (err) {
      out.depositNote = `deposit sender reported: ${err.message.split("\n")[0]}`;
      // Known chain-wide blocker (2026-12-02, see BUILD-LOG): the Drift
      // devnet program redeployed 2026-04-22 rejects every market-map
      // load (SpotMarketNotFound) — deposits fail for all users.
      if (String(err.message).includes("SpotMarketNotFound") || String(err.message).includes("0x17c7")) {
        out.depositBlocked = "drift-devnet-deployment: SpotMarketNotFound (see BUILD-LOG 2026-12-02)";
      }
    }
    await sleep(4000);
    snap = await readAccountSnapshot(driftClient);
    if (snap.account.spotUsdcUsd < DRIFT_DEPOSIT_USDC - 0.01 && !out.depositBlocked) {
      throw new Error(
        `Deposit did not land: Drift spot USDC = ${snap.account.spotUsdcUsd}`
      );
    }
    if (snap.account.spotUsdcUsd >= DRIFT_DEPOSIT_USDC - 0.01) {
      out.steps.push(
        `deposited ${topUp.toLocaleString()} USDC collateral (${out.depositTx || "verified by state"})`
      );
    } else {
      out.steps.push(
        `deposit BLOCKED by the Drift devnet deployment (SpotMarketNotFound); ${topUp.toLocaleString()} USDC remains in the wallet`
      );
    }
  }
  out.driftSpotUsdc = snap.account.spotUsdcUsd;
  out.walletUsdcAfter = await walletUsdc();
} finally {
  await driftClient.unsubscribe();
}

console.log(JSON.stringify(out, null, 2));
