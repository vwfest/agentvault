import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PUBLIC_KEY_LEN,
  SIGNATURE_LEN,
  generateKeypair,
  pubkeyHash,
  sign,
  verify,
} from "./index.ts";

test("ML-DSA-65 keygen, sign, and verify round-trip", () => {
  const keys = generateKeypair();
  assert.equal(keys.publicKey.length, PUBLIC_KEY_LEN);
  const message = new TextEncoder().encode("agentvault-bid");
  const signature = sign(message, keys.secretKey);
  assert.equal(signature.length, SIGNATURE_LEN);
  assert.equal(verify(signature, message, keys.publicKey), true);
});

test("rejects a signature from a different key", () => {
  const a = generateKeypair();
  const b = generateKeypair();
  const message = new TextEncoder().encode("payload");
  const signature = sign(message, a.secretKey);
  assert.equal(verify(signature, message, b.publicKey), false);
});

test("rejects a signature over a different message", () => {
  const keys = generateKeypair();
  const signature = sign(new TextEncoder().encode("one"), keys.secretKey);
  assert.equal(
    verify(signature, new TextEncoder().encode("two"), keys.publicKey),
    false,
  );
});

test("pubkey hash is 32 bytes and deterministic", () => {
  const keys = generateKeypair(new Uint8Array(32).fill(7));
  const hash = pubkeyHash(keys.publicKey);
  assert.equal(hash.length, 32);
  assert.deepEqual(hash, pubkeyHash(keys.publicKey));
});

test("rejects single-bit flip at start, middle, and end of signature", () => {
  const keys = generateKeypair(new Uint8Array(32).fill(11));
  const message = new TextEncoder().encode("agentvault-edge-test");
  const signature = sign(message, keys.secretKey);
  assert.equal(verify(signature, message, keys.publicKey), true);

  for (const idx of [0, Math.floor(SIGNATURE_LEN / 2), SIGNATURE_LEN - 1]) {
    const tampered = new Uint8Array(signature);
    tampered[idx] ^= 0x01;
    assert.equal(verify(tampered, message, keys.publicKey), false);
  }
});

test("rejects all-zero and malformed-length signatures", () => {
  const keys = generateKeypair(new Uint8Array(32).fill(12));
  const message = new TextEncoder().encode("agentvault-edge-test");
  assert.equal(verify(new Uint8Array(SIGNATURE_LEN), message, keys.publicKey), false);
  assert.throws(() => verify(new Uint8Array(0), message, keys.publicKey));
  assert.throws(() => verify(new Uint8Array(64), message, keys.publicKey));
  assert.throws(() => verify(new Uint8Array(SIGNATURE_LEN + 1), message, keys.publicKey));
});

test("rejects malformed public key length and invalid seed length", () => {
  const keys = generateKeypair(new Uint8Array(32).fill(13));
  const message = new TextEncoder().encode("agentvault-edge-test");
  const signature = sign(message, keys.secretKey);

  assert.throws(() => verify(signature, message, new Uint8Array(0)));
  assert.throws(() => verify(signature, message, new Uint8Array(PUBLIC_KEY_LEN - 1)));
  assert.throws(() => generateKeypair(new Uint8Array(16)), /32 bytes/);
});

test("signs and verifies empty and large (64 KB) messages", () => {
  const keys = generateKeypair(new Uint8Array(32).fill(14));
  const empty = new Uint8Array(0);
  const large = new Uint8Array(65536);
  for (let i = 0; i < large.length; i++) large[i] = i & 0xff;

  const sigEmpty = sign(empty, keys.secretKey);
  assert.equal(verify(sigEmpty, empty, keys.publicKey), true);

  const sigLarge = sign(large, keys.secretKey);
  assert.equal(verify(sigLarge, large, keys.publicKey), true);
  assert.equal(verify(sigLarge, empty, keys.publicKey), false);
});
