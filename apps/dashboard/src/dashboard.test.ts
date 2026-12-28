import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AUTONOMOUS_BUYING_FLOW,
  DEFAULT_PRESET,
  MAX_ITEM_TITLE_LEN,
  MAX_USDC_AMOUNT,
  MAX_VENDOR_LEN,
  PROCUREMENT_PRESETS,
  STROOPS_PER_USDC,
  applyPreset,
  executeSimulatedPurchase,
  formatStroops,
  getBudgetUtilizationPct,
  getMainnetProofSummary,
  getPoolTotals,
  getRemainingBudgetStroops,
  hydrateBuyingStateFromSnapshot,
  parseUsdcToStroops,
  selectAgent,
  validatePurchase,
  type PublicState,
} from "./buyingEngine.ts";

import {
  MAINNET_AUCTION_TXS,
  MAINNET_CONTRACT_ID,
  MAINNET_AUCTION_2_SETTLEMENT_TX,
  MAINNET_SETTLEMENT_TX,
  MAINNET_USDC_SAC,
  fetchMainnetTx,
  isValidStellarContractId,
  isValidTxHash,
  parseHorizonTxPayload,
  verifyAllMainnetTxs,
  verifyContractIdIntegrity,
  type FetchLike,
} from "./mainnetVerifier.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const demoSnapshotPath = resolve(__dirname, "../public/demo-state.json");
const demoSnapshot = JSON.parse(readFileSync(demoSnapshotPath, "utf8")) as PublicState;

// ============================================================================
// 1. Spend-Cap Enforcement, USDC Parsing & Remaining Budget Math
// ============================================================================

test("parseUsdcToStroops: accepts valid positive decimals up to 7 decimal places", () => {
  assert.deepEqual(parseUsdcToStroops("0.050"), { ok: true, stroops: 500_000 });
  assert.deepEqual(parseUsdcToStroops("1"), { ok: true, stroops: 10_000_000 });
  assert.deepEqual(parseUsdcToStroops("0.0000001"), { ok: true, stroops: 1 });
  assert.deepEqual(parseUsdcToStroops("  2.500  "), { ok: true, stroops: 25_000_000 });
  assert.deepEqual(parseUsdcToStroops(0.031), { ok: true, stroops: 310_000 });
  assert.deepEqual(parseUsdcToStroops(MAX_USDC_AMOUNT), {
    ok: true,
    stroops: MAX_USDC_AMOUNT * STROOPS_PER_USDC,
  });
});

test("parseUsdcToStroops: rejects zero, negative, NaN, Infinity, dust, and malformed inputs", () => {
  const invalidInputs: Array<string | number> = [
    "",
    "   ",
    "0",
    "0.0",
    "0.0000000",
    "-0.01",
    "-5",
    -0,
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    "NaN",
    "Infinity",
    "abc",
    "1.2.3",
    "0x10",
    "1e2",
    "10usdc",
    "+1.0",
    ".5",
    "1.",
    "01.5",
    "0.00000001", // >7 decimal places (sub-stroop dust)
    String(MAX_USDC_AMOUNT + 1),
    MAX_USDC_AMOUNT + 0.0000001,
  ];

  for (const bad of invalidInputs) {
    const res = parseUsdcToStroops(bad);
    assert.equal(res.ok, false, `Expected parseUsdcToStroops(${String(bad)}) to fail`);
  }
});

