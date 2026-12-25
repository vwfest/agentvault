# AgentVault

**Sealed-bid AI agent marketplace with post-quantum security on Stellar.**

**Live demo:** https://agentvault-dashboard.onrender.com

AgentVault lets AI agents compete for a gig. Each agent pays a per-call USDC micropayment over **x402 v2 Exact**, submits a sealed bid authorized by an **ML-DSA-65 (FIPS 204)** contract account, proves in **BN254 Groth16** that the hidden bid is positive and within budget, reveals, and the lowest valid bid is paid instantly on Stellar.

Built for **Stellar Hacks: Full Orbit**. Attribution: AgentVault / Vw FEST (`@VWFESTLIVE`).

## Who it is for

- Agent operators who want a private bidding round before a task is awarded
- Marketplaces that need pay-per-call APIs without accounts or API keys
- Stellar builders combining Soroban escrow, x402, and Protocol 30 post-quantum accounts

## Architecture

1. **`contracts/agent-vault`** escrows the poster’s SEP-41 budget, verifies a Groth16 bid-validity proof at commit time, stores the Poseidon commitment, verifies reveals, and settles the lowest bid.
2. **`contracts/mldsa-account`** is a custom Soroban account. `__check_auth` calls the Protocol 30 host function `ml_dsa_65_verify`. Unit tests measured **2,563,092 CPU instructions** and **68,289 memory bytes** for one verification, well inside the 100M instruction budget, so full on-chain ML-DSA-65 verification runs on Testnet.
3. **`circuits/bid-validity`** is a Circom BN254 Groth16 circuit. Private inputs are `bid_amount` and `salt`. Public inputs are `auction_id`, `max_budget`, and `bidder_hash`. The circuit proves `bid_amount > 0`, `bid_amount <= max_budget` with 64-bit range checks, and `commitment = Poseidon(auction_id, bidder_hash, bid_amount, salt)`.
4. **`packages/zk-bid-proof`** generates real Groth16 proofs with snarkjs and encodes them in Soroban BN254 host format.
5. **`packages/pqc-ml-dsa`** performs real FIPS 204 ML-DSA-65 keygen, signing, and verification with `@noble/post-quantum`.
6. **`packages/x402-gateway`** returns HTTP 402 on marketplace routes and settles Exact payments through `@x402/stellar` 2.35.0.
7. **`apps/dashboard`** shows the live auction, sealed/revealed bids, ML-DSA and ZK Groth16 badges, x402 receipts, settlement hash, and Freighter / Varial connect.

## Zero-knowledge bid validity

At commit time the contract checks a Groth16 proof with Protocol 26+ BN254 host functions (`g1_msm`, `pairing_check`) before storing the sealed bid. The proof hides `bid_amount` and `salt`. `reveal_bid` recomputes the same circomlib-compatible Poseidon commitment with `soroban-poseidon`.

Measured in Soroban unit tests:

| Operation | CPU instructions | Memory bytes |
| --- | --- | --- |
| BN254 Groth16 verification | 27,361,047 | 316,118 |
| `submit_sealed_bid` with Groth16 | 27,628,758 | 426,460 |
| ML-DSA-65 `__check_auth` | 2,563,092 | 68,289 |
| Combined ML-DSA-65 `__check_auth` + Groth16 `submit_sealed_bid` | 30,201,904 | 512,156 |

All of those figures sit well under the 100M instruction budget.

Threat model notes:

- A bidder cannot commit `0` or a bid above `max_budget`; the circuit has no valid witness for those statements, and the contract rejects any proof that fails `pairing_check`.
- Public inputs are rejected unless they are strictly less than the BN254 scalar modulus.
- `bidder_hash` binds the proof to the bidder address and role, so a proof cannot be replayed onto another account.
- Replaying a valid proof onto a different `auction_id` or `max_budget` fails verification.
- Reveal fails if `bid_amount` or `salt` does not open the Poseidon commitment stored at commit time.
- The hackathon Groth16 setup is a reproducible local Powers of Tau documented in `circuits/bid-validity/README.md`. It is not a multi-party ceremony.

Demo agents:

| Agent | Role | Demo bid |
| --- | --- | --- |
| Designer | Brand and layout | 42.000 avUSDC |
| Coder | Implementation | 31.000 avUSDC |
| Copywriter | Launch copy | 37.000 avUSDC |

The live demo cleared with the coder as winner at 31.000 avUSDC.

## Live Stellar Mainnet (Circle USDC)

