import { Address, nativeToScVal } from "@stellar/stellar-sdk";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPoseidon } from "circomlibjs";
import * as snarkjs from "snarkjs";

export const BN254_FR_MODULUS =
  0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n;

export type BidWitness = {
  auctionId: bigint;
  maxBudget: bigint;
  bidder: string;
  role: string;
  bidAmount: bigint;
  salt: Uint8Array;
};

export type Groth16ProofJson = {
  pi_a: string[];
  pi_b: string[][];
  pi_c: string[];
  protocol: string;
  curve: string;
};

export type EncodedProof = {
  a: Uint8Array;
  b: Uint8Array;
  c: Uint8Array;
  bytes: Uint8Array;
};

export type BidProof = {
  commitment: Uint8Array;
  publicSignals: string[];
  proof: Groth16ProofJson;
  encoded: EncodedProof;
  bidderHash: bigint;
  salt: Uint8Array;
};

const ARTIFACTS = resolve(dirname(fileURLToPath(import.meta.url)), "../artifacts");

let poseidonPromise: Promise<Awaited<ReturnType<typeof buildPoseidon>>> | null = null;

async function poseidonHasher() {
  if (!poseidonPromise) poseidonPromise = buildPoseidon();
  return poseidonPromise;
}

export function artifactsDir(): string {
  return ARTIFACTS;
}

export function wasmPath(): string {
  return resolve(ARTIFACTS, "bid_validity.wasm");
}

export function zkeyPath(): string {
  return resolve(ARTIFACTS, "bid_validity.zkey");
}

export function verificationKeyPath(): string {
  return resolve(ARTIFACTS, "verification_key.json");
}

/** 31-byte salt, always a canonical BN254 field element. */
export function randomSalt(): Uint8Array {
  const salt = randomBytes(31);
  const padded = new Uint8Array(32);
  padded.set(salt, 1);
  return padded;
}

export function saltToField(salt: Uint8Array): bigint {
  if (salt.length !== 31 && salt.length !== 32) {
    throw new Error("salt must be 31 or 32 bytes");
  }
  const value = bytesToBigInt(salt);
  if (value >= BN254_FR_MODULUS) {
    throw new Error("salt is not a canonical BN254 field element");
  }
  if (salt.length === 32 && salt[0] !== 0) {
    throw new Error("32-byte salt must use a leading zero byte");
  }
  return value;
}

/**
 * Binding hash for the bidder and role. SHA-256(xdr(bidder) || xdr(role))
 * reduced into BN254 Fr. Matches `bidder_hash` in the Soroban contract.
 */
export function bidderHash(bidder: string, role: string): bigint {
  const preimage = Buffer.concat([
    Buffer.from(Address.fromString(bidder).toScVal().toXDR()),
    Buffer.from(nativeToScVal(role, { type: "symbol" }).toXDR()),
  ]);
  const digest = createHash("sha256").update(preimage).digest();
  // First 31 bytes keep the value inside 248 bits so the circuit range check holds
  // and the field element is always canonical.
  return bytesToBigInt(digest.subarray(0, 31));
}

export async function poseidonCommitment(opts: {
  auctionId: bigint;
  bidderHash: bigint;
  bidAmount: bigint;
  salt: bigint;
}): Promise<bigint> {
  const poseidon = await poseidonHasher();
  const hash = poseidon([opts.auctionId, opts.bidderHash, opts.bidAmount, opts.salt]);
  return BigInt(poseidon.F.toString(hash));
}

export async function computeCommitment(opts: {
  auctionId: bigint;
  bidder: string;
  bidAmount: bigint;
  nonce: Uint8Array;
  role: string;
}): Promise<Uint8Array> {
  const hash = await poseidonCommitment({
    auctionId: opts.auctionId,
    bidderHash: bidderHash(opts.bidder, opts.role),
    bidAmount: opts.bidAmount,
    salt: saltToField(opts.nonce),
  });
  return bigIntToBytes32(hash);
}

