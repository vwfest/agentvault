import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { sha256Bytes } from "@agentvault/pqc-ml-dsa";

/** Matches `compute_commitment` in contracts/agent-vault. */
export function computeCommitment(opts: {
  auctionId: bigint;
  bidder: string;
  bidAmount: bigint;
  nonce: Uint8Array;
  role: string;
}): Uint8Array {
  const parts: Buffer[] = [];
  const id = Buffer.alloc(8);
  id.writeBigUInt64BE(opts.auctionId);
  parts.push(id);
  parts.push(Buffer.from(Address.fromString(opts.bidder).toScVal().toXDR()));
  parts.push(i128Be(opts.bidAmount));
  parts.push(Buffer.from(opts.nonce));
  parts.push(Buffer.from(nativeToScVal(opts.role, { type: "symbol" }).toXDR()));
  return sha256Bytes(Buffer.concat(parts));
}

function i128Be(value: bigint): Buffer {
  const buf = Buffer.alloc(16);
  let v = value;
  if (v < 0n) v = (1n << 128n) + v;
  for (let i = 15; i >= 0; i--) {
    buf[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return buf;
}

export function randomNonce(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

void xdr;