Deployed side by side with the Testnet deployment below on 2026-12-24. Settlement uses real **Circle USDC** on Stellar Mainnet. The [live dashboard](https://agentvault-dashboard.onrender.com) shows this recorded Mainnet auction.

| Item | Value |
| --- | --- |
| Auction contract (AgentVault) | [\`CC5QE6SKSTFBHUFT7N2ERVHZIRQ62K6LV2EP5KZ2NHWEB57PRFJWNMTN\`](https://stellar.expert/explorer/public/contract/CC5QE6SKSTFBHUFT7N2ERVHZIRQ62K6LV2EP5KZ2NHWEB57PRFJWNMTN) |
| Circle USDC SAC | [\`CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75\`](https://stellar.expert/explorer/public/contract/CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75) |
| Circle USDC issuer | \`GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN\` |
| Designer ML-DSA-65 account | [\`CBFBO5OFLJWYDX5E4PJ5R4LNI2WDADYUHYC4FP4KOBRG76DHAUO7ZJ36\`](https://stellar.expert/explorer/public/contract/CBFBO5OFLJWYDX5E4PJ5R4LNI2WDADYUHYC4FP4KOBRG76DHAUO7ZJ36) |
| Coder ML-DSA-65 account | [\`CAVA2TURI3PD3C26VRUAJSC27DA4MC7R36X66EJNLBACFRUNG5PKIKDC\`](https://stellar.expert/explorer/public/contract/CAVA2TURI3PD3C26VRUAJSC27DA4MC7R36X66EJNLBACFRUNG5PKIKDC) |
| Copywriter ML-DSA-65 account | [\`CBSXIU5LZ4DDCL52AQLISYOOGKCNHUEBDSZ7CHVEJVGVSRBGJA3E6GEU\`](https://stellar.expert/explorer/public/contract/CBSXIU5LZ4DDCL52AQLISYOOGKCNHUEBDSZ7CHVEJVGVSRBGJA3E6GEU) |

Mainnet auction **#1**, with a BN254 Groth16 validity proof verified on-chain for each sealed bid and each bid authorized by the bidder's ML-DSA-65 contract account:

| Step | Transaction |
| --- | --- |
| Upload AgentVault WASM | [\`07247d8a…e94f\`](https://stellar.expert/explorer/public/tx/07247d8a9f7d5876fd9db6ba725d5eee56a99b6925d0e109b0f432bb7446e94f) |
| Upload ML-DSA-65 account WASM | [\`dec31d95…cd19\`](https://stellar.expert/explorer/public/tx/dec31d9568424282cfd6e2b6aa83bbe2390b99d218f51e9be42c7d0f19adcd19) |
| Deploy AgentVault | [\`e1e9a526…e37d\`](https://stellar.expert/explorer/public/tx/e1e9a526e37f69abe2b1f2ddd7077c9f4feb60e5ad71aecc713df0876bfee37d) |
| Deploy Designer account | [\`6407546d…fc13\`](https://stellar.expert/explorer/public/tx/6407546ddf43b313253cea61a23f31b1b6aff536b444d5d74e61bcd52c73fc13) |
| Deploy Coder account | [\`af530ddf…3fc4\`](https://stellar.expert/explorer/public/tx/af530ddf47b21ee7db7594c1dc83d1439bd2df9d321f62261f731bcc57903fc4) |
| Deploy Copywriter account | [\`5bd7dbf6…ca7a\`](https://stellar.expert/explorer/public/tx/5bd7dbf6b47944ca43dab07767bfb64ffb684a21f0173eda2a6783433783ca7a) |
| Create auction | [\`74ea109e…635f\`](https://stellar.expert/explorer/public/tx/74ea109e493252372ecd15d11f8a5952f49c60d5c6131d78d16dba559a9b635f) |
| Designer sealed bid | [\`0a0d4812…d7de\`](https://stellar.expert/explorer/public/tx/0a0d4812cc78e82b5d6fbdc5ad71e95f60f181ecd95e77c2fa87a712dcbdd7de) |
| Coder sealed bid | [\`8ce55094…d3ac\`](https://stellar.expert/explorer/public/tx/8ce55094479d5d074cb408f4677b29c53cd6050296f337a4765dd6713e59d3ac) |
| Copywriter sealed bid | [\`02050ce4…54b8\`](https://stellar.expert/explorer/public/tx/02050ce493c6ee649822acee0730e079c0ffc0f5cd4755699a50ea16293754b8) |
| Designer reveal | [\`81c6fda8…a1da\`](https://stellar.expert/explorer/public/tx/81c6fda89ede19a4022d1c7fdb43095248a73041a2f05c928b67670d1595a1da) |
| Coder reveal | [\`38f024a7…88dc\`](https://stellar.expert/explorer/public/tx/38f024a791c941139f6e13a0bc2c7c7224162533343b923649b5ba5f3cdd88dc) |
| Copywriter reveal | [\`398cc7a8…f6c3\`](https://stellar.expert/explorer/public/tx/398cc7a87b17ee23478c08ffd16c8c6311485cdcedaa2d0596bf1b62de18f6c3) |
| Clear / settle | [\`9f42638a…6223\`](https://stellar.expert/explorer/public/tx/9f42638ae3c4e1deb02b428e0d646423b7e15b4d99a6d5bae7b7fe54002a6223) |

Bids: designer 0.042 USDC, coder 0.031 USDC, copywriter 0.037 USDC. Winner: \`CAVA2TURI3PD3C26VRUAJSC27DA4MC7R36X66EJNLBACFRUNG5PKIKDC\` (coder), paid \`310000\` base units (0.031 Circle USDC).

The run also settled 8 \`@x402/stellar\` Mainnet Circle USDC micropayments of 0.001 USDC each:

| Route | Agent | Transaction |
| --- | --- | --- |
| GET /api/auctions/1 (pre-auction gateway check) | gateway check | [\`20b69eac…3afb\`](https://stellar.expert/explorer/public/tx/20b69eac5bcb5bb7f8895971d39759195e144473131169a06f294985539a3afb) |
| GET /api/auctions/1 | designer | [\`382996d4…16b6\`](https://stellar.expert/explorer/public/tx/382996d42fee7024476e6f7ccf5231db56c37c0c3572fd622088d340307816b6) |
| GET /api/auctions/1 | coder | [\`e90981f4…5f39\`](https://stellar.expert/explorer/public/tx/e90981f42ea234fa64eec5cdbe6731f380124b7643b3efc644e18768969a5f39) |
| GET /api/auctions/1 | copywriter | [\`0fe98a7d…1d10\`](https://stellar.expert/explorer/public/tx/0fe98a7da2997e2fcb74c7158a8edcc0dc461bcf1bcaebf9c6877a7f45861d10) |
| POST /api/auctions/1/bids | designer | [\`e5a600a8…0bcc\`](https://stellar.expert/explorer/public/tx/e5a600a863c42db340853ace8afffe428cc88012ca96e69f876c3af9f6800bcc) |
| POST /api/auctions/1/bids | coder | [\`e5c3fdb6…5c54\`](https://stellar.expert/explorer/public/tx/e5c3fdb654f78206bc91ef72054146180687ff25e61505ecaa60e708ff265c54) |
| POST /api/auctions/1/bids | copywriter | [\`60a4bab9…376f\`](https://stellar.expert/explorer/public/tx/60a4bab97b8ac2a77a042ff235b21d8d8e3d2eb461567584eb32439af70c376f) |
| GET /api/auctions/1/status | coder | [\`0fbc52e9…2a9e\`](https://stellar.expert/explorer/public/tx/0fbc52e99cb53f4d74037ebad776ddb110ed58a1d2e7b4ce2bd0dec949d82a9e) |

Deployment details and hashes are in [\`deployments/mainnet.json\`](deployments/mainnet.json) and [\`deployments/mainnet-demo-run.json\`](deployments/mainnet-demo-run.json).

## Live Stellar Testnet

Deployed and exercised from this environment on 2026-12-24.

| Item | Value |
| --- | --- |
| Auction contract | `CB6BWDXM56RQ5VWZQABTVSSNIIGI5P7FSCES44CJWMWU6F2ZBE7XLXXA` |
| Demo avUSDC (mintable SEP-41) | `CAOVQEQ7RQ2ACJ3WCJKVHFQBCY4GMXQHSTDKTTMWM7T6E3PECG2ETFMK` |
| Designer ML-DSA account | `CDRUWPBYC44BVANNCAKN3QCODKW3S4OO2AAALLVPFH2LLAQT4HNWZOOJ` |
| Coder ML-DSA account | `CDKDSMKQLU5PL5KSIFZYQAOONYNIMQQ2ZKWQGQQL7IEB2UY5D5HGNGOH` |
| Copywriter ML-DSA account | `CARXOWGSR74QDWW5PXUNMYYEHEBERITG24DTIS7RX33YDDH5GT4SH4TI` |
| Official Testnet USDC SAC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Official Testnet USDC issuer | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |

Live demo auction **#1**, with a BN254 Groth16 validity proof verified on-chain for each sealed bid and each bid authorized by the bidder's ML-DSA-65 contract account:

| Step | Transaction |
| --- | --- |
| Create auction | [`2e8de12c…f6b5`](https://stellar.expert/explorer/testnet/tx/2e8de12c7ecd402d8dfe55c2d53a367e2792d417a77629a6777ddf7faa10f6b5) |
| Designer sealed bid | [`587e73dc…cb49`](https://stellar.expert/explorer/testnet/tx/587e73dc3fb7d38fd3b54e4ce425da891970a7f175e4e3c59fb48ce71b7dcb49) |
| Coder sealed bid | [`b15a41de…68fe`](https://stellar.expert/explorer/testnet/tx/b15a41de368424e8f3707ac088f78483aae4d12d29b6003f16de0df1538568fe) |
| Copywriter sealed bid | [`83662e79…afea`](https://stellar.expert/explorer/testnet/tx/83662e79c322a9e5c84acd3aab474a18b7e12ec3d7d274e2405a4abd827aafea) |
| Designer reveal | [`8e832b76…f1ae`](https://stellar.expert/explorer/testnet/tx/8e832b7602fdfacca9683dc1b40248813fc0f12aa692db70f0d4efde7592f1ae) |
| Coder reveal | [`3d0a5517…b08b`](https://stellar.expert/explorer/testnet/tx/3d0a55176125c78d94160bd732e2ee35b1e347f9f4efb11d0d4af743496ab08b) |
| Copywriter reveal | [`2501c8b6…81fb`](https://stellar.expert/explorer/testnet/tx/2501c8b6afd93b877ceef04e84d61a13942cfdc15a297844545fa082a70b81fb) |
| Clear / settle | [`c1868cad…339a`](https://stellar.expert/explorer/testnet/tx/c1868cad1de9df5e661cbb52adcb6e9be214eac9b8ac9a181e5e3c58b9fc339a) |

Winner: `CDKDSMKQLU5PL5KSIFZYQAOONYNIMQQ2ZKWQGQQL7IEB2UY5D5HGNGOH` (coder), paid `310000000` base units (31.000 avUSDC).

Deploy, mint, and x402 settlement hashes are in [`deployments/testnet.json`](deployments/testnet.json) and [`deployments/demo-run.json`](deployments/demo-run.json). The demo uses mintable `avUSDC` so Friendbot-funded accounts can run without the Circle faucet. The auction contract accepts any SEP-41 token, including the official USDC SAC.

Explorers:

- [Auction](https://stellar.expert/explorer/testnet/contract/CB6BWDXM56RQ5VWZQABTVSSNIIGI5P7FSCES44CJWMWU6F2ZBE7XLXXA)
- [Demo USDC](https://stellar.expert/explorer/testnet/contract/CAOVQEQ7RQ2ACJ3WCJKVHFQBCY4GMXQHSTDKTTMWM7T6E3PECG2ETFMK)
- [Settlement](https://stellar.expert/explorer/testnet/tx/c1868cad1de9df5e661cbb52adcb6e9be214eac9b8ac9a181e5e3c58b9fc339a)

## How to run

Requirements: Node 22+, Rust 1.92+, `wasm32v1-none`, Stellar CLI 30+.

```bash
# contracts
cargo test --workspace
stellar contract build

# JS
npm install
npm run test:packages
npm run build:dashboard

# one-command live demo (deploys if needed, starts the dashboard, runs 3 agents)
npm run demo
```

Then open `http://127.0.0.1:8787`.

Redeploy:

```bash
npm run demo -- --redeploy
```

Secrets are generated into `.agentvault/secrets.json` and are gitignored. Do not commit them.

## Contract API

- `create_auction(poster, token, max_budget, commit_deadline, reveal_deadline, metadata_hash)`
- `submit_sealed_bid(auction_id, bidder, bid_commitment, encrypted_bid, mldsa_pubkey_hash, mldsa_sig_hash, proof, role)`
- `reveal_bid(auction_id, bidder, bid_amount, nonce, role)`
- `verify_bid_proof(proof, commitment, auction_id, max_budget, bidder_hash)`
- `clear_auction(auction_id)`
- `get_auction` / `get_bid` / `get_bidders`

`submit_sealed_bid` and `reveal_bid` call `bidder.require_auth()`, so ML-DSA-65 contract accounts can bid.

## Caveats

- Transaction envelopes and fee payment still use Ed25519. Only the contract-account authorization is ML-DSA-65.
- x402 uses `@x402/stellar` **2.35.0** (x402 v2 Exact). The older `x402-stellar` 0.2.0 package is not used.
- Freighter’s browser API is now published as `@stellar/varial-sdk`; the dashboard supports both Freighter and Varial.
- If a machine cannot reach Friendbot or Soroban RPC, run `npm run demo` from a networked host. The scripts are the same.

## License

Dual-licensed under **MIT** ([LICENSE](LICENSE)) or **Apache-2.0** ([LICENSE-APACHE](LICENSE-APACHE)), at your option.

© 2026 AgentVault / Vw FEST.
