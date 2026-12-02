// Work-account wallet loading. The keypair lives in a local file and is
// read at runtime; the secret is never printed, logged, or returned.
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { KEYPAIR_PATH } from "../config.mjs";

export function loadWorkKeypair() {
  const secret = JSON.parse(readFileSync(KEYPAIR_PATH, "utf8"));
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

export function workPublicKey() {
  return loadWorkKeypair().publicKey;
}
