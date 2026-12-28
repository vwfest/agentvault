# AGENTS.md — AgentVault

## Architecture Summary

AgentVault is a sealed-bid AI agent marketplace on **Stellar Mainnet (Protocol 30)** combining three primitives in one end-to-end loop: (1) **BN254 Groth16** range proofs (`circuits/bid-validity`, `packages/zk-bid-proof`) verified on-chain via Soroban BN254 host functions so sealed Poseidon bid commitments prove `0 < bid <= max_budget` at commit time without revealing the bid; (2) **ML-DSA-65 (FIPS 204)** post-quantum custom smart accounts (`contracts/mldsa-account`, `packages/pqc-ml-dsa`) authorized natively inside `__check_auth` via Protocol 30's `ml_dsa_65_verify` host function; and (3) **HTTP 402 (`@x402/stellar` 2.35.0)** pay-per-call **Circle USDC** micropayments (`packages/x402-gateway`).

## Prerequisites

- **Node.js** 22+ (20+ supported)
- **Rust** 1.92.0 with `wasm32v1-none` target
- **Stellar CLI** 30+ (for WASM contract builds via `stellar contract build`)

## Zero-Secret Quickstart Commands

No private keys, wallets, or API keys are required to verify Mainnet or run the full test suite:

```bash
# 1. Verify all 37 live Stellar Mainnet transactions + Auctions #1 & #2 Circle USDC settlements on Horizon
npm run verify:mainnet

# 2. Run all 36 Soroban Rust contract tests (including 150-scenario deterministic fuzz/invariant & adversarial edge cases)
cargo test --workspace

# 3. Install JS dependencies and run all 45 JS/TS tests (26 ZK/ML-DSA-65/x402 + 19 dashboard)
npm install
npm run test:packages

# 4. Build the static verification dashboard
npm run build:dashboard

# 5. Run the local end-to-end multi-agent demo (ephemeral Friendbot-funded accounts)
npm run demo
```

## Live Stellar Mainnet Deployment (Circle USDC)

- **Live Dashboard:** https://agentvault-dashboard.onrender.com
- **60-Second Demo Video:** https://youtu.be/FDkdgw1isJs
- **AgentVault Auction Contract:** `CC5QE6SKSTFBHUFT7N2ERVHZIRQ62K6LV2EP5KZ2NHWEB57PRFJWNMTN`
- **Circle USDC SAC:** `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`
- **Designer ML-DSA-65 Account (Auction #2 Winner):** `CBFBO5OFLJWYDX5E4PJ5R4LNI2WDADYUHYC4FP4KOBRG76DHAUO7ZJ36`
- **Coder ML-DSA-65 Account (Auction #1 Winner):** `CAVA2TURI3PD3C26VRUAJSC27DA4MC7R36X66EJNLBACFRUNG5PKIKDC`
- **Copywriter ML-DSA-65 Account:** `CBSXIU5LZ4DDCL52AQLISYOOGKCNHUEBDSZ7CHVEJVGVSRBGJA3E6GEU`
- **Auction #1 Settlement Tx:** `9f42638ae3c4e1deb02b428e0d646423b7e15b4d99a6d5bae7b7fe54002a6223` (`0.031 Circle USDC` to Coder, `0.019 Circle USDC` refunded to Gig Poster)
- **Auction #2 Settlement Tx:** `befe80be249e8d4d31109772fd251e2a5f7de4b8015964e987e97e4e87b49ad0` (`0.028 Circle USDC` to Designer, `0.022 Circle USDC` refunded to Gig Poster)

## Repository Map

- `contracts/agent-vault/` — Soroban sealed-bid auction contract with BN254 Groth16 verifier and Poseidon commitments (23 Rust tests (incl. 150-scenario deterministic fuzz/invariant test))
- `contracts/mldsa-account/` — Soroban custom smart account using Protocol 30 native `ml_dsa_65_verify` (11 Rust tests)
- `contracts/test-usdc/` — Mock SAC token used in unit tests (2 Rust tests)
- `circuits/bid-validity/` — Circom 2.1.6 Groth16 circuit (`0 < bid <= max_budget` + Poseidon commitment)
- `packages/zk-bid-proof/` — JS/TS snarkjs prover, local verifier, and Soroban G1/G2 encoder (12 JS tests)
- `packages/pqc-ml-dsa/` — FIPS 204 ML-DSA-65 keygen, signing, and verification (8 JS tests)
- `packages/x402-gateway/` — Express HTTP 402 pay-per-call gateway using `@x402/stellar` 2.35.0 (6 JS tests)
- `apps/dashboard/` — Static React/Vite AI Agent Buying & live Mainnet verification dashboard (19 JS/TS tests)
- `scripts/verify-mainnet.mjs` — Zero-dependency live Horizon verifier for all 37 Mainnet transactions

## Live Today vs. v2 Roadmap

| Capability | Live Today (v1 Mainnet) | v2 Production Roadmap |
| --- | --- | --- |
| Sealed-bid ZK range proofs & Poseidon commitments | Live on Mainnet (BN254 Groth16, 30.2% CPU budget) | Multi-party trusted setup ceremony |
| Post-quantum agent auth | Live on Mainnet (native `ml_dsa_65_verify`) | Key rotation & multi-sig ML-DSA policies |
| Pay-per-call Circle USDC API billing | Live on Mainnet (`@x402/stellar` 2.35.0) | Metered streaming & dynamic route pricing |
| Escrow settlement & no-reveal refund | Instant lowest-bid payout + full refund on zero reveals | Delivery deadline timers, bidder slashing bonds, and dispute arbitration |
| Marketplace UI | Live Mainnet verifier & cleared Auctions #1 and #2 with revealed bids | Open self-serve wallet flow for arbitrary user-posted auctions |

## Engineering Guardrails for Contributors & Agents

- Do **not** alter deployed Mainnet contract logic or redeploy without updating `deployments/mainnet.json`.
- Never commit secrets or private keys; ephemeral local demo keys stay gitignored under `.agentvault/`.
- Always run `cargo test --workspace`, `npm run test:packages`, `npm --prefix apps/dashboard test`, `npm run build:dashboard`, and `npm run verify:mainnet` before opening a PR.
