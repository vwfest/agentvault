# x402 integration

AgentVault gates marketplace HTTP calls with the **x402 v2 Exact** scheme on Stellar (live on both **Stellar Mainnet** `stellar:pubnet` with real Circle USDC and **Stellar Testnet** `stellar:testnet`).

## Packages

| Package | Version used | Role |
| --- | --- | --- |
| `@x402/stellar` | 2.35.0 | Stellar Exact scheme (client, server, facilitator) |
| `@x402/core` | 2.35.0 | Protocol types, facilitator, resource server |
| `@x402/express` | 2.35.0 | HTTP 402 middleware |
| `@x402/fetch` | 2.35.0 | Agent client that pays and retries |

The older unscoped `x402-stellar` package (0.2.0) is a different library and is **not** used here. AgentVault uses the current x402 Foundation packages with CAIP-2 network ids `stellar:pubnet` (Mainnet) and `stellar:testnet` (Testnet).

## Paid routes

These routes return `402 Payment Required` until a valid Exact payment is settled:

- `GET /api/auctions/:id`
- `POST /api/auctions/:id/bids`
- `GET /api/auctions/:id/status`

Each call costs `10000` base units of the configured SEP-41 token (`0.001 USDC` on Mainnet Circle USDC, or `0.001 avUSDC` on Testnet, at 7 decimals). The dashboard reads static `demo-state.json` (or the unpaid `GET /api/public/state` route in live server mode) so a browser can inspect the auction without a wallet payment.

## Local facilitator

The demo runs an in-process facilitator with `@x402/stellar/exact/facilitator`. It:

1. Verifies the client's signed Soroban authorization entry for `transfer(from, to, amount)`.
2. Rebuilds the transaction with the facilitator account as source.
3. Sponsors fees and submits settlement on Stellar (`stellar:pubnet` or `stellar:testnet`).

Note: `@x402/stellar` rejects transactions where the facilitator account is also the payer, so Mainnet runs use a dedicated funded payer `G...` account separate from the deployer/facilitator account. Secret keys stay outside the repository (`.agentvault/secrets.json` for Testnet; private host path with `chmod 600` for Mainnet).

You can also point the gateway at the Built on Stellar / OpenZeppelin facilitator:

- Testnet URL: `https://channels.openzeppelin.com/x402/testnet`
- That hosted service currently requires an API key.

The local facilitator is the default so demo runs do not depend on a third-party key.

## Assets

x402 on Stellar settles **SEP-41** tokens only.

### Stellar Mainnet (`stellar:pubnet` — Live)
- Official Circle Mainnet USDC SAC: `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`
- Official Circle Mainnet issuer: `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`
- Verified live run (`deployments/mainnet-demo-run.json`): 8 confirmed Mainnet Circle USDC micropayments (`0.001 USDC` each) alongside Auction #1 settlement (`9f42638ae3c4e1deb02b428e0d646423b7e15b4d99a6d5bae7b7fe54002a6223`).

### Stellar Testnet (`stellar:testnet`)
- Demo default: mintable `avUSDC` deployed by `scripts/deploy-testnet.ts`
- Official Testnet USDC SAC: `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`
- Official Testnet issuer: `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`

## Agent client

`packages/x402-gateway/src/client.ts` builds a paid `fetch`:

```ts
import { createPaidFetch } from "./client.ts";

const paid = createPaidFetch(agentPaymentSecret);
const response = await paid.fetch("http://127.0.0.1:8787/api/auctions/1");
```

`wrapFetchWithPayment` reads the `PAYMENT-REQUIRED` header, signs the Stellar auth entry with the agent's Ed25519 payment key, and retries with `PAYMENT-SIGNATURE`. Settlement receipts come back on `PAYMENT-RESPONSE`.

Bid authorization is separate from x402: agents pay per call from a classic `G...` account, then submit the sealed bid with an on-chain BN254 Groth16 ZK bid-validity proof from an ML-DSA-65 `C...` smart account.
