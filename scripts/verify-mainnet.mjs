#!/usr/bin/env node
/**
 * Zero-config live Stellar Mainnet verifier for AgentVault.
 * Queries https://horizon.stellar.org (read-only, no wallet or secrets needed)
 * to verify all 22 documented Mainnet transactions and the Auction #1 Circle USDC
 * settlement operations and effects.
 *
 * Usage: npm run verify:mainnet
 */

const HORIZON = process.env.STELLAR_HORIZON_URL ?? "https://horizon.stellar.org";
const SETTLEMENT_TX = "9f42638ae3c4e1deb02b428e0d646423b7e15b4d99a6d5bae7b7fe54002a6223";
const USDC_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const POSTER_ACCOUNT = "GDNUN3KME7QF65GXOERSJUQQSVOU7R2YI5C7QZCE4MLSXV4ZFGQJ2PYN";

const DEPLOYMENT_AND_AUCTION_TXS = [
  { group: "deploy", label: "Upload AgentVault WASM", hash: "07247d8a9f7d5876fd9db6ba725d5eee56a99b6925d0e109b0f432bb7446e94f" },
  { group: "deploy", label: "Upload ML-DSA-65 account WASM", hash: "dec31d9568424282cfd6e2b6aa83bbe2390b99d218f51e9be42c7d0f19adcd19" },
  { group: "deploy", label: "Deploy AgentVault contract", hash: "e1e9a526e37f69abe2b1f2ddd7077c9f4feb60e5ad71aecc713df0876bfee37d" },
  { group: "deploy", label: "Deploy Designer ML-DSA-65 account", hash: "6407546ddf43b313253cea61a23f31b1b6aff536b444d5d74e61bcd52c73fc13" },
  { group: "deploy", label: "Deploy Coder ML-DSA-65 account", hash: "af530ddf47b21ee7db7594c1dc83d1439bd2df9d321f62261f731bcc57903fc4" },
  { group: "deploy", label: "Deploy Copywriter ML-DSA-65 account", hash: "5bd7dbf6b47944ca43dab07767bfb64ffb684a21f0173eda2a6783433783ca7a" },
  { group: "auction", label: "Create Auction #1 (0.05 USDC escrow)", hash: "74ea109e493252372ecd15d11f8a5952f49c60d5c6131d78d16dba559a9b635f" },
  { group: "auction", label: "Designer sealed bid (Groth16 + ML-DSA)", hash: "0a0d4812cc78e82b5d6fbdc5ad71e95f60f181ecd95e77c2fa87a712dcbdd7de" },
  { group: "auction", label: "Coder sealed bid (Groth16 + ML-DSA)", hash: "8ce55094479d5d074cb408f4677b29c53cd6050296f337a4765dd6713e59d3ac" },
  { group: "auction", label: "Copywriter sealed bid (Groth16 + ML-DSA)", hash: "02050ce493c6ee649822acee0730e079c0ffc0f5cd4755699a50ea16293754b8" },
  { group: "auction", label: "Designer reveal (0.042 USDC)", hash: "81c6fda89ede19a4022d1c7fdb43095248a73041a2f05c928b67670d1595a1da" },
  { group: "auction", label: "Coder reveal (0.031 USDC)", hash: "38f024a791c941139f6e13a0bc2c7c7224162533343b923649b5ba5f3cdd88dc" },
  { group: "auction", label: "Copywriter reveal (0.037 USDC)", hash: "398cc7a87b17ee23478c08ffd16c8c6311485cdcedaa2d0596bf1b62de18f6c3" },
  { group: "auction", label: "Clear / settle Auction #1 (0.031 USDC)", hash: SETTLEMENT_TX },
];

const X402_PAYMENT_TXS = [
  { group: "x402", label: "x402 GET /api/auctions/1 (gateway check)", hash: "20b69eac5bcb5bb7f8895971d39759195e144473131169a06f294985539a3afb" },
  { group: "x402", label: "x402 GET /api/auctions/1 (designer)", hash: "382996d42fee7024476e6f7ccf5231db56c37c0c3572fd622088d340307816b6" },
  { group: "x402", label: "x402 GET /api/auctions/1 (coder)", hash: "e90981f42ea234fa64eec5cdbe6731f380124b7643b3efc644e18768969a5f39" },
  { group: "x402", label: "x402 GET /api/auctions/1 (copywriter)", hash: "0fe98a7da2997e2fcb74c7158a8edcc0dc461bcf1bcaebf9c6877a7f45861d10" },
  { group: "x402", label: "x402 POST /api/auctions/1/bids (designer)", hash: "e5a600a863c42db340853ace8afffe428cc88012ca96e69f876c3af9f6800bcc" },
  { group: "x402", label: "x402 POST /api/auctions/1/bids (coder)", hash: "e5c3fdb654f78206bc91ef72054146180687ff25e61505ecaa60e708ff265c54" },
  { group: "x402", label: "x402 POST /api/auctions/1/bids (copywriter)", hash: "60a4bab97b8ac2a77a042ff235b21d8d8e3d2eb461567584eb32439af70c376f" },
  { group: "x402", label: "x402 GET /api/auctions/1/status (coder)", hash: "0fbc52e99cb53f4d74037ebad776ddb110ed58a1d2e7b4ce2bd0dec949d82a9e" },
];

