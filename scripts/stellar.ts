import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  inspectAuthEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { sign as mldsaSign } from "@agentvault/pqc-ml-dsa";
import { TESTNET } from "../packages/x402-gateway/src/config.ts";

export const server = new rpc.Server(TESTNET.rpcUrl);

export async function fund(publicKey: string): Promise<void> {
  const url = `${TESTNET.friendbotUrl}?addr=${encodeURIComponent(publicKey)}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await fetch(url);
    if (response.ok) return;
    const text = await response.text();
    if (text.includes("createAccountAlreadyExist") || response.status === 400) {
      // Friendbot returns 400 if the account is already funded.
      if (text.toLowerCase().includes("exist") || text.toLowerCase().includes("already")) {
        return;
      }
    }
    await sleep(1500 * (attempt + 1));
  }
  throw new Error(`Friendbot failed for ${publicKey}`);
}

export async function invokeClassic(opts: {
  source: Keypair;
  contractId: string;
  method: string;
  args?: xdr.ScVal[];
}): Promise<{ hash: string; returnValue: unknown }> {
  const account = await server.getAccount(opts.source.publicKey());
  const contract = new Contract(opts.contractId);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(opts.method, ...(opts.args ?? [])))
    .setTimeout(120)
    .build();

  const simulated = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(simulated)) {
    throw new Error(`simulate ${opts.method} failed: ${JSON.stringify(simulated)}`);
  }
  const assembled = rpc.assembleTransaction(tx, simulated).build();
  assembled.sign(opts.source);
  const sent = await server.sendTransaction(assembled);
  if (sent.status !== "PENDING") {
    throw new Error(`send ${opts.method} failed: ${sent.status} ${JSON.stringify(sent)}`);
  }
  const polled = await poll(sent.hash);
  return { hash: sent.hash, returnValue: decodeReturn(polled) };
}

export async function invokeMlDsa(opts: {
  feePayer: Keypair;
  account: string;
  secretKey: Uint8Array;
  contractId: string;
  method: string;
  args?: xdr.ScVal[];
}): Promise<{ hash: string; returnValue: unknown }> {
  const contract = new Contract(opts.contractId);
  const call = {
    contract: opts.contractId,
    function: opts.method,
    args: opts.args ?? [],
  };

  const build = async (auth?: xdr.SorobanAuthorizationEntry[]) =>
    new TransactionBuilder(await server.getAccount(opts.feePayer.publicKey()), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.invokeContractFunction(auth ? { ...call, auth } : call),
      )
      .setTimeout(120)
      .build();

  const recorded = await server.simulateTransaction(await build());
  if (!rpc.Api.isSimulationSuccess(recorded)) {
    throw new Error(`record ${opts.method} failed: ${JSON.stringify(recorded)}`);
  }

  const { sequence } = await server.getLatestLedger();
  const validUntil = sequence + 100;
  const auth = await Promise.all(
    (recorded.result?.auth ?? []).map((entry) =>
      inspectAuthEntry(entry).address !== opts.account
        ? entry
        : authorizeEntry(
            entry,
            async (_preimage, payload) => ({
              signatureScVal: xdr.ScVal.scvBytes(
                Buffer.from(mldsaSign(payload, opts.secretKey)),
              ),
            }),
            validUntil,
            Networks.TESTNET,
          ),
    ),
  );

  const signedTx = await build(auth);
  const enforced = await server.simulateTransaction(signedTx, undefined, "enforce");
  if (!rpc.Api.isSimulationSuccess(enforced)) {
    throw new Error(`enforce ${opts.method} failed: ${JSON.stringify(enforced)}`);
  }
  const assembled = rpc.assembleTransaction(signedTx, enforced).build();
  assembled.sign(opts.feePayer);
  const sent = await server.sendTransaction(assembled);
  if (sent.status !== "PENDING") {
    throw new Error(`send ${opts.method} failed: ${sent.status}`);
  }
  const polled = await poll(sent.hash);
  void contract;
  return { hash: sent.hash, returnValue: decodeReturn(polled) };
}

export async function readContract(opts: {
  source: Keypair;
  contractId: string;
  method: string;
  args?: xdr.ScVal[];
}): Promise<unknown> {
  const account = await server.getAccount(opts.source.publicKey());
  const contract = new Contract(opts.contractId);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(opts.method, ...(opts.args ?? [])))
    .setTimeout(30)
    .build();
  const simulated = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(simulated)) {
    throw new Error(`read ${opts.method} failed: ${JSON.stringify(simulated)}`);
  }
  const retval = simulated.result?.retval;
  return retval ? scValToNative(retval) : null;
}

export function scAddress(address: string): xdr.ScVal {
  return Address.fromString(address).toScVal();
}

export function scI128(value: bigint | number | string): xdr.ScVal {
  return nativeToScVal(BigInt(value), { type: "i128" });
}

export function scU64(value: bigint | number | string): xdr.ScVal {
  return nativeToScVal(BigInt(value), { type: "u64" });
}

export function scU32(value: number): xdr.ScVal {
  return nativeToScVal(value, { type: "u32" });
}

export function scBytes(bytes: Uint8Array): xdr.ScVal {
  return xdr.ScVal.scvBytes(Buffer.from(bytes));
}

export function scProof(proof: { a: Uint8Array; b: Uint8Array; c: Uint8Array }): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: nativeToScVal("a", { type: "symbol" }),
      val: scBytes(proof.a),
    }),
    new xdr.ScMapEntry({
      key: nativeToScVal("b", { type: "symbol" }),
      val: scBytes(proof.b),
    }),
    new xdr.ScMapEntry({
      key: nativeToScVal("c", { type: "symbol" }),
      val: scBytes(proof.c),
    }),
  ]);
}

export function scSymbol(value: string): xdr.ScVal {
  return nativeToScVal(value, { type: "symbol" });
}

export function scString(value: string): xdr.ScVal {
  return nativeToScVal(value, { type: "string" });
}

async function poll(hash: string) {
  for (let i = 0; i < 30; i++) {
    const result = await server.getTransaction(hash);
    if (result.status === "SUCCESS") return result;
    if (result.status === "FAILED") {
      throw new Error(`transaction ${hash} failed: ${JSON.stringify(result)}`);
    }
    await sleep(1000);
  }
  throw new Error(`transaction ${hash} timed out`);
}

function decodeReturn(result: rpc.Api.GetSuccessfulTransactionResponse): unknown {
  if (!result.returnValue) return null;
  return scValToNative(result.returnValue);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function latestAccountTx(publicKey: string): Promise<string> {
  const url = `${TESTNET.horizonUrl}/accounts/${publicKey}/transactions?order=desc&limit=1`;
  const data = (await fetch(url).then((r) => r.json())) as {
    _embedded?: { records?: { hash: string }[] };
  };
  const hash = data._embedded?.records?.[0]?.hash;
  if (!hash) {
    throw new Error(`No transactions found for ${publicKey}`);
  }
  return hash;
}

export async function ledgerTimestamp(): Promise<number> {
  const latest = await server.getLatestLedger();
  // Protocol 30 ledger close time is available via Horizon more reliably.
  const horizon = await fetch(
    `${TESTNET.horizonUrl}/ledgers?order=desc&limit=1`,
  ).then((r) => r.json()) as { _embedded: { records: { closed_at: string }[] } };
  const closed = horizon._embedded.records[0]?.closed_at;
  void latest;
  return Math.floor(new Date(closed).getTime() / 1000);
}