test("spend-cap enforcement: allows exact remaining cap and rejects over-cap by 1 stroop", () => {
  const state = hydrateBuyingStateFromSnapshot(demoSnapshot);
  const coder = state.agents.find((a) => a.id === "coder")!;
  const remaining = getRemainingBudgetStroops(coder);
  assert.ok(remaining > 0, "Coder should have positive remaining budget");

  // Over cap by 1 stroop must fail
  const overCapUsdc = ((remaining + 1) / STROOPS_PER_USDC).toFixed(7);
  const overRes = executeSimulatedPurchase(state, {
    agentId: "coder",
    itemTitle: "Over-cap Compute Pack",
    vendor: "ComputeMesh",
    amountUsdc: overCapUsdc,
    idempotencyKey: "over-cap-1",
  });
  assert.equal(overRes.ok, false);
  if (!overRes.ok) {
    assert.match(overRes.error, /Spend-cap exceeded/i);
  }

  // Exact remaining cap must succeed and bring remaining cap to 0
  const exactCapUsdc = (remaining / STROOPS_PER_USDC).toFixed(7);
  const exactRes = executeSimulatedPurchase(state, {
    agentId: "coder",
    itemTitle: "Exact-cap Compute Pack",
    vendor: "ComputeMesh",
    amountUsdc: exactCapUsdc,
    idempotencyKey: "exact-cap-1",
  });
  assert.equal(exactRes.ok, true);
  if (exactRes.ok) {
    const updatedCoder = exactRes.state.agents.find((a) => a.id === "coder")!;
    assert.equal(getRemainingBudgetStroops(updatedCoder), 0);
    assert.equal(getBudgetUtilizationPct(updatedCoder), 100);
    assert.equal(updatedCoder.usdcBalanceStroops, coder.usdcBalanceStroops - remaining);

    // Any further 1-stroop purchase must fail
    const afterExhaust = executeSimulatedPurchase(exactRes.state, {
      agentId: "coder",
      itemTitle: "One More Stroop",
      vendor: "ComputeMesh",
      amountUsdc: "0.0000001",
      idempotencyKey: "after-exhaust-1",
    });
    assert.equal(afterExhaust.ok, false);
  }
});

test("wallet USDC balance guard: rejects purchase when wallet balance < spend cap", () => {
  const base = hydrateBuyingStateFromSnapshot(demoSnapshot);
  const lowBalanceState = {
    ...base,
    agents: base.agents.map((a) =>
      a.id === "designer" ? { ...a, usdcBalanceStroops: 100_000 } : a,
    ),
  };

  const res = validatePurchase(lowBalanceState, {
    agentId: "designer",
    itemTitle: "Design Kit",
    vendor: "StudioGrid",
    amountUsdc: "0.050", // 500_000 stroops > 100_000 balance
    idempotencyKey: "low-bal-1",
  });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.match(res.error, /Insufficient USDC balance/i);
  }
});

test("pool totals and formatStroops handle edge values cleanly", () => {
  const state = hydrateBuyingStateFromSnapshot(demoSnapshot);
  const totals = getPoolTotals(state.agents);
  assert.equal(totals.totalCapStroops, 45_000_000); // 2.0 + 1.5 + 1.0 USDC
  assert.equal(totals.totalRemainingStroops, totals.totalCapStroops - totals.totalSpentStroops);
  assert.ok(totals.totalBalanceStroops > 0);

  assert.equal(formatStroops(310_000), "0.031 USDC");
  assert.equal(formatStroops(1_000), "0.0001 USDC");
  assert.equal(formatStroops(-50), "0.000 USDC");
  assert.equal(formatStroops(Number.NaN), "0.000 USDC");
});

// ============================================================================
// 2. One-Tap Preset Autofill & Agent Selection State Transitions
// ============================================================================

test("presets: best pick is preselected and every preset resolves to a valid agent & amount", () => {
  assert.equal(DEFAULT_PRESET.recommended, true);
  assert.equal(DEFAULT_PRESET.id, PROCUREMENT_PRESETS[0].id);
  assert.equal(AUTONOMOUS_BUYING_FLOW.length, 4);

  const state = hydrateBuyingStateFromSnapshot(demoSnapshot);
  assert.equal(state.selectedPresetId, DEFAULT_PRESET.id);
  assert.equal(state.selectedAgentId, DEFAULT_PRESET.agentId);

  for (const preset of PROCUREMENT_PRESETS) {
    const applied = applyPreset(preset.id);
    assert.equal(applied.ok, true);
    const parsed = parseUsdcToStroops(preset.amountUsdc);
    assert.equal(parsed.ok, true);
    assert.ok(
      state.agents.some((a) => a.id === preset.agentId),
      `Preset ${preset.id} must target an existing agent`,
    );
  }

  const badPreset = applyPreset("nonexistent-preset");
  assert.equal(badPreset.ok, false);
});

test("agent selection: switches cleanly between valid agents and rejects unknown IDs", () => {
  const state = hydrateBuyingStateFromSnapshot(demoSnapshot);

  const s1 = selectAgent(state, "designer");
  assert.equal(s1.ok, true);
  if (s1.ok) {
    assert.equal(s1.state.selectedAgentId, "designer");
    assert.equal(state.selectedAgentId, "coder", "Original state must remain immutable");
  }

  const s2 = selectAgent(state, "unknown-agent");
  assert.equal(s2.ok, false);
});

