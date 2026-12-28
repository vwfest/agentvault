import { useEffect, useMemo, useState } from "react";
import { connectWallet, detectWallets, type WalletKind, type WalletSession } from "./wallet";
import { MainnetVerify } from "./MainnetVerify";
import { shortHash } from "./mainnetVerifier";
import {
  DEFAULT_PRESET,
  GUIDED_WALKTHROUGH_STEPS,
  PROCUREMENT_PRESETS,
  applyPreset,
  buildPurchaseConfirmation,
  clampWalkthroughStep,
  executeSimulatedPurchase,
  formatStroops,
  getBudgetUtilizationPct,
  getMainnetProofSummary,
  getPoolTotals,
  getRemainingBudgetStroops,
  hydrateBuyingStateFromSnapshot,
  nextWalkthroughStep,
  parseUsdcToStroops,
  selectAgent,
  type BuyingDashboardState,
  type PublicState,
  type PurchaseOrder,
  collapseAllDisclosures,
  defaultDisclosureState,
  partitionLedgerOrders,
  toggleDisclosure,
  x402ReceiptsSummaryLabel,
  type DisclosureId,
  type DisclosureState,
} from "./buyingEngine";

function liveStateUrl(): string | null {
  const configured = (import.meta.env.VITE_PUBLIC_STATE_URL as string | undefined)?.trim();
  if (configured) return configured;
  const host = window.location.hostname;
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
    return "/api/public/state";
  }
  return null;
}

async function loadPublicState(): Promise<PublicState | null> {
  const liveUrl = liveStateUrl();
  if (liveUrl) {
    try {
      const response = await fetch(liveUrl, { headers: { accept: "application/json" } });
      const type = response.headers.get("content-type") ?? "";
      if (response.ok && type.includes("application/json")) {
        return (await response.json()) as PublicState;
      }
    } catch {
      // Gateway not reachable; use recorded snapshot.
    }
  }
  try {
    const snapshot = await fetch("./demo-state.json", { cache: "no-cache" });
    if (!snapshot.ok) return null;
    return (await snapshot.json()) as PublicState;
  } catch {
    return null;
  }
}

type OrderFilter = "all" | "mainnet" | "x402" | "sim";

