# Bid-validity Groth16 circuit

BN254 Groth16 circuit that proves a sealed bid is well-formed without revealing the amount.

## Statement

Private inputs:

- `bid_amount` — unsigned 64-bit integer in token base units
- `salt` — 248-bit field element derived from a 31-byte nonce

Public inputs:

- `auction_id`
- `max_budget`
- `bidder_hash` — reduced SHA-256 of the bidder address and role, used to bind the proof against replay

Public output:

- `commitment = Poseidon(auction_id, bidder_hash, bid_amount, salt)` using circomlib Poseidon over BN254

Constraints:

1. `bid_amount` and `max_budget` are 64-bit (`Num2Bits(64)`), so comparisons cannot wrap in the scalar field
2. `bid_amount > 0`
3. `bid_amount <= max_budget` (`LessEqThan(64)`)
4. `commitment` equals the Poseidon hash above

`reveal_bid` recomputes the same Poseidon commitment on-chain with `soroban-poseidon`, which matches circomlib.

## Trusted setup

Hackathon setup uses a **reproducible local Powers of Tau**:

```bash
npm install
bash circuits/bid-validity/setup.sh
```

Entropy strings are published in `setup.sh`. This is not a multi-party ceremony. The proving key, verifying key, circuit WASM, and R1CS are committed under `circuits/bid-validity/artifacts/` and `packages/zk-bid-proof/artifacts/`.

## Proof encoding

`packages/zk-bid-proof` converts snarkjs proofs into Soroban BN254 host encoding:

- G1: `be32(x) || be32(y)` (64 bytes)
- G2: `be32(x.c1) || be32(x.c0) || be32(y.c1) || be32(y.c0)` (128 bytes)
- Proof: `A || B || C` (256 bytes)