export async function proveBid(witness: BidWitness): Promise<BidProof> {
  if (witness.bidAmount <= 0n) {
    throw new Error("bid_amount must be greater than zero");
  }
  if (witness.bidAmount > witness.maxBudget) {
    throw new Error("bid_amount exceeds max_budget");
  }
  if (witness.bidAmount > 0xffff_ffff_ffff_ffffn || witness.maxBudget > 0xffff_ffff_ffff_ffffn) {
    throw new Error("bid_amount and max_budget must fit in 64 bits");
  }

  const salt = saltToField(witness.salt);
  const binding = bidderHash(witness.bidder, witness.role);
  const commitment = await poseidonCommitment({
    auctionId: witness.auctionId,
    bidderHash: binding,
    bidAmount: witness.bidAmount,
    salt,
  });

  const input = {
    bid_amount: witness.bidAmount.toString(),
    salt: salt.toString(),
    auction_id: witness.auctionId.toString(),
    max_budget: witness.maxBudget.toString(),
    bidder_hash: binding.toString(),
  };

  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    input,
    wasmPath(),
    zkeyPath(),
  );

  if (publicSignals[0] !== commitment.toString()) {
    throw new Error("circuit commitment does not match local Poseidon hash");
  }

  const vkey = JSON.parse(readFileSync(verificationKeyPath(), "utf8"));
  const ok = await snarkjs.groth16.verify(vkey, publicSignals, proof);
  if (!ok) {
    throw new Error("generated Groth16 proof failed local verification");
  }

  return {
    commitment: bigIntToBytes32(commitment),
    publicSignals,
    proof,
    encoded: encodeProof(proof),
    bidderHash: binding,
    salt: witness.salt,
  };
}

export async function verifyProofLocally(
  proof: Groth16ProofJson,
  publicSignals: string[],
): Promise<boolean> {
  const vkey = JSON.parse(readFileSync(verificationKeyPath(), "utf8"));
  return snarkjs.groth16.verify(vkey, publicSignals, proof);
}

/** snarkjs keeps a bn128 worker pool alive; call this so Node can exit. */
export async function terminateProver(): Promise<void> {
  const curves = (snarkjs as { curves?: { getCurveFromName?: (name: string) => Promise<{ terminate: () => Promise<void> }> } }).curves;
  if (!curves?.getCurveFromName) return;
  const curve = await curves.getCurveFromName("bn128");
  await curve.terminate();
}

export function encodeProof(proof: Groth16ProofJson): EncodedProof {
  const a = g1ToBytes(proof.pi_a);
  const b = g2ToBytes(proof.pi_b);
  const c = g1ToBytes(proof.pi_c);
  const bytes = new Uint8Array(256);
  bytes.set(a, 0);
  bytes.set(b, 64);
  bytes.set(c, 192);
  return { a, b, c, bytes };
}

export function g1ToBytes(coords: string[]): Uint8Array {
  const out = new Uint8Array(64);
  out.set(bigIntToBytes32(BigInt(coords[0])), 0);
  out.set(bigIntToBytes32(BigInt(coords[1])), 32);
  return out;
}

export function g2ToBytes(coords: string[][]): Uint8Array {
  // snarkjs Fp2 is [c0, c1]; Soroban host encoding is c1 || c0.
  const out = new Uint8Array(128);
  out.set(bigIntToBytes32(BigInt(coords[0][1])), 0);
  out.set(bigIntToBytes32(BigInt(coords[0][0])), 32);
  out.set(bigIntToBytes32(BigInt(coords[1][1])), 64);
  out.set(bigIntToBytes32(BigInt(coords[1][0])), 96);
  return out;
}

export function bigIntToBytes32(value: bigint): Uint8Array {
  if (value < 0n) throw new Error("negative field element");
  const hex = value.toString(16).padStart(64, "0");
  if (hex.length > 64) throw new Error("field element exceeds 32 bytes");
  return Uint8Array.from(Buffer.from(hex, "hex"));
}

export function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

export function bytesToBigInt(bytes: Uint8Array): bigint {
  return BigInt(`0x${Buffer.from(bytes).toString("hex") || "0"}`);
}

export function publicInputsFromWitness(opts: {
  commitment: bigint;
  auctionId: bigint;
  maxBudget: bigint;
  bidderHash: bigint;
}): string[] {
  return [
    opts.commitment.toString(),
    opts.auctionId.toString(),
    opts.maxBudget.toString(),
    opts.bidderHash.toString(),
  ];
}