function Chevron() {
  return (
    <svg className="disclosure-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6 9l6 6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ShieldIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 3l8 3.5V12c0 5-3.4 8.2-8 9.5C7.4 20.2 4 17 4 12V6.5L12 3z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path d="M9 12l2 2 4-4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function LockIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="5" y="11" width="14" height="10" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
      <path d="M8 11V8a4 4 0 118 0v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function ReceiptIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M6 3h12v18l-3-2-3 2-3-2-3 2V3z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path d="M9 8h6M9 12h6M9 16h4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function CheckCircleIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5" stroke="currentColor" strokeWidth="1.8" />
      <path d="M8.5 12.2l2.3 2.3 4.8-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function App() {
  const [snapshot, setSnapshot] = useState<PublicState | null>(null);
  const [buying, setBuying] = useState<BuyingDashboardState>(() =>
    hydrateBuyingStateFromSnapshot(null),
  );
  const [hydratedOnce, setHydratedOnce] = useState(false);

  // Interactive 4-step guided walkthrough state (non-blocking)
  const [walkthroughIdx, setWalkthroughIdx] = useState(0);

  // Buy Now form state (preselected with best pick preset)
  const [itemTitle, setItemTitle] = useState(DEFAULT_PRESET.itemTitle);
  const [vendor, setVendor] = useState(DEFAULT_PRESET.vendor);
  const [amountUsdc, setAmountUsdc] = useState(DEFAULT_PRESET.amountUsdc);
  const [orderNonce, setOrderNonce] = useState(1);
  const [buyError, setBuyError] = useState<string | null>(null);
  const [latestConfirmedOrder, setLatestConfirmedOrder] = useState<PurchaseOrder | null>(null);

  // Ledger filter + copy feedback + wallet state
  const [orderFilter, setOrderFilter] = useState<OrderFilter>("all");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [wallets, setWallets] = useState<WalletKind[]>([]);
  const [session, setSession] = useState<WalletSession | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [walletMenuOpen, setWalletMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [disclosures, setDisclosures] = useState<DisclosureState>(() => defaultDisclosureState());

  function onToggleDisclosure(id: DisclosureId, open: boolean) {
    setDisclosures((prev) => toggleDisclosure(prev, id, open));
  }

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const body = await loadPublicState();
        if (body && !cancelled) {
          setSnapshot(body);
        }
      } catch {
        // Snapshot or gateway may still be loading.
      }
    };
    load();
    const id = setInterval(load, 10_000);
    detectWallets().then(setWallets).catch(() => setWallets([]));
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    if (snapshot && !hydratedOnce) {
      const hydrated = hydrateBuyingStateFromSnapshot(snapshot);
      setBuying(hydrated);
      // Pre-populate the Purchase Confirmed receipt card with real Mainnet Auction #1 settlement
      const mainnetOrder = hydrated.orders.find((o) => o.mode === "mainnet_verified") ?? null;
      if (mainnetOrder) setLatestConfirmedOrder(mainnetOrder);
      setHydratedOnce(true);
    }
  }, [snapshot, hydratedOnce]);

  const proof = useMemo(() => getMainnetProofSummary(snapshot), [snapshot]);
  const pool = useMemo(() => getPoolTotals(buying.agents), [buying.agents]);
  const selectedAgent = useMemo(
    () => buying.agents.find((a) => a.id === buying.selectedAgentId) ?? buying.agents[0],
    [buying.agents, buying.selectedAgentId],
  );

  const activeStep = GUIDED_WALKTHROUGH_STEPS[clampWalkthroughStep(walkthroughIdx)];
  const confirmation = useMemo(
    () => (latestConfirmedOrder ? buildPurchaseConfirmation(latestConfirmedOrder) : null),
    [latestConfirmedOrder],
  );

  const parsedAmount = useMemo(() => parseUsdcToStroops(amountUsdc), [amountUsdc]);
  const selectedRemaining = selectedAgent ? getRemainingBudgetStroops(selectedAgent) : 0;
  const withinCap =
    parsedAmount.ok &&
    selectedAgent != null &&
    parsedAmount.stroops <= selectedRemaining &&
    parsedAmount.stroops <= selectedAgent.usdcBalanceStroops;
  const postOrderRemaining =
    parsedAmount.ok && withinCap ? selectedRemaining - parsedAmount.stroops : selectedRemaining;

  const filteredOrders = useMemo(() => {
    return buying.orders.filter((order) => {
      if (orderFilter === "all") return true;
      if (orderFilter === "mainnet") {
        return order.mode === "mainnet_verified" && order.proofBadge === "BN254 Groth16";
      }
      if (orderFilter === "x402") {
        return order.proofBadge === "x402 Micropayment";
      }
      return order.mode === "interactive_sim";
    });
  }, [buying.orders, orderFilter]);

  const simulatedCount = useMemo(
    () => buying.orders.filter((o) => o.mode === "interactive_sim").length,
    [buying.orders],
  );

  const explorerContract = (id?: string) =>
    id ? `https://stellar.expert/explorer/${proof.explorerNetwork}/contract/${id}` : undefined;
  const explorerTx = (hash?: string) =>
    hash ? `https://stellar.expert/explorer/${proof.explorerNetwork}/tx/${hash}` : undefined;

  async function copyAddress(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1600);
    } catch {
      setCopiedId(null);
    }
  }

  function onSelectPreset(presetId: string) {
    const res = applyPreset(presetId);
    if (!res.ok) return;
    setItemTitle(res.preset.itemTitle);
    setVendor(res.preset.vendor);
    setAmountUsdc(res.preset.amountUsdc);
    setBuying((prev) => ({
      ...prev,
      selectedPresetId: res.preset.id,
      selectedAgentId: res.preset.agentId,
    }));
    setBuyError(null);
    setWalkthroughIdx(0);
  }

  function onSelectAgent(agentId: string) {
    setBuying((prev) => {
      const res = selectAgent(prev, agentId);
      return res.ok ? res.state : prev;
    });
    setBuyError(null);
  }

  function onExecuteBuy(event: React.FormEvent) {
    event.preventDefault();
    const key = `ui-order-${buying.selectedAgentId}-${orderNonce}`;
    const result = executeSimulatedPurchase(buying, {
      agentId: buying.selectedAgentId,
      itemTitle,
      vendor,
      amountUsdc,
      idempotencyKey: key,
    });
    if (!result.ok) {
      setBuyError(result.error);
      return;
    }
    setBuying(result.state);
    setOrderNonce((n) => n + 1);
    setBuyError(null);
    setLatestConfirmedOrder(result.order);
    setWalkthroughIdx(3); // Advance walkthrough to Step 4: Purchase Confirmed & Receipt
  }

  function onResetSimulation() {
    const fresh = hydrateBuyingStateFromSnapshot(snapshot);
    setBuying(fresh);
    setItemTitle(DEFAULT_PRESET.itemTitle);
    setVendor(DEFAULT_PRESET.vendor);
    setAmountUsdc(DEFAULT_PRESET.amountUsdc);
    setOrderNonce(1);
    setBuyError(null);
    setLatestConfirmedOrder(fresh.orders.find((o) => o.mode === "mainnet_verified") ?? null);
    setWalkthroughIdx(0);
    setDisclosures(collapseAllDisclosures());
  }

  async function onConnect(kind: WalletKind) {
    setBusy(true);
    setWalletError(null);
    try {
      setSession(await connectWallet(kind));
      setWalletMenuOpen(false);
    } catch (error) {
      setWalletError(error instanceof Error ? error.message : "Wallet connection failed");
    } finally {
      setBusy(false);
    }
  }

  const contracts = snapshot?.deployment?.contracts;
  const ledger = useMemo(() => partitionLedgerOrders(buying.orders), [buying.orders]);
  const contractLinkCount = 3 + Object.keys(contracts?.mldsaAccounts ?? {}).length;

  return (
    <div className="page">
      {/* 1. Top Stellar Mainnet Proof Bar (Compact, High-Trust) */}
      <MainnetVerify
        contractId={proof.contractId}
        settlementTx={proof.settlementTx}
        networkLabel={proof.networkLabel}
        explorerNetwork={proof.explorerNetwork}
        isMainnet={proof.isMainnet}
      />

      {/* 2. Elevated Hero Masthead with Subtle Floating Glass Elements */}
      <header className="masthead">
        <div className="masthead-copy">
          <p className="eyebrow">
            {proof.networkLabel} · Circle USDC · x402 · ML-DSA-65 · BN254 Groth16
          </p>
          <h1>AgentVault</h1>
          <p className="tagline">
            AI Agent Buying &amp; Sealed-Bid Procurement Dashboard — assign a task and USDC spend
            cap, let specialist agents submit private ZK bids, and settle automatically on Stellar
            Mainnet.
          </p>
          <div className="masthead-actions">
            {session ? (
              <div className="wallet-connected-inline">
                <span className="badge ok">
                  {session.kind === "varial" ? "Varial" : "Freighter"} · {shortHash(session.address)}
                </span>
              </div>
            ) : (
              <div className="wallet-connect-box">
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => setWalletMenuOpen((v) => !v)}
                >
                  {walletMenuOpen ? "Close Wallet" : "Connect Wallet (Optional)"}
                </button>
                {walletMenuOpen && (
                  <div className="wallet-popover">
                    <p className="muted small" style={{ margin: "0 0 8px" }}>
                      Optional read-only wallet inspection ({proof.networkLabel}).
                    </p>
                    <div className="wallet-actions">
                      <button type="button" disabled={busy} onClick={() => onConnect("varial")}>
                        Varial
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => onConnect("freighter")}
                      >
                        Freighter
                      </button>
                    </div>
                    {wallets.length === 0 && (
                      <p className="muted small" style={{ margin: "8px 0 0" }}>
                        No browser wallet detected — live Mainnet verification works without a wallet.
                      </p>
                    )}
                    {walletError && (
                      <p className="error small" style={{ margin: "8px 0 0" }}>
                        {walletError}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Floating Elevated Glass Status Visual */}
        <div className="hero-floating-stage" aria-label="Live procurement security highlights">
          <div className="floating-glow" aria-hidden="true" />
          <div className="float-card float-a">
            <span className="float-icon ok"><ShieldIcon /></span>
            <div>
              <strong>Post-Quantum Auth</strong>
              <span className="muted small">ML-DSA-65 Smart Accounts</span>
            </div>
          </div>
          <div className="float-card float-b">
            <span className="float-icon amber"><LockIcon /></span>
            <div>
              <strong>Sealed ZK Bids</strong>
              <span className="muted small">BN254 Groth16 · Zero Undercutting</span>
            </div>
          </div>
          <div className="float-card float-c">
            <span className="float-icon ok"><ReceiptIcon /></span>
            <div>
              <strong>2 Mainnet Auctions Cleared</strong>
              <span className="muted small">A1 Coder 0.031 · A2 Designer 0.028 Circle USDC + 15 x402 calls</span>
            </div>
          </div>
        </div>
      </header>

      {/* KPI Strip */}
      <section className="kpi-strip" aria-label="Agent procurement overview">
        <article className="kpi-card">
          <span>Active Buying Agents</span>
          <strong>{buying.agents.length} Verified</strong>
          <small className="muted">ML-DSA-65 smart accounts</small>
        </article>
        <article className="kpi-card">
          <span>Combined USDC Balance</span>
          <strong>{formatStroops(pool.totalBalanceStroops)}</strong>
          <small className="muted">Across all agent vaults</small>
        </article>
        <article className="kpi-card">
          <span>Remaining Spend Cap</span>
          <strong>{formatStroops(pool.totalRemainingStroops)}</strong>
          <small className="muted">of {formatStroops(pool.totalCapStroops)} cap</small>
        </article>
        <article className="kpi-card">
          <span>Mainnet Auctions #1 &amp; #2</span>
          <strong className="kpi-ok">2 Settled · 0.059 USDC</strong>
          <small className="muted">37 verified txs · Circle USDC</small>
        </article>
      </section>

      {/* Collapsible 4-Step Judge Walkthrough (collapsed by default) */}
      <details
        className="disclosure flow-disclosure"
        open={disclosures.walkthrough}
        onToggle={(e) => onToggleDisclosure("walkthrough", e.currentTarget.open)}
      >
        <summary className="disclosure-summary">
          <span className="disclosure-title">How Agent Buying Works · 4-Step Guide</span>
          <span className="muted small disclosure-hint">
            Task &amp; cap → sealed ZK bids → settlement → receipt
          </span>
          <span className="disclosure-toggle">
            {disclosures.walkthrough ? "Hide Guide" : "Show 4-Step Guide"}
            <Chevron />
          </span>
        </summary>
        <section className="flow-strip" aria-label="Interactive guided walkthrough">
          <div className="flow-strip-head">
            <div>
              <span className="flow-label">
                Interactive Guided Walkthrough · Step {activeStep.step} of 4
              </span>
              <p className="muted small" style={{ margin: "3px 0 0" }}>
                Click any step to see how an autonomous AI agent buys safely on Stellar Mainnet.
              </p>
            </div>
            <div className="walkthrough-nav">
              <button
                type="button"
                className="ghost-btn"
                disabled={walkthroughIdx === 0}
                onClick={() => setWalkthroughIdx((i) => nextWalkthroughStep(i, "prev"))}
              >
                ← Prev
              </button>
              <button
                type="button"
                className="ghost-btn"
                disabled={walkthroughIdx === GUIDED_WALKTHROUGH_STEPS.length - 1}
                onClick={() => setWalkthroughIdx((i) => nextWalkthroughStep(i, "next"))}
              >
                Next →
              </button>
            </div>
          </div>

          <ol className="flow-steps">
            {GUIDED_WALKTHROUGH_STEPS.map((item, idx) => {
              const isActive = idx === walkthroughIdx;
              const isDone = idx < walkthroughIdx;
              return (
                <li key={item.step}>
                  <button
                    type="button"
                    className={isActive ? "flow-step active" : isDone ? "flow-step done" : "flow-step"}
                    aria-current={isActive ? "step" : undefined}
                    onClick={() => setWalkthroughIdx(idx)}
                  >
                    <div className="flow-step-top">
                      <span className="flow-num">0{item.step}</span>
                      <span className="flow-tag">{item.tag}</span>
                    </div>
                    <strong>{item.title}</strong>
                    <p className="muted small">{item.detail}</p>
                  </button>
                </li>
              );
            })}
          </ol>

          <div className="walkthrough-tip" role="status" aria-live="polite">
            <span className="badge amber">Judge Guide</span>
            <span>{activeStep.judgeTip}</span>
          </div>
        </section>
      </details>

      {/* 3. Main Workspace: Front-and-Center Buy Now Panel + Active Buying Agents Roster */}
      <main className="workspace">
        {/* LEFT: Buy Now / Sealed-Bid Procurement Console + Friendly Purchase Confirmed Card */}
        <div className="workspace-left">
          <section className="panel buy-panel" aria-labelledby="buy-panel-title">
            <div className="panel-head">
              <div>
                <h2 id="buy-panel-title">Buy Now · Sealed-Bid Procurement</h2>
                <p className="muted small">
                  One-tap presets autofill a sealed-bid purchase with spend-cap enforcement.
                </p>
              </div>
              <span
                className="badge sim"
                title="Interactive browser simulation — Mainnet Auction #1 proofs above are live on Stellar Pubnet"
              >
                Interactive Sim
              </span>
            </div>

            {/* One-Tap Autofill Presets (Best Pick Preselected) */}
            <div className="presets-block compact-presets">
              <span className="field-label">One-Tap Presets</span>
              <div className="preset-pills" role="group" aria-label="Procurement presets">
                {PROCUREMENT_PRESETS.map((preset) => {
                  const active = buying.selectedPresetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={active ? "preset-pill active" : "preset-pill"}
                      onClick={() => onSelectPreset(preset.id)}
                      title={preset.itemTitle}
                    >
                      <span>{preset.label}</span>
                      <strong>{preset.amountUsdc}</strong>
                      {preset.recommended && <span className="badge amber">Best Pick</span>}
                    </button>
                  );
                })}
              </div>
            </div>

            <form className="buy-form" onSubmit={onExecuteBuy} noValidate>
              <div className="form-row-2">
                <label className="field">
                  <span className="field-label">Buying Agent</span>
                  <select
                    value={buying.selectedAgentId}
                    onChange={(e) => onSelectAgent(e.target.value)}
                  >
                    {buying.agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({formatStroops(getRemainingBudgetStroops(a))} cap left)
                      </option>
                    ))}
                  </select>
                </label>

                <label className="field">
                  <span className="field-label">Sealed Bid / Order Amount (USDC)</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={amountUsdc}
                    onChange={(e) => {
                      setAmountUsdc(e.target.value);
                      setBuyError(null);
                    }}
                    placeholder="0.050"
                    aria-label="Order amount in USDC"
                  />
                </label>
              </div>

              <details
                className="disclosure inline-disclosure"
                open={disclosures.customizeOrder}
                onToggle={(e) => onToggleDisclosure("customizeOrder", e.currentTarget.open)}
              >
                <summary className="disclosure-summary compact">
                  <span className="disclosure-title">Customize Item &amp; Vendor</span>
                  <span className="muted small disclosure-hint">{itemTitle || "Preset item"}</span>
                  <Chevron />
                </summary>
              <div className="form-row-2">
                <label className="field">
                  <span className="field-label">Item / Service to Procure</span>
                  <input
                    type="text"
                    value={itemTitle}
                    onChange={(e) => {
                      setItemTitle(e.target.value);
                      setBuyError(null);
                    }}
                    placeholder="GPU Inference & Soroban Audit Pack"
                  />
                </label>

                <label className="field">
                  <span className="field-label">Vendor / x402 Provider</span>
                  <input
                    type="text"
                    value={vendor}
                    onChange={(e) => {
                      setVendor(e.target.value);
                      setBuyError(null);
                    }}
                    placeholder="ComputeMesh x402 Vendor"
                  />
                </label>
              </div>

              </details>

              {/* Live Spend-Cap & Balance Pre-Flight Check */}
              {selectedAgent && (
                <div className={withinCap ? "cap-check ok" : "cap-check bad"}>
                  <div className="cap-check-head">
                    <strong>Spend-Cap &amp; Balance Guard</strong>
                    <span className={withinCap ? "badge ok" : "badge bad"}>
                      {!parsedAmount.ok
                        ? "Invalid Amount"
                        : withinCap
                          ? "Within Spend Cap"
                          : "Exceeds Limit"}
                    </span>
                  </div>
                  <div className="cap-check-grid">
                    <div>
                      <span className="muted small">Agent Wallet</span>
                      <strong>{formatStroops(selectedAgent.usdcBalanceStroops)}</strong>
                    </div>
                    <div>
                      <span className="muted small">Remaining Cap</span>
                      <strong>{formatStroops(selectedRemaining)}</strong>
                    </div>
                    <div>
                      <span className="muted small">After Order</span>
                      <strong>{formatStroops(postOrderRemaining)}</strong>
                    </div>
                  </div>
                </div>
              )}

              <div className="protocol-pills">
                <span className="badge ok">ML-DSA-65 Post-Quantum Auth</span>
                <span className="badge ok">BN254 Groth16 Sealed-Bid ZK</span>
                <span className="badge ok">x402 Circle USDC Payment</span>
              </div>

              <div className="buy-actions">
                <button type="submit" className="buy-cta" disabled={!parsedAmount.ok || !withinCap}>
                  Execute Sealed-Bid Buy (
                  {parsedAmount.ok ? formatStroops(parsedAmount.stroops) : "USDC"})
                </button>
                {simulatedCount > 0 && (
                  <button type="button" className="secondary" onClick={onResetSimulation}>
                    Reset Sim ({simulatedCount})
                  </button>
                )}
              </div>

              {buyError && (
                <div className="feedback-banner bad" role="alert">
                  <p>{buyError}</p>
                </div>
              )}
            </form>
          </section>

          {/* Compact Purchase Confirmed banner + expandable receipt */}
          {confirmation && latestConfirmedOrder && (
            <section
              className={
                confirmation.mode === "mainnet_verified"
                  ? "panel receipt-confirm-card compact-confirm mainnet"
                  : "panel receipt-confirm-card compact-confirm sim"
              }
              aria-label="Purchase confirmation and order receipt"
              role="status"
              aria-live="polite"
            >
              <div className="receipt-confirm-head">
                <div className="receipt-confirm-title">
                  <span className="confirm-check"><CheckCircleIcon /></span>
                  <div>
                    <h3>Purchase Confirmed</h3>
                    <p className="muted small confirm-line">
                      {confirmation.itemTitle} · {confirmation.agentName} ·{" "}
                      <strong className="receipt-amount">{confirmation.amountFormatted}</strong>
                    </p>
                  </div>
                </div>
                <span className={confirmation.mode === "mainnet_verified" ? "badge ok" : "badge sim"}>
                  {confirmation.mode === "mainnet_verified"
                    ? "Verified Mainnet Receipt"
                    : "Interactive Sim Receipt"}
                </span>
              </div>

              <details
                className="disclosure inline-disclosure"
                open={disclosures.receiptDetails}
                onToggle={(e) => onToggleDisclosure("receiptDetails", e.currentTarget.open)}
              >
                <summary className="disclosure-summary compact">
                  <span className="disclosure-title">Receipt &amp; ZK Proof Details</span>
                  <Chevron />
                </summary>
                <div className="receipt-confirm-grid">
                  <div>
                    <span className="muted small">Thank you</span>
                    <strong>{confirmation.thankYouNote}</strong>
                  </div>
                  <div>
                    <span className="muted small">Agent &amp; Vendor</span>
                    <strong>
                      {confirmation.agentName} → {confirmation.vendor}
                    </strong>
                  </div>
                  <div>
                    <span className="muted small">Verification Proof</span>
                    <div className="receipt-proof-inline">
                      <span className="badge ok">{confirmation.proofBadge}</span>
                      <span className="badge ok">{confirmation.authBadge}</span>
                    </div>
                  </div>
                  <div>
                    <span className="muted small">
                      {confirmation.txHash ? "Stellar Mainnet Transaction" : "Simulated Commitment"}
                    </span>
                    {confirmation.txHash ? (
                      <a
                        href={explorerTx(confirmation.txHash)}
                        target="_blank"
                        rel="noreferrer"
                        className="tx-link"
                        title={confirmation.txHash}
                      >
                        {confirmation.txHash} ↗
                      </a>
                    ) : (
                      <span className="muted small">
                        <code>{confirmation.commitmentPreview}</code> (local demo — no fake Mainnet
                        tx hash)
                      </span>
                    )}
                  </div>
                </div>
              </details>
            </section>
          )}
        </div>

        {/* RIGHT: Compact selected agent + dropdown switcher + compare accordion */}
        <section className="panel roster-panel" aria-labelledby="agents-title">
          <div className="panel-head compact-head">
            <div>
              <h2 id="agents-title">Buying Agent</h2>
              <p className="muted small">Stellar ML-DSA-65 account, USDC balance, and spend cap.</p>
            </div>
            <label className="agent-switcher">
              <span className="sr-only">Switch buying agent</span>
              <select
                aria-label="Switch buying agent"
                value={buying.selectedAgentId}
                onChange={(e) => onSelectAgent(e.target.value)}
              >
                {buying.agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {selectedAgent && (() => {
            const agent = selectedAgent;
            const remaining = getRemainingBudgetStroops(agent);
            const utilPct = getBudgetUtilizationPct(agent);
            const accountUrl = explorerContract(agent.account);
            return (
              <article className="agent-card selected compact-agent">
                <div className="agent-head">
                  <div>
                    <div className="agent-name-row">
                      <h3>{agent.name}</h3>
                      <span
                        className={
                          agent.status === "Settled"
                            ? "status-pill settled"
                            : agent.status === "Bidding"
                              ? "status-pill bidding"
                              : "status-pill active"
                        }
                      >
                        {agent.status}
                      </span>
                    </div>
                    <p className="muted small agent-role">{agent.role}</p>
                  </div>
                </div>

                <div className="agent-wallet-row">
                  <span className="muted small">Stellar Account</span>
                  <div className="agent-wallet-controls">
                    {accountUrl ? (
                      <a href={accountUrl} target="_blank" rel="noreferrer" title={agent.account}>
                        {shortHash(agent.account)} ↗
                      </a>
                    ) : (
                      <code>{shortHash(agent.account)}</code>
                    )}
                    <button
                      type="button"
                      className="icon-copy-btn"
                      onClick={() => copyAddress(agent.id, agent.account)}
                      aria-label={`Copy ${agent.name} Stellar address`}
                    >
                      {copiedId === agent.id ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>

                <div className="agent-metrics">
                  <div>
                    <span className="muted small">USDC Balance</span>
                    <strong>{formatStroops(agent.usdcBalanceStroops)}</strong>
                  </div>
                  <div>
                    <span className="muted small">Remaining Cap</span>
                    <strong>{formatStroops(remaining)}</strong>
                  </div>
                  <div>
                    <span className="muted small">Spend Cap</span>
                    <strong>{formatStroops(agent.spendCapStroops)}</strong>
                  </div>
                </div>

                <div className="budget-bar-wrap" aria-label={`${agent.name} spend cap utilization`}>
                  <div className="budget-bar-track">
                    <div
                      className="budget-bar-fill"
                      style={{ width: `${Math.max(utilPct, agent.spentStroops > 0 ? 4 : 0)}%` }}
                    />
                  </div>
                  <div className="budget-bar-meta">
                    <span className="muted small">
                      Spent: {formatStroops(agent.spentStroops)} ({utilPct}%)
                    </span>
                    <div className="agent-sec-badges">
                      <span className={agent.mldsaVerified ? "badge ok" : "badge"}>ML-DSA-65</span>
                      <span className={agent.zkVerified ? "badge ok" : "badge"}>ZK Groth16</span>
                    </div>
                  </div>
                </div>
              </article>
            );
          })()}

          <details
            className="disclosure inline-disclosure compare-disclosure"
            open={disclosures.compareAgents}
            onToggle={(e) => onToggleDisclosure("compareAgents", e.currentTarget.open)}
          >
            <summary className="disclosure-summary compact">
              <span className="disclosure-title">Compare All {buying.agents.length} Agents</span>
              <Chevron />
            </summary>
            <div className="agent-list">
              {buying.agents.map((agent) => {
                const remaining = getRemainingBudgetStroops(agent);
                const utilPct = getBudgetUtilizationPct(agent);
                const isSelected = agent.id === buying.selectedAgentId;
                const accountUrl = explorerContract(agent.account);
                return (
                  <article key={agent.id} className={isSelected ? "agent-card selected" : "agent-card"}>
                    <div className="agent-head">
                      <div>
                        <div className="agent-name-row">
                          <h3>{agent.name}</h3>
                          <span
                            className={
                              agent.status === "Settled"
                                ? "status-pill settled"
                                : agent.status === "Bidding"
                                  ? "status-pill bidding"
                                  : "status-pill active"
                            }
                          >
                            {agent.status}
                          </span>
                        </div>
                        <p className="muted small agent-role">{agent.role}</p>
                      </div>
                      <button
                        type="button"
                        className={isSelected ? "mini-btn active" : "mini-btn"}
                        onClick={() => onSelectAgent(agent.id)}
                      >
                        {isSelected ? "Selected" : "Select & Buy"}
                      </button>
                    </div>
                    <div className="agent-wallet-row">
                      <span className="muted small">Stellar Account</span>
                      <div className="agent-wallet-controls">
                        {accountUrl ? (
                          <a href={accountUrl} target="_blank" rel="noreferrer" title={agent.account}>
                            {shortHash(agent.account)} ↗
                          </a>
                        ) : (
                          <code>{shortHash(agent.account)}</code>
                        )}
                        <button
                          type="button"
                          className="icon-copy-btn"
                          onClick={() => copyAddress(`compare-${agent.id}`, agent.account)}
                          aria-label={`Copy ${agent.name} Stellar address`}
                        >
                          {copiedId === `compare-${agent.id}` ? "Copied" : "Copy"}
                        </button>
                      </div>
                    </div>
                    <div className="agent-metrics">
                      <div>
                        <span className="muted small">USDC Balance</span>
                        <strong>{formatStroops(agent.usdcBalanceStroops)}</strong>
                      </div>
                      <div>
                        <span className="muted small">Remaining Cap</span>
                        <strong>{formatStroops(remaining)}</strong>
                      </div>
                      <div>
                        <span className="muted small">Spend Cap</span>
                        <strong>{formatStroops(agent.spendCapStroops)}</strong>
                      </div>
                    </div>
                    <div className="budget-bar-wrap">
                      <div className="budget-bar-track">
                        <div
                          className="budget-bar-fill"
                          style={{ width: `${Math.max(utilPct, agent.spentStroops > 0 ? 4 : 0)}%` }}
                        />
                      </div>
                      <span className="muted small">
                        Spent: {formatStroops(agent.spentStroops)} ({utilPct}%)
                      </span>
                    </div>
                  </article>
                );
              })}
            </div>
          </details>
        </section>
      </main>

      {/* 4. Compact ledger + collapsible x402 receipts + collapsible contracts */}
      <section className="bottom-stack">
        <article className="panel ledger-panel" aria-labelledby="ledger-title">
          <div className="panel-head compact-head">
            <div>
              <h2 id="ledger-title">Recent Purchases &amp; Settled Orders</h2>
              <p className="muted small">
                Live Mainnet Auctions #1 &amp; #2 (with all 3 revealed bids each) and simulated orders stay visible.
              </p>
            </div>
            <div className="filter-pills" role="tablist" aria-label="Filter purchases">
              {(
                [
                  ["all", `All (${buying.orders.length})`],
                  ["mainnet", "Mainnet Auctions"],
                  ["x402", "x402 Receipts"],
                  ["sim", `Simulated (${simulatedCount})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={orderFilter === key}
                  className={orderFilter === key ? "filter-pill active" : "filter-pill"}
                  onClick={() => {
                    setOrderFilter(key);
                    if (key === "x402") onToggleDisclosure("x402Receipts", true);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>


          {snapshot?.auctions && snapshot.auctions.length > 0 && (
            <div
              className="revealed-bids-grid"
              aria-label="Revealed Mainnet Auction Bids"
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                gap: "12px",
                marginBottom: "14px",
              }}
            >
              {snapshot.auctions.map((auc) => (
                <div
                  key={auc.auctionId}
                  style={{
                    border: "1px solid rgba(255,255,255,0.1)",
                    borderRadius: "10px",
                    padding: "12px 14px",
                    background: "rgba(255,255,255,0.02)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", marginBottom: "8px" }}>
                    <strong>
                      Auction #{auc.auctionId}
                      {auc.gigTitle ? ` · ${auc.gigTitle}` : ""}
                    </strong>
                    <span className="badge ok">Settled · 0.050 USDC escrow</span>
                  </div>
                  <ul style={{ listStyle: "none", margin: "0 0 8px", padding: 0, display: "grid", gap: "4px" }}>
                    {auc.agents.map((b) => {
                      const isWin = b.bidder === auc.winner;
                      const label = b.agent.charAt(0).toUpperCase() + b.agent.slice(1);
                      return (
                        <li
                          key={b.agent}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            fontSize: "0.86rem",
                            fontWeight: isWin ? 600 : 400,
                          }}
                        >
                          <span>
                            {label} {isWin ? "★ Winner" : "(revealed)"}
                          </span>
                          <span>{formatStroops(Number(b.bidAmount ?? 0), "USDC")}</span>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="muted small" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                    <span>
                      Poster refund: {formatStroops(Number(auc.refundStroops ?? 0), "USDC")}
                    </span>
                    {auc.settlementTx && (
                      <a
                        href={explorerTx(auc.settlementTx)}
                        target="_blank"
                        rel="noreferrer"
                        className="tx-link"
                        title={auc.settlementTx}
                      >
                        {shortHash(auc.settlementTx)} ↗
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {orderFilter === "sim" && simulatedCount === 0 && (
            <p className="muted small" style={{ padding: "10px 2px 14px", margin: 0 }}>
              No simulated orders yet. Use the procurement form above to run a local sealed-bid buy simulation.
            </p>
          )}

          {orderFilter !== "x402" && !(orderFilter === "sim" && simulatedCount === 0) && (
            <ul className="order-list">
              {ledger.featured
                .filter((order) => {
                  if (orderFilter === "mainnet") {
                    return order.mode === "mainnet_verified" && order.proofBadge === "BN254 Groth16";
                  }
                  if (orderFilter === "sim") return order.mode === "interactive_sim";
                  return true;
                })
                .map((order) => (
                  <li key={order.id} className="order-row">
                    <div className="order-main">
                      <div className="order-title-line">
                        <strong>{order.itemTitle}</strong>
                        <span className={order.mode === "mainnet_verified" ? "badge ok" : "badge sim"}>
                          {order.status}
                        </span>
                      </div>
                      <p className="muted small order-sub">
                        {order.agentName} · {order.vendor} · {new Date(order.createdAt).toLocaleString()}
                      </p>
                    </div>
                    <div className="order-right">
                      <strong className="order-amount">{formatStroops(order.amountStroops, "USDC")}</strong>
                      <div className="order-badges">
                        <span className="badge">{order.proofBadge}</span>
                        {order.txHash ? (
                          <a
                            href={explorerTx(order.txHash)}
                            target="_blank"
                            rel="noreferrer"
                            title={order.txHash}
                            className="tx-link"
                          >
                            {shortHash(order.txHash)} ↗
                          </a>
                        ) : (
                          <span className="muted small">{order.commitmentPreview ?? "Local sim"}</span>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
            </ul>
          )}

          {orderFilter !== "mainnet" && orderFilter !== "sim" && (
            <details
              className="disclosure inline-disclosure x402-disclosure"
              open={disclosures.x402Receipts}
              onToggle={(e) => onToggleDisclosure("x402Receipts", e.currentTarget.open)}
            >
              <summary className="disclosure-summary compact">
                <span className="disclosure-title">{x402ReceiptsSummaryLabel(ledger)}</span>
                <Chevron />
              </summary>
              <ul className="order-list">
                {ledger.x402.map((order) => (
                  <li key={order.id} className="order-row">
                    <div className="order-main">
                      <div className="order-title-line">
                        <strong>{order.itemTitle}</strong>
                        <span className="badge ok">{order.status}</span>
                      </div>
                      <p className="muted small order-sub">
                        {order.agentName} · {order.vendor} · {new Date(order.createdAt).toLocaleString()}
                      </p>
                    </div>
                    <div className="order-right">
                      <strong className="order-amount">{formatStroops(order.amountStroops, "USDC")}</strong>
                      <div className="order-badges">
                        <span className="badge">{order.proofBadge}</span>
                        {order.txHash && (
                          <a
                            href={explorerTx(order.txHash)}
                            target="_blank"
                            rel="noreferrer"
                            title={order.txHash}
                            className="tx-link"
                          >
                            {shortHash(order.txHash)} ↗
                          </a>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </article>

        <details
          className="disclosure contracts-disclosure"
          open={disclosures.mainnetContracts}
          onToggle={(e) => onToggleDisclosure("mainnetContracts", e.currentTarget.open)}
        >
          <summary className="disclosure-summary">
            <span className="disclosure-title" id="contracts-title">
              Verified Stellar Mainnet Contracts ({contractLinkCount})
            </span>
            <span className="muted small disclosure-hint">Escrow, Circle USDC, settlement, ML-DSA-65 accounts</span>
            <Chevron />
          </summary>
          <div className="contracts-panel-body">
            <p className="muted small">
              Deployed on {proof.networkLabel} in real Circle USDC. Every address links to Stellar Expert.
            </p>
            <ul className="contracts-list">
              <li>
                <span>AgentVault Escrow</span>
                <a href={explorerContract(proof.contractId)} target="_blank" rel="noreferrer">
                  {shortHash(proof.contractId)} ↗
                </a>
              </li>
              <li>
                <span>Circle USDC SAC</span>
                <a href={explorerContract(proof.usdcSac)} target="_blank" rel="noreferrer">
                  {shortHash(proof.usdcSac)} ↗
                </a>
              </li>
              <li>
                <span>Auction #1 Settlement Tx</span>
                <a href={explorerTx(proof.settlementTx)} target="_blank" rel="noreferrer">
                  {shortHash(proof.settlementTx)} ↗
                </a>
              </li>
              {contracts?.mldsaAccounts &&
                Object.entries(contracts.mldsaAccounts).map(([role, id]) => (
                  <li key={role}>
                    <span style={{ textTransform: "capitalize" }}>{role} ML-DSA-65</span>
                    <a href={explorerContract(id)} target="_blank" rel="noreferrer">
                      {shortHash(id)} ↗
                    </a>
                  </li>
                ))}
            </ul>
            <div className="contracts-footer">
              <a href="https://github.com/vwfest/agentvault" target="_blank" rel="noreferrer">
                GitHub Repository (MIT / Apache-2.0) ↗
              </a>
            </div>
          </div>
        </details>
      </section>
    </div>
  );
}
