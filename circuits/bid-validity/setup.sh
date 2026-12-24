#!/usr/bin/env bash
# Reproducible Groth16 setup for the AgentVault bid-validity circuit.
# Hackathon ceremony: local Powers of Tau with a published entropy string.
# This is not a multi-party ceremony. Production would replace the zkey.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CIRCUIT_DIR="$ROOT/circuits/bid-validity"
BUILD="$CIRCUIT_DIR/build"
ART="$CIRCUIT_DIR/artifacts"
PKG_ART="$ROOT/packages/zk-bid-proof/artifacts"
CIRCOMLIB="$ROOT/node_modules/circomlib/circuits"

mkdir -p "$BUILD" "$ART" "$PKG_ART"

if ! command -v circom >/dev/null 2>&1; then
  echo "circom is required on PATH" >&2
  exit 1
fi

echo "Compiling bid_validity.circom…"
circom "$CIRCUIT_DIR/bid_validity.circom" \
  --r1cs --wasm --sym --c \
  -l "$ROOT/node_modules" \
  -o "$BUILD"

echo "Powers of Tau (bn128, 2^12)…"
npx snarkjs powersoftau new bn128 12 "$BUILD/pot12_0000.ptau" -v
npx snarkjs powersoftau contribute "$BUILD/pot12_0000.ptau" "$BUILD/pot12_0001.ptau" \
  --name="AgentVault Vw FEST" \
  -e="agentvault-vwfest-bid-validity-pot-2026" \
  -v
npx snarkjs powersoftau prepare phase2 "$BUILD/pot12_0001.ptau" "$BUILD/pot12_final.ptau" -v

echo "Groth16 circuit-specific setup…"
npx snarkjs groth16 setup "$BUILD/bid_validity.r1cs" "$BUILD/pot12_final.ptau" "$BUILD/bid_validity_0000.zkey"
npx snarkjs zkey contribute "$BUILD/bid_validity_0000.zkey" "$BUILD/bid_validity_0001.zkey" \
  --name="AgentVault Vw FEST phase2" \
  -e="agentvault-vwfest-bid-validity-zkey-2026" \
  -v
npx snarkjs zkey export verificationkey "$BUILD/bid_validity_0001.zkey" "$ART/verification_key.json"

cp "$BUILD/bid_validity_js/bid_validity.wasm" "$ART/bid_validity.wasm"
cp "$BUILD/bid_validity_0001.zkey" "$ART/bid_validity.zkey"
cp "$BUILD/bid_validity.r1cs" "$ART/bid_validity.r1cs"
cp "$ART/verification_key.json" "$PKG_ART/verification_key.json"
cp "$ART/bid_validity.wasm" "$PKG_ART/bid_validity.wasm"
cp "$ART/bid_validity.zkey" "$PKG_ART/bid_validity.zkey"

echo "Wrote artifacts to $ART and $PKG_ART"
npx snarkjs r1cs info "$BUILD/bid_validity.r1cs"
