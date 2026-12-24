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