// ============================================================================
// 3. Sealed-Bid Procurement Flow, Replay Prevention & Boundary Validation
// ============================================================================

test("executeSimulatedPurchase: deducts exact stroops, never fabricates txHash, and blocks replay", () => {
  const state0 = hydrateBuyingStateFromSnapshot(demoSnapshot);
  const coderBefore = state0.agents.find((a) => a.id === "coder")!;

  const first = executeSimulatedPurchase(state0, {
    agentId: "coder",
    itemTitle: "GPU Inference & Soroban Audit Pack",
    vendor: "ComputeMesh x402 Vendor",
    amountUsdc: "0.050",
    idempotencyKey: "order-nonce-42",
    nowIso: "2026-12-28T16:00:00.000Z",
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;

  assert.equal(first.order.mode, "interactive_sim");
  assert.equal(first.order.txHash, undefined, "Simulated orders must NEVER fabricate a Mainnet txHash");
  assert.ok(first.order.commitmentPreview?.startsWith("sim-"));
  assert.equal(first.order.amountStroops, 500_000);
  assert.equal(first.state.orders[0].id, first.order.id);

  const coderAfter = first.state.agents.find((a) => a.id === "coder")!;
  assert.equal(coderAfter.spentStroops, coderBefore.spentStroops + 500_000);
  assert.equal(coderAfter.usdcBalanceStroops, coderBefore.usdcBalanceStroops - 500_000);

  // Replay with same idempotencyKey MUST be blocked without mutating budget
  const replay = executeSimulatedPurchase(first.state, {
    agentId: "coder",
    itemTitle: "GPU Inference & Soroban Audit Pack",
    vendor: "ComputeMesh x402 Vendor",
    amountUsdc: "0.050",
    idempotencyKey: "order-nonce-42",
  });
  assert.equal(replay.ok, false);
  if (!replay.ok) {
    assert.match(replay.error, /Duplicate order blocked|replay/i);
  }
});

test("validatePurchase: rejects empty/oversized fields, missing nonce, and unknown agent", () => {
  const state = hydrateBuyingStateFromSnapshot(demoSnapshot);

  const cases = [
    { agentId: "ghost", itemTitle: "Item", vendor: "Vendor", amountUsdc: "0.01", idempotencyKey: "k1" },
    { agentId: "coder", itemTitle: "   ", vendor: "Vendor", amountUsdc: "0.01", idempotencyKey: "k2" },
    { agentId: "coder", itemTitle: "x".repeat(MAX_ITEM_TITLE_LEN + 1), vendor: "Vendor", amountUsdc: "0.01", idempotencyKey: "k3" },
    { agentId: "coder", itemTitle: "Item", vendor: "", amountUsdc: "0.01", idempotencyKey: "k4" },
    { agentId: "coder", itemTitle: "Item", vendor: "v".repeat(MAX_VENDOR_LEN + 1), amountUsdc: "0.01", idempotencyKey: "k5" },
    { agentId: "coder", itemTitle: "Item", vendor: "Vendor", amountUsdc: "0.01", idempotencyKey: "   " },
  ];

  for (const req of cases) {
    const res = validatePurchase(state, req);
    assert.equal(res.ok, false, `Expected invalid request (${req.idempotencyKey}) to be rejected`);
  }
});

// ============================================================================
// 4. Live Stellar Mainnet Verifier Hardening & Contract ID Integrity
// ============================================================================

test("contract ID integrity: enforces exact Stellar Mainnet AgentVault contract ID", () => {
  assert.equal(
    MAINNET_CONTRACT_ID,
    "CC5QE6SKSTFBHUFT7N2ERVHZIRQ62K6LV2EP5KZ2NHWEB57PRFJWNMTN",
  );
  assert.equal(isValidStellarContractId(MAINNET_CONTRACT_ID), true);
  assert.equal(isValidStellarContractId(MAINNET_USDC_SAC), true);
  assert.equal(isValidTxHash(MAINNET_SETTLEMENT_TX), true);

  const okCheck = verifyContractIdIntegrity(MAINNET_CONTRACT_ID);
  assert.equal(okCheck.ok, true);

  // Tampered valid-format contract ID must fail
  const tampered = verifyContractIdIntegrity(MAINNET_USDC_SAC);
  assert.equal(tampered.ok, false);
  if (!tampered.ok) assert.match(tampered.error, /mismatch/i);

  // Malformed contract IDs must fail
  for (const bad of ["", "GABC123", "C123", "CC5QE6SK_invalid", null, undefined, 123]) {
    assert.equal(verifyContractIdIntegrity(bad).ok, false);
  }
});

test("parseHorizonTxPayload: validates well-formed responses and rejects malformed payloads", () => {
  const entry = MAINNET_AUCTION_TXS[4];

  const good = parseHorizonTxPayload(entry, {
    successful: true,
    ledger: 55123456,
    created_at: "2026-12-24T09:12:30Z",
  });
  assert.equal(good.ok, true);
  assert.equal(good.ledger, 55123456);

  const failedTx = parseHorizonTxPayload(entry, {
    successful: false,
    ledger: 55123456,
    created_at: "2026-12-24T09:12:30Z",
  });
  assert.equal(failedTx.ok, false);
  assert.equal(failedTx.successful, false);

  const malformedBodies: unknown[] = [
    null,
    undefined,
    "string",
    [],
    {},
    { successful: "true", ledger: 123 }, // string instead of boolean
    { successful: true }, // missing ledger
    { successful: true, ledger: -5 },
    { successful: true, ledger: 12.5 },
    { successful: true, ledger: 100, created_at: "not-a-date" },
  ];
  for (const body of malformedBodies) {
    const res = parseHorizonTxPayload(entry, body);
    assert.equal(res.ok, false, `Expected malformed payload ${JSON.stringify(body)} to fail`);
  }
});

test("fetchMainnetTx & verifyAllMainnetTxs: handles 200, 429, 404, 500, bad JSON, network error, and timeout", async () => {
  const entry = MAINNET_AUCTION_TXS[0];

  // 1. All 5 verified
  const okFetch: FetchLike = async () =>
    new Response(
      JSON.stringify({
        successful: true,
        ledger: 60000001,
        created_at: "2026-12-24T09:12:30Z",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  const allOk = await verifyAllMainnetTxs({ fetchImpl: okFetch });
  assert.equal(allOk.allOk, true);
  assert.equal(allOk.verifiedCount, 10);
  assert.equal(allOk.totalCount, 10);

  // 2. Tampered contract ID fails allOk even if txs return 200
  const badContract = await verifyAllMainnetTxs({
    contractId: MAINNET_USDC_SAC,
    fetchImpl: okFetch,
  });
  assert.equal(badContract.contractCheck.ok, false);
  assert.equal(badContract.allOk, false);

  // 3. HTTP 429 rate limit
  const r429 = await fetchMainnetTx(entry, {
    fetchImpl: async () => new Response("rate limit", { status: 429 }),
  });
  assert.equal(r429.ok, false);
  assert.match(r429.error ?? "", /Rate limited/i);

  // 4. HTTP 404 not found
  const r404 = await fetchMainnetTx(entry, {
    fetchImpl: async () => new Response("not found", { status: 404 }),
  });
  assert.equal(r404.ok, false);
  assert.match(r404.error ?? "", /not found/i);

  // 5. HTTP 503 server error
  const r503 = await fetchMainnetTx(entry, {
    fetchImpl: async () => new Response("unavailable", { status: 503 }),
  });
  assert.equal(r503.ok, false);
  assert.match(r503.error ?? "", /HTTP 503/i);

  // 6. Malformed JSON response
  const rBadJson = await fetchMainnetTx(entry, {
    fetchImpl: async () => new Response("<html>not json</html>", { status: 200 }),
  });
  assert.equal(rBadJson.ok, false);
  assert.match(rBadJson.error ?? "", /Malformed JSON/i);

  // 7. Network rejection
  const rNet = await fetchMainnetTx(entry, {
    fetchImpl: async () => {
      throw new Error("ECONNRESET");
    },
  });
  assert.equal(rNet.ok, false);
  assert.match(rNet.error ?? "", /Could not reach/i);

  // 8. Timeout / AbortError
  const rTimeout = await fetchMainnetTx(entry, {
    timeoutMs: 15,
    fetchImpl: (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      }),
  });
  assert.equal(rTimeout.ok, false);
  assert.match(rTimeout.error ?? "", /Timed out/i);

  // 9. Invalid hash rejected before calling fetch
  let called = false;
  const rBadHash = await fetchMainnetTx(
    { label: "Bad", hash: "not-a-hex-hash" },
    {
      fetchImpl: async () => {
        called = true;
        return new Response("{}", { status: 200 });
      },
    },
  );
  assert.equal(rBadHash.ok, false);
  assert.equal(called, false);
});

// ============================================================================
// 5. Snapshot Hydration & Privacy / Brand Separation Audit
// ============================================================================

test("hydrateBuyingStateFromSnapshot: loads real Mainnet demo-state.json cleanly", () => {
  const state = hydrateBuyingStateFromSnapshot(demoSnapshot);
  const proof = getMainnetProofSummary(demoSnapshot);

  assert.equal(proof.isMainnet, true);
  assert.equal(proof.contractId, MAINNET_CONTRACT_ID);
  assert.equal(proof.settlementTx, MAINNET_SETTLEMENT_TX);

  assert.equal(state.agents.length, 3);
  for (const agent of state.agents) {
    assert.equal(isValidStellarContractId(agent.account), true);
    assert.equal(agent.mldsaVerified, true);
    assert.equal(agent.zkVerified, true);
    assert.ok(agent.usdcBalanceStroops > 0);
  }

  // 2 Mainnet auction settlements + 15 real x402 payment receipts = 17 real Mainnet orders
  assert.equal(state.orders.length, 17);
  assert.equal(state.orders[0].mode, "mainnet_verified");
  assert.equal(state.orders[0].txHash, MAINNET_AUCTION_2_SETTLEMENT_TX);
  assert.equal(state.orders[0].amountStroops, 280_000);
  assert.equal(state.orders[1].mode, "mainnet_verified");
  assert.equal(state.orders[1].txHash, MAINNET_SETTLEMENT_TX);
  assert.equal(state.orders[1].amountStroops, 310_000);
});

test("privacy & brand hygiene: zero personal names, emails, or unrelated brands in dashboard sources", () => {
  const filesToCheck = [
    resolve(__dirname, "./App.tsx"),
    resolve(__dirname, "./MainnetVerify.tsx"),
    resolve(__dirname, "./buyingEngine.ts"),
    resolve(__dirname, "./mainnetVerifier.ts"),
    resolve(__dirname, "../index.html"),
    demoSnapshotPath,
  ];
  const forbidden = [/steven/i, /suarez/i, /\bsteve\b/i, /\$vwfest/i, /mobsters/i, /@gmail\.com/i];

  for (const file of filesToCheck) {
    const text = readFileSync(file, "utf8");
    for (const pattern of forbidden) {
      assert.equal(
        pattern.test(text),
        false,
        `Forbidden pattern ${pattern} found in ${file}`,
      );
    }
  }
});


// ============================================================================
// 6. Interactive Guided Walkthrough & Purchase Confirmed Receipt Card
// ============================================================================

import {
  GUIDED_WALKTHROUGH_STEPS,
  buildPurchaseConfirmation,
  clampWalkthroughStep,
  nextWalkthroughStep,
} from "./buyingEngine.ts";

test("guided walkthrough: navigates 4 steps cleanly and clamps out-of-bounds indices", () => {
  assert.equal(GUIDED_WALKTHROUGH_STEPS.length, 4);
  assert.equal(clampWalkthroughStep(-5), 0);
  assert.equal(clampWalkthroughStep(99), 3);
  assert.equal(clampWalkthroughStep(Number.NaN), 0);

  assert.equal(nextWalkthroughStep(0, "prev"), 0);
  assert.equal(nextWalkthroughStep(0, "next"), 1);
  assert.equal(nextWalkthroughStep(2, "next"), 3);
  assert.equal(nextWalkthroughStep(3, "next"), 3);
  assert.equal(nextWalkthroughStep(3, "prev"), 2);
});

test("buildPurchaseConfirmation: produces honest Mainnet vs Interactive Sim confirmation cards", () => {
  const state = hydrateBuyingStateFromSnapshot(demoSnapshot);
  const mainnetOrder = state.orders.find((o) => o.txHash === MAINNET_SETTLEMENT_TX) ?? state.orders[0];
  const mainnetConf = buildPurchaseConfirmation(mainnetOrder);
  assert.match(mainnetConf.headline, /Stellar Mainnet/i);
  assert.match(mainnetConf.thankYouNote, /Thank you/i);
  assert.equal(mainnetConf.txHash, MAINNET_SETTLEMENT_TX);

  const simRes = executeSimulatedPurchase(state, {
    agentId: "coder",
    itemTitle: "Audit Pack",
    vendor: "ComputeMesh",
    amountUsdc: "0.050",
    idempotencyKey: "confirm-sim-1",
  });
  assert.equal(simRes.ok, true);
  if (simRes.ok) {
    const simConf = buildPurchaseConfirmation(simRes.order);
    assert.match(simConf.headline, /Simulated Purchase Confirmed/i);
    assert.match(simConf.thankYouNote, /Thank you/i);
    assert.equal(simConf.txHash, undefined, "Sim confirmation must never include a fake Mainnet txHash");
    assert.ok(simConf.commitmentPreview?.startsWith("sim-"));
  }
});


// ============================================================================
// 7. Collapsible dropdown / accordion state
// ============================================================================

import {
  DASHBOARD_DISCLOSURES,
  collapseAllDisclosures,
  countOpenDisclosures,
  defaultDisclosureState,
  isDisclosureId,
  partitionLedgerOrders,
  toggleDisclosure,
  x402ReceiptsSummaryLabel,
} from "./buyingEngine.ts";

test("dropdowns: every collapsible section starts collapsed", () => {
  const state = defaultDisclosureState();
  assert.equal(DASHBOARD_DISCLOSURES.length, 6);
  assert.equal(countOpenDisclosures(state), 0);
  for (const id of DASHBOARD_DISCLOSURES) {
    assert.equal(state[id], false, `${id} should start collapsed`);
  }
});

test("dropdowns: toggle opens and closes independently, unknown ids are ignored", () => {
  const closed = defaultDisclosureState();
  const opened = toggleDisclosure(closed, "walkthrough");
  assert.equal(opened.walkthrough, true);
  assert.equal(opened.compareAgents, false);
  assert.equal(closed.walkthrough, false, "toggle must not mutate previous state");
  assert.equal(countOpenDisclosures(opened), 1);

  const closedAgain = toggleDisclosure(opened, "walkthrough");
  assert.equal(closedAgain.walkthrough, false);

  const forced = toggleDisclosure(closed, "x402Receipts", true);
  assert.equal(forced.x402Receipts, true);
  const forcedClosed = toggleDisclosure(forced, "x402Receipts", false);
  assert.equal(forcedClosed.x402Receipts, false);

  const ignored = toggleDisclosure(opened, "not-a-disclosure");
  assert.deepEqual(ignored, opened);
  assert.equal(isDisclosureId("receiptDetails"), true);
  assert.equal(isDisclosureId("__proto__"), false);

  const reset = collapseAllDisclosures();
  assert.equal(countOpenDisclosures(reset), 0);
});

test("ledger partition: featured keeps Mainnet auction + sims, x402 receipts tuck away with exact total", () => {
  const state = hydrateBuyingStateFromSnapshot(demoSnapshot);
  const part = partitionLedgerOrders(state.orders);
  assert.equal(part.featured.length, 2);
  assert.ok(part.featured.some((o) => o.txHash === MAINNET_SETTLEMENT_TX));
  assert.equal(part.x402.length, 15);
  assert.equal(part.x402TotalStroops, 150_000);
  assert.equal(
    x402ReceiptsSummaryLabel(part),
    "x402 Micropayment Receipts (15 · 0.015 USDC total)",
  );

  const sim = executeSimulatedPurchase(state, {
    agentId: "coder",
    itemTitle: "Audit Pack",
    vendor: "ComputeMesh",
    amountUsdc: "0.050",
    idempotencyKey: "ledger-sim-1",
  });
  assert.equal(sim.ok, true);
  if (sim.ok) {
    const next = partitionLedgerOrders(sim.state.orders);
    assert.equal(next.featured.length, 3);
    assert.equal(next.featured[0].mode, "interactive_sim");
    assert.equal(next.x402.length, 15);
  }

  const empty = partitionLedgerOrders([]);
  assert.equal(empty.featured.length, 0);
  assert.equal(empty.x402.length, 0);
  assert.equal(empty.x402TotalStroops, 0);
});
