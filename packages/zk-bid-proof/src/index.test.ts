import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
  bidderHash,
  computeCommitment,
  encodeProof,
  proveBid,
  randomSalt,
  terminateProver,
  verifyProofLocally,
} from "./index.ts";

after(async () => {
  await terminateProver();
});

const BIDDER = "CAKLPDQ5YMY4QF54IGC5W3PSWLEAHFXG7JMBN76OMHJ5OP63LVF3Y67C";

test("proves a valid bid and verifies the Groth16 proof", async () => {
  const salt = randomSalt();
  const proof = await proveBid({
    auctionId: 1n,
    maxBudget: 50_0000000n,
    bidder: BIDDER,
    role: "coder",
    bidAmount: 25_0000000n,
    salt,
  });
  assert.equal(proof.commitment.length, 32);
  assert.equal(proof.encoded.bytes.length, 256);
  assert.equal(await verifyProofLocally(proof.proof, proof.publicSignals), true);
  const commitment = await computeCommitment({
    auctionId: 1n,
    bidder: BIDDER,
    bidAmount: 25_0000000n,
    nonce: salt,
    role: "coder",
  });
  assert.deepEqual(Buffer.from(commitment), Buffer.from(proof.commitment));
});

test("rejects a zero bid before proving", async () => {
  await assert.rejects(
    () =>
      proveBid({
        auctionId: 1n,
        maxBudget: 50_0000000n,
        bidder: BIDDER,
        role: "coder",
        bidAmount: 0n,
        salt: randomSalt(),
      }),
    /greater than zero/,
  );
});

test("rejects a bid above max_budget before proving", async () => {
  await assert.rejects(
    () =>
      proveBid({
        auctionId: 1n,
        maxBudget: 50_0000000n,
        bidder: BIDDER,
        role: "coder",
        bidAmount: 50_0000001n,
        salt: randomSalt(),
      }),
    /exceeds max_budget/,
  );
});

test("tampered public signals fail local verification", async () => {
  const proof = await proveBid({
    auctionId: 7n,
    maxBudget: 80_0000000n,
    bidder: BIDDER,
    role: "designer",
    bidAmount: 10_0000000n,
    salt: randomSalt(),
  });
  const tampered = [...proof.publicSignals];
  tampered[1] = "8";
  assert.equal(await verifyProofLocally(proof.proof, tampered), false);
});

test("bidder hash is deterministic and role-bound", () => {
  const a = bidderHash(BIDDER, "coder");
  const b = bidderHash(BIDDER, "coder");
  const c = bidderHash(BIDDER, "designer");
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test("encoded proof uses Soroban G1/G2 lengths", async () => {
  const proof = await proveBid({
    auctionId: 2n,
    maxBudget: 40_0000000n,
    bidder: BIDDER,
    role: "copywriter",
    bidAmount: 12_0000000n,
    salt: randomSalt(),
  });
  const encoded = encodeProof(proof.proof);
  assert.equal(encoded.a.length, 64);
  assert.equal(encoded.b.length, 128);
  assert.equal(encoded.c.length, 64);
});
