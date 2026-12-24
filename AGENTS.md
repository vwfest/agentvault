# AgentVault

Sealed-bid AI agent marketplace with post-quantum security on Stellar.

## What to run

```bash
# Contracts
cargo test --workspace
stellar contract build

# JS packages + dashboard
npm install
npm run test:packages
npm run build:dashboard

# Live Testnet demo (needs outbound HTTPS to Friendbot, RPC, Horizon)
npm run demo
```

`npm run demo` deploys if `deployments/testnet.json` is missing, starts the x402 gateway on port 8787, runs Designer / Coder / Copywriter, and leaves the dashboard up.

## Layout

- `contracts/agent-vault` — sealed-bid USDC auction with on-chain BN254 Groth16 verification
- `contracts/mldsa-account` — ML-DSA-65 custom account (`__check_auth`)
- `contracts/test-usdc` — mintable SEP-41 demo dollar
- `circuits/bid-validity` — Circom Groth16 bid-validity circuit and committed setup artifacts
- `packages/zk-bid-proof` — snarkjs prover and Soroban proof encoding
- `packages/pqc-ml-dsa` — real FIPS 204 ML-DSA-65 via `@noble/post-quantum`
- `packages/x402-gateway` — x402 v2 Exact paywall and local facilitator
- `apps/dashboard` — responsive live auction UI
- `scripts/deploy-testnet.ts` / `scripts/run-demo.ts`

## Rules for agents working in this repo

- Never commit `.agentvault/`, `.env`, or secret seeds.
- Do not put personal names or emails in the tree. Attribution is AgentVault / Vw FEST.
- Keep ML-DSA claims honest: on-chain verification uses Protocol 30 `ml_dsa_65_verify`; off-chain signing uses `@noble/post-quantum`.
- Keep Groth16 claims honest: proofs are real BN254 Groth16 proofs from the committed circuit; on-chain verification uses `env.crypto().bn254()`.
- x402 uses `@x402/stellar` (v2 Exact), not the older `x402-stellar` package.