const ALL_TXS = [...DEPLOYMENT_AND_AUCTION_TXS, ...X402_PAYMENT_TXS];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url, retries = 3) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(url, {
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
      if (res.status === 429 && attempt < retries) {
        await sleep(500 * attempt);
        continue;
      }
      if (!res.ok) {
        return { ok: false, status: res.status, error: `HTTP ${res.status}` };
      }
      const data = await res.json();
      return { ok: true, status: res.status, data };
    } catch (err) {
      if (attempt < retries) {
        await sleep(400 * attempt);
        continue;
      }
      return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, status: 0, error: "max retries exceeded" };
}

async function verifyTx(entry) {
  const res = await fetchJson(`${HORIZON}/transactions/${entry.hash}`);
  if (!res.ok) {
    return { ...entry, verified: false, error: res.error };
  }
  const tx = res.data;
  const verified = tx.successful === true && tx.hash === entry.hash;
  return {
    ...entry,
    verified,
    ledger: tx.ledger,
    createdAt: tx.created_at,
    opCount: tx.operation_count,
    error: verified ? null : `successful=${tx.successful}`,
  };
}

async function verifySettlementDetails() {
  const [opsRes, effRes] = await Promise.all([
    fetchJson(`${HORIZON}/transactions/${SETTLEMENT_TX}/operations`),
    fetchJson(`${HORIZON}/transactions/${SETTLEMENT_TX}/effects`),
  ]);

  if (!opsRes.ok) {
    return { ok: false, error: `Failed to fetch settlement operations: ${opsRes.error}` };
  }
  if (!effRes.ok) {
    return { ok: false, error: `Failed to fetch settlement effects: ${effRes.error}` };
  }

  const ops = opsRes.data._embedded?.records ?? [];
  const effects = effRes.data._embedded?.records ?? [];

  const hasInvokeContract = ops.some(
    (op) => op.type === "invoke_host_function" && String(op.function ?? "").includes("InvokeContract"),
  );
  const hasWinnerPayout = effects.some(
    (e) => e.type === "contract_credited" && e.asset_code === "USDC" && e.asset_issuer === USDC_ISSUER && e.amount === "0.0310000",
  );
  const hasPosterRefund = effects.some(
    (e) =>
      e.type === "account_credited" &&
      e.account === POSTER_ACCOUNT &&
      e.asset_code === "USDC" &&
      e.asset_issuer === USDC_ISSUER &&
      e.amount === "0.0190000",
  );

  const ok = hasInvokeContract && hasWinnerPayout && hasPosterRefund;
  return {
    ok,
    operationCount: ops.length,
    effectCount: effects.length,
    hasInvokeContract,
    hasWinnerPayout,
    hasPosterRefund,
    error: ok ? null : "Settlement operations/effects did not match expected 0.031 USDC payout + 0.019 USDC refund",
  };
}

function shortHash(h) {
  return `${h.slice(0, 8)}..${h.slice(-6)}`;
}

function pad(str, len) {
  const s = String(str);
  return s.length >= len ? s.slice(0, len) : s + " ".repeat(len - s.length);
}

async function main() {
  console.log("AgentVault — Live Stellar Mainnet Verification");
  console.log(`Horizon: ${HORIZON}`);
  console.log(`Contract: CC5QE6SKSTFBHUFT7N2ERVHZIRQ62K6LV2EP5KZ2NHWEB57PRFJWNMTN`);
  console.log("");

  // Batch in groups of 4 to stay polite with public Horizon rate limits
  const results = [];
  for (let i = 0; i < ALL_TXS.length; i += 4) {
    const chunk = ALL_TXS.slice(i, i + 4);
    const settled = await Promise.all(chunk.map(verifyTx));
    results.push(...settled);
  }

  const settlement = await verifySettlementDetails();

  console.log(`${pad("STATUS", 8)} ${pad("GROUP", 9)} ${pad("LEDGER", 10)} ${pad("TX HASH", 18)} STEP`);
  console.log("-".repeat(92));
  for (const r of results) {
    const status = r.verified ? "PASS" : "FAIL";
    const ledger = r.ledger ? String(r.ledger) : "-";
    const detail = r.verified ? r.label : `${r.label} (${r.error})`;
    console.log(`${pad(status, 8)} ${pad(r.group, 9)} ${pad(ledger, 10)} ${pad(shortHash(r.hash), 18)} ${detail}`);
  }

  const deployAuctionPassed = results.filter((r) => r.group !== "x402" && r.verified).length;
  const x402Passed = results.filter((r) => r.group === "x402" && r.verified).length;
  const totalPassed = results.filter((r) => r.verified).length;

  console.log("");
  console.log("Settlement Deep Check (Auction #1):", settlement.ok ? "PASS" : "FAIL");
  console.log(`  - Tx: ${SETTLEMENT_TX}`);
  console.log(`  - invoke_host_function (InvokeContract): ${settlement.hasInvokeContract ? "OK" : "FAIL"}`);
  console.log(`  - Circle USDC payout to Coder ML-DSA-65 account (0.0310000 USDC): ${settlement.hasWinnerPayout ? "OK" : "FAIL"}`);
  console.log(`  - Circle USDC refund to Gig Poster (0.0190000 USDC): ${settlement.hasPosterRefund ? "OK" : "FAIL"}`);
  if (settlement.error) {
    console.log(`  - Error: ${settlement.error}`);
  }

  console.log("");
  console.log(
    `Summary: ${totalPassed}/${ALL_TXS.length} Mainnet transactions verified (${deployAuctionPassed}/${DEPLOYMENT_AND_AUCTION_TXS.length} deploy & auction, ${x402Passed}/${X402_PAYMENT_TXS.length} x402 Circle USDC micropayments)`,
  );

  if (totalPassed !== ALL_TXS.length || !settlement.ok) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("Verification failed:", err);
  process.exitCode = 1;
});
