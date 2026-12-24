import { sha256 } from "@noble/hashes/sha2.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { randomBytes } from "node:crypto";

/** FIPS 204 ML-DSA-65 public key length. */
export const PUBLIC_KEY_LEN = 1952;
/** FIPS 204 ML-DSA-65 signature length. */
export const SIGNATURE_LEN = 3309;
/** Must match `CONTEXT` in `contracts/mldsa-account`. */
export const MLDSA_CONTEXT = new TextEncoder().encode("agentvault-mldsa-v1");

export type MlDsaKeypair = {
  seed: Uint8Array;
  publicKey: Uint8Array;
  secretKey: Uint8Array;
};

export function generateKeypair(seed?: Uint8Array): MlDsaKeypair {
  const actualSeed = seed ?? randomBytes(32);
  if (actualSeed.length !== 32) {
    throw new Error("ML-DSA-65 seed must be 32 bytes");
  }
  const { publicKey, secretKey } = ml_dsa65.keygen(actualSeed);
  if (publicKey.length !== PUBLIC_KEY_LEN) {
    throw new Error(`unexpected ML-DSA-65 public key length ${publicKey.length}`);
  }
  return { seed: actualSeed, publicKey, secretKey };
}

export function keypairFromSeedHex(seedHex: string): MlDsaKeypair {
  return generateKeypair(hexToBytes(seedHex));
}

/** Pure ML-DSA-65 signature over `message` with the AgentVault FIPS 204 context. */
export function sign(message: Uint8Array, secretKey: Uint8Array): Uint8Array {
  const signature = ml_dsa65.sign(message, secretKey, { context: MLDSA_CONTEXT });
  if (signature.length !== SIGNATURE_LEN) {
    throw new Error(`unexpected ML-DSA-65 signature length ${signature.length}`);
  }
  return signature;
}

export function verify(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): boolean {
  return ml_dsa65.verify(signature, message, publicKey, { context: MLDSA_CONTEXT });
}

export function sha256Bytes(data: Uint8Array): Uint8Array {
  return sha256(data);
}

export function pubkeyHash(publicKey: Uint8Array): Uint8Array {
  return sha256Bytes(publicKey);
}

export function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) {
    throw new Error("hex string must have even length");
  }
  return Uint8Array.from(Buffer.from(clean, "hex"));
}
