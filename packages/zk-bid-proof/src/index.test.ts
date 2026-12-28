import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
  bidderHash,
  bigIntToBytes32,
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

test("proves boundary bid equal to 1 stroop", async () => {
  const proof = await proveBid({
    auctionId: 10n,
    maxBudget: 50_0000000n,
    bidder: BIDDER,
    role: "coder",
    bidAmount: 1n,
    salt: randomSalt(),
  });
  assert.equal(await verifyProofLocally(proof.proof, proof.publicSignals), true);
});

test("proves boundary bid equal to exact max_budget", async () => {
  const maxBudget = 50_0000000n;
  const proof = await proveBid({
    auctionId: 11n,
    maxBudget,
    bidder: BIDDER,
    role: "designer",
    bidAmount: maxBudget,
    salt: randomSalt(),
  });
  assert.equal(await verifyProofLocally(proof.proof, proof.publicSignals), true);
});

test("rejects negative bid, non-positive max_budget, and u64 overflow before proving", async () => {
  const u64Overflow = (1n << 64n);
  await assert.rejects(
    () =>
      proveBid({
        auctionId: 1n,
        maxBudget: 50_0000000n,
        bidder: BIDDER,
        role: "coder",
        bidAmount: -1n,
        salt: randomSalt(),
      }),
    /greater than zero/,
  );
  await assert.rejects(
    () =>
      proveBid({
        auctionId: 1n,
        maxBudget: 0n,
        bidder: BIDDER,
        role: "coder",
        bidAmount: 1n,
        salt: randomSalt(),
      }),
    /max_budget|exceeds/i,
  );
  await assert.rejects(
    () =>
      proveBid({
        auctionId: 1n,
        maxBudget: -5n,
        bidder: BIDDER,
        role: "coder",
        bidAmount: 1n,
        salt: randomSalt(),
      }),
    /max_budget|exceeds/i,
  );
  await assert.rejects(
    () =>
      proveBid({
        auctionId: 1n,
        maxBudget: u64Overflow,
        bidder: BIDDER,
        role: "coder",
        bidAmount: 1n,
        salt: randomSalt(),
      }),
    /u64|budget|range/i,
  );
});

test("tampered proof pi_a, pi_b, and pi_c fail local verification", async () => {
  const proof = await proveBid({
    auctionId: 12n,
    maxBudget: 50_0000000n,
    bidder: BIDDER,
    role: "copywriter",
    bidAmount: 15_0000000n,
    salt: randomSalt(),
  });

  const flip = (val: string) => (BigInt(val) + 1n).toString();

  const badA = { ...proof.proof, pi_a: [flip(proof.proof.pi_a[0]), proof.proof.pi_a[1], proof.proof.pi_a[2]] };
  assert.equal(await verifyProofLocally(badA, proof.publicSignals), false);

  const badB = {
    ...proof.proof,
    pi_b: [
      [flip(proof.proof.pi_b[0][0]), proof.proof.pi_b[0][1]],
      proof.proof.pi_b[1],
      proof.proof.pi_b[2],
    ],
  };
  assert.equal(await verifyProofLocally(badB, proof.publicSignals), false);

  const badC = { ...proof.proof, pi_c: [flip(proof.proof.pi_c[0]), proof.proof.pi_c[1], proof.proof.pi_c[2]] };
  assert.equal(await verifyProofLocally(badC, proof.publicSignals), false);
});

test("tampered commitment, max_budget, and bidder_hash public signals fail verification", async () => {
  const proof = await proveBid({
    auctionId: 13n,
    maxBudget: 50_0000000n,
    bidder: BIDDER,
    role: "coder",
    bidAmount: 20_0000000n,
    salt: randomSalt(),
  });
  // Public signals: [commitment, auction_id, max_budget, bidder_hash]
  for (const idx of [0, 2, 3]) {
    const tampered = [...proof.publicSignals];
    tampered[idx] = (BigInt(tampered[idx]) + 1n).toString();
    assert.equal(await verifyProofLocally(proof.proof, tampered), false);
  }
});

test("bigIntToBytes32 rejects negative and >32-byte field elements", () => {
  assert.throws(() => bigIntToBytes32(-1n), /negative/);
  assert.throws(() => bigIntToBytes32(1n << 256n), /exceeds 32 bytes/);
});
