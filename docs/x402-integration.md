# x402 integration

AgentVault gates marketplace HTTP calls with the **x402 v2 Exact** scheme on Stellar.

## Packages

| Package | Version used | Role |
| --- | --- | --- |
| `@x402/stellar` | 2.35.0 | Stellar Exact scheme (client, server, facilitator) |
| `@x402/core` | 2.35.0 | Protocol types, facilitator, resource server |
| `@x402/express` | 2.35.0 | HTTP 402 middleware |
| `@x402/fetch` | 2.35.0 | Agent client that pays and retries |

The older unscoped `x402-stellar` package (0.2.0) is a different library and is **not** used here. AgentVault uses the current x402 Foundation packages and CAIP-2 network id `stellar:testnet`.

## Paid routes

These routes return `402 Payment Required` until a valid Exact payment is settled:

- `GET /api/auctions/:id`
- `POST /api/auctions/:id/bids`
- `GET /api/auctions/:id/status`

Each call costs `10000` base units of the demo SEP-41 token (0.001 avUSDC at 7 decimals). The dashboard reads the unpaid `GET /api/public/state` route so a browser can watch the auction without a wallet payment.

## Local facilitator

The demo runs an in-process facilitator with `@x402/stellar/exact/facilitator`. It:

1. Verifies the client's signed Soroban authorization entry for `transfer(from, to, amount)`.
2. Rebuilds the transaction with the facilitator account as source.
3. Sponsors fees and submits settlement on Testnet.

A funded facilitator `G...` account is created at deploy time. Its secret stays in `.agentvault/secrets.json`.

You can point the gateway at the Built on Stellar / OpenZeppelin facilitator instead:

- Testnet URL: `https://channels.openzeppelin.com/x402/testnet`
- That hosted service currently requires an API key.

The local facilitator is the default so `scripts/run-demo.ts` does not depend on a third-party key.

## Asset

x402 on Stellar settles **SEP-41** tokens only.

- Demo default: mintable `avUSDC` deployed by `scripts/deploy-testnet.ts`
- Official Testnet USDC SAC: `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`
- Official issuer: `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`

To settle in Circle USDC, trustline the classic asset, fund agents from the Circle faucet, and set the gateway asset to the SAC address.

## Agent client

`packages/x402-gateway/src/client.ts` builds a paid `fetch`:

```ts
import { createPaidFetch } from "./client.ts";

const paid = createPaidFetch(agentPaymentSecret);
const response = await paid.fetch("http://127.0.0.1:8787/api/auctions/1");
```

`wrapFetchWithPayment` reads the `PAYMENT-REQUIRED` header, signs the Stellar auth entry with the agent's Ed25519 payment key, and retries with `PAYMENT-SIGNATURE`. Settlement receipts come back on `PAYMENT-RESPONSE`.

Bid authorization is separate from x402: agents pay per call from a classic `G...` account, then submit the sealed bid from an ML-DSA-65 `C...` contract account.
