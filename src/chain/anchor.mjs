// Decision-log anchoring: write a cycle's SHA-256 digest into a Solana
// devnet memo transaction, so PerpSentinel's track record is publicly
// verifiable and cannot be rewritten after the fact.
//
// Memo format: `perpsentinel:<cycleId>:<sha256hex>`
// Devnet only — the module refuses mainnet RPC URLs. Confirmation is by
// HTTP polling (see tx.mjs for why websockets are not used here).
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { confirmByPolling } from "./tx.mjs";
import { RPC_URL, assertDevnet } from "../config.mjs";
import { loadWorkKeypair } from "../monitor/wallet.mjs";
import { Connection, Transaction } from "@solana/web3.js";

const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

export async function anchorDigest({ cycleId, sha256 }) {
  assertDevnet();
  const keypair = loadWorkKeypair();
  const connection = new Connection(RPC_URL, "confirmed");
  const memo = `perpsentinel:${cycleId}:${sha256}`;

  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const { blockhash, lastValidBlockHeight } =
        await connection.getLatestBlockhash("confirmed");
      const tx = new Transaction({
        feePayer: keypair.publicKey,
        recentBlockhash: blockhash,
      }).add(
        new TransactionInstruction({
          programId: new PublicKey(MEMO_PROGRAM_ID),
          keys: [
            { pubkey: keypair.publicKey, isSigner: true, isWritable: false },
          ],
          data: Buffer.from(memo, "utf8"),
        })
      );
      tx.sign(keypair);
      const signature = await connection.sendRawTransaction(tx.serialize(), {
        skipPreflight: false,
      });
      await confirmByPolling(connection, signature, lastValidBlockHeight);
      return {
        signature,
        memo,
        cluster: "devnet",
        explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
      };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}
