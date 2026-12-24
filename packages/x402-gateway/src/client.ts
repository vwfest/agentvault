import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import { TESTNET } from "./config.ts";

export function createPaidFetch(paymentSecret: string) {
  const signer = createEd25519Signer(paymentSecret, TESTNET.network);
  const client = new x402Client()
    .register(
      "stellar:*",
      new ExactStellarScheme(signer, {
        url: TESTNET.rpcUrl,
        horizonUrl: TESTNET.horizonUrl,
      }),
    )
    // Demo avUSDC is a custom SEP-41 token, not the default Circle USDC SAC.
    .setSpendControls({ allowedAssets: true });
  return {
    address: signer.address,
    fetch: wrapFetchWithPayment(fetch, client),
  };
}

export async function paidJson<T>(
  paidFetch: typeof fetch,
  url: string,
  init?: RequestInit,
): Promise<{ status: number; body: T; paymentResponse: string | null }> {
  const response = await paidFetch(url, init);
  const header =
    response.headers.get("PAYMENT-RESPONSE") ??
    response.headers.get("payment-response");
  let paymentResponse = header;
  if (header) {
    try {
      const decoded = decodePaymentResponseHeader(header) as { transaction?: string };
      paymentResponse = decoded.transaction ?? header;
    } catch {
      paymentResponse = header;
    }
  }
  const body = (await response.json()) as T;
  return { status: response.status, body, paymentResponse };
}
