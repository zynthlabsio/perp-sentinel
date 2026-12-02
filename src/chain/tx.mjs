// Transaction sending with HTTP-polling confirmation.
//
// This build environment reaches Solana RPC through an HTTP egress proxy
// that does not pass websocket traffic, so websocket-based confirmation
// can report a landed transaction as expired. All sends here confirm by
// polling getSignatureStatuses, with a fresh blockhash per attempt.
import { Transaction } from "@solana/web3.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function confirmByPolling(connection, signature, lastValidBlockHeight) {
  for (let i = 0; i < 45; i++) {
    const { value } = await connection.getSignatureStatuses([signature], {
      searchTransactionHistory: true,
    });
    const status = value?.[0];
    if (status?.err) {
      throw new Error(`Tx failed on-chain: ${JSON.stringify(status.err)}`);
    }
    if (
      status?.confirmationStatus === "confirmed" ||
      status?.confirmationStatus === "finalized"
    ) {
      return status.confirmationStatus;
    }
    const height = await connection.getBlockHeight("confirmed");
    if (height > lastValidBlockHeight) {
      const { value: v2 } = await connection.getSignatureStatuses([signature], {
        searchTransactionHistory: true,
      });
      if (v2?.[0]?.confirmationStatus) return v2[0].confirmationStatus;
      throw new Error("Tx expired before landing (block height exceeded).");
    }
    await sleep(2000);
  }
  throw new Error("Tx confirmation timed out.");
}

export async function sendAndConfirmPolling(connection, payerKeypair, instructions) {
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const { blockhash, lastValidBlockHeight } =
        await connection.getLatestBlockhash("confirmed");
      const tx = new Transaction({
        feePayer: payerKeypair.publicKey,
        recentBlockhash: blockhash,
      }).add(...instructions);
      tx.sign(payerKeypair);
      const signature = await connection.sendRawTransaction(tx.serialize(), {
        skipPreflight: false,
      });
      await confirmByPolling(connection, signature, lastValidBlockHeight);
      return signature;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}
