/**
 * Pure, deterministic AI Agent Buying & Procurement engine for AgentVault.
 * Uses integer stroops (1 USDC = 10_000_000 stroops) to prevent floating-point
 * rounding/dust errors in spend-cap enforcement, USDC balance, and remaining budget math.
 */

import { MAINNET_CONTRACT_ID, MAINNET_SETTLEMENT_TX, MAINNET_USDC_SAC } from "./mainnetVerifier.ts";

export const STROOPS_PER_USDC = 10_000_000;
export const MAX_USDC_AMOUNT = 1_000_000; // 1M USDC sanity cap
export const MAX_ITEM_TITLE_LEN = 120;
export const MAX_VENDOR_LEN = 80;

export type AgentStatus = "Active" | "Bidding" | "Settled";

export interface BidView {
  agent: string;
  bidder: string;
  sealed: boolean;
  revealed: boolean;
  commitment?: string;
  mldsaVerified: boolean;
  zkVerified?: boolean;
  zkProofHash?: string;
  bidAmount?: string;
  role?: string;
}

export interface PaymentReceipt {
  agent: string;
  route: string;
  amount: string;
  txHash?: string;
  at: string;
}

export interface AuctionSnapshot {
  auctionId: number;
  gigTitle?: string;
  maxBudgetStroops?: string;
  phase: string;
  winner?: string;
  winningRole?: string;
  winningBid?: string;
  refundStroops?: string;
  createTx?: string;
  settlementTx?: string;
  recordedAt?: string;
  agents: BidView[];
}

export interface PublicState {
  auctions?: AuctionSnapshot[];
  phase: string;
  auctionId: number | null;
  winner?: string;
  winningBid?: string;
  settlementTx?: string;
  agents: BidView[];
  payments: PaymentReceipt[];
  notes: string[];
  staticSnapshot?: boolean;
  network?: string;
  recordedAt?: string;
  deployment?: {
    network?: string;
    contracts?: {
      agentVault?: string;
      testUsdc?: string;
      usdcSac?: string;
      mldsaAccounts?: Record<string, string>;
    };
    officialUsdcSac?: string;
    transactions?: Record<string, string>;
    auctionId?: number;
  };
}

export interface BuyingAgent {
  id: string;
  name: string;
  role: string;
  blurb: string;
  /** Stellar Soroban ML-DSA-65 smart-account contract address */
  account: string;
  /** Available Circle USDC balance in the agent's vault wallet (in stroops) */
  usdcBalanceStroops: number;
  /** Maximum spend cap authorized for this agent (in stroops) */
  spendCapStroops: number;
  /** Total USDC already spent by this agent (in stroops) */
  spentStroops: number;
  mldsaVerified: boolean;
  zkVerified: boolean;
  status: AgentStatus;
  lastBidStroops?: number;
  commitment?: string;
}

export interface BuyingFlowStep {
  step: number;
  title: string;
  detail: string;
  tag: string;
}

export const AUTONOMOUS_BUYING_FLOW: readonly BuyingFlowStep[] = [
  {
    step: 1,
    title: "Set Task & Spend Cap",
    detail: "Pick an agent, target item, and hard USDC spend limit.",
    tag: "Policy",
  },
  {
    step: 2,
    title: "Sealed-Bid ZK Proof",
    detail: "Agent commits a hidden bid with a BN254 Groth16 validity proof.",
    tag: "Groth16",
  },
  {
    step: 3,
    title: "On-Chain Settlement",
    detail: "Soroban clears the winning bid with ML-DSA-65 post-quantum auth.",
    tag: "ML-DSA-65",
  },
  {
    step: 4,
    title: "x402 USDC Receipt",
    detail: "Circle USDC settles automatically with a verifiable Mainnet receipt.",
    tag: "x402 USDC",
  },
] as const;

export interface ProcurementPreset {
  id: string;
  label: string;
  badge: string;
  recommended?: boolean;
  agentId: string;
  itemTitle: string;
  vendor: string;
  amountUsdc: string;
  description: string;
}

export interface PurchaseOrder {
  id: string;
  idempotencyKey: string;
  agentId: string;
  agentName: string;
  itemTitle: string;
  vendor: string;
  amountStroops: number;
  mode: "mainnet_verified" | "interactive_sim";
  proofBadge: "BN254 Groth16" | "x402 Micropayment";
  authBadge: "ML-DSA-65" | "x402 HTTP 402";
  status: "Settled on Mainnet" | "Simulated (Sealed & Cleared)";
  /** ONLY populated for real on-chain Stellar Mainnet transactions. Never fabricated. */
  txHash?: string;
  commitmentPreview?: string;
  createdAt: string;
}

export interface BuyingDashboardState {
  selectedAgentId: string;
  selectedPresetId: string;
  agents: BuyingAgent[];
  orders: PurchaseOrder[];
  seenOrderKeys: string[];
  orderSeq: number;
}

export interface PurchaseRequest {
  agentId: string;
  itemTitle: string;
  vendor: string;
  amountUsdc: string | number;
  idempotencyKey: string;
  nowIso?: string;
}

export const AGENT_CATALOG: Record<
  string,
  {
    name: string;
    role: string;
    blurb: string;
    initialBalanceStroops: number;
    spendCapStroops: number;
    defaultAccount: string;
  }
> = {
  coder: {
    name: "Coder Agent",
    role: "Autonomous Build & Audit Buyer",
    blurb: "Buys compute, security audits, and smart-contract verification via sealed bids.",
    initialBalanceStroops: 25_000_000, // 2.500 USDC wallet balance
    spendCapStroops: 20_000_000, // 2.000 USDC spend cap
    defaultAccount: "CAVA2TURI3PD3C26VRUAJSC27DA4MC7R36X66EJNLBACFRUNG5PKIKDC",
  },
  designer: {
    name: "Designer Agent",
    role: "Creative & UI Asset Buyer",
    blurb: "Procures brand systems, 3D renders, and frontend design kits under spend caps.",
    initialBalanceStroops: 18_000_000, // 1.800 USDC wallet balance
    spendCapStroops: 15_000_000, // 1.500 USDC spend cap
    defaultAccount: "CBFBO5OFLJWYDX5E4PJ5R4LNI2WDADYUHYC4FP4KOBRG76DHAUO7ZJ36",
  },
  copywriter: {
    name: "Copywriter Agent",
    role: "Launch & Docs Procurement",
    blurb: "Purchases technical copy, research feeds, and x402 API calls automatically.",
    initialBalanceStroops: 12_000_000, // 1.200 USDC wallet balance
    spendCapStroops: 10_000_000, // 1.000 USDC spend cap
    defaultAccount: "CBSXIU5LZ4DDCL52AQLISYOOGKCNHUEBDSZ7CHVEJVGVSRBGJA3E6GEU",
  },
};

/**
 * One-tap autofill presets with the best pick preselected (index 0 / recommended).
 */
export const PROCUREMENT_PRESETS: readonly ProcurementPreset[] = [
  {
    id: "gpu-audit-pack",
    label: "GPU Inference & Audit Pack",
    badge: "Best Pick",
    recommended: true,
    agentId: "coder",
    itemTitle: "GPU Inference & Soroban Audit Pack",
    vendor: "ComputeMesh x402 Vendor",
    amountUsdc: "0.050",
    description: "Sealed-bid procurement with BN254 Groth16 bid-validity proof and ML-DSA-65 auth.",
  },
  {
    id: "design-kit-bundle",
    label: "UI Design Asset Bundle",
    badge: "Creative",
    agentId: "designer",
    itemTitle: "Responsive Vector & UI Kit License",
    vendor: "StudioGrid Marketplace",
    amountUsdc: "0.085",
    description: "Private sealed bid for commercial design assets with automated spend-cap check.",
  },
  {
    id: "docs-data-feed",
    label: "Launch Copy & API Feed",
    badge: "Fast Fill",
    agentId: "copywriter",
    itemTitle: "Market Research API + Launch Copy Sprint",
    vendor: "SignalWire x402 Feed",
    amountUsdc: "0.040",
    description: "Low-latency x402 USDC procurement with post-quantum authorization.",
  },
] as const;

export const DEFAULT_PRESET = PROCUREMENT_PRESETS[0];

const STRICT_USDC_RE = /^(?:0|[1-9]\d*)(?:\.(\d{1,7}))?$/;

/**
 * Strictly parses a USDC amount into integer stroops (1 USDC = 10,000,000 stroops).
 * Rejects zero, negative, NaN, Infinity, scientific notation, hex, malformed strings,
 * >7 decimal places (sub-stroop dust), and values above MAX_USDC_AMOUNT.
 */
export function parseUsdcToStroops(
  input: string | number,
): { ok: true; stroops: number } | { ok: false; error: string } {
  let raw: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) {
      return { ok: false, error: "Amount must be a finite USDC number." };
    }
    if (input <= 0) {
      return { ok: false, error: "Amount must be greater than 0 USDC." };
    }
    if (input > MAX_USDC_AMOUNT) {
      return {
        ok: false,
        error: `Amount exceeds maximum single-order limit (${MAX_USDC_AMOUNT.toLocaleString()} USDC).`,
      };
    }
    raw = input.toFixed(7).replace(/0+$/, "").replace(/\.$/, "");
  } else if (typeof input === "string") {
    raw = input.trim();
  } else {
    return { ok: false, error: "Amount must be a valid USDC string or number." };
  }

  if (raw.length === 0) {
    return { ok: false, error: "Enter a USDC purchase amount." };
  }
  if (raw.startsWith("-")) {
    return { ok: false, error: "Amount cannot be negative." };
  }
  if (!STRICT_USDC_RE.test(raw)) {
    return {
      ok: false,
      error: "Invalid USDC amount. Use a positive decimal with up to 7 decimal places (e.g. 0.050).",
    };
  }

  const [wholePart, fracPart = ""] = raw.split(".");
  const wholeBig = BigInt(wholePart);
  if (wholeBig > BigInt(MAX_USDC_AMOUNT)) {
    return {
      ok: false,
      error: `Amount exceeds maximum single-order limit (${MAX_USDC_AMOUNT.toLocaleString()} USDC).`,
    };
  }

  const paddedFrac = fracPart.padEnd(7, "0");
  const stroopsBig = wholeBig * BigInt(STROOPS_PER_USDC) + BigInt(paddedFrac);
  if (stroopsBig <= 0n) {
    return { ok: false, error: "Amount must be greater than 0 USDC." };
  }
  if (stroopsBig > BigInt(MAX_USDC_AMOUNT) * BigInt(STROOPS_PER_USDC)) {
    return {
      ok: false,
      error: `Amount exceeds maximum single-order limit (${MAX_USDC_AMOUNT.toLocaleString()} USDC).`,
    };
  }

  const stroops = Number(stroopsBig);
  if (!Number.isSafeInteger(stroops)) {
    return { ok: false, error: "Amount overflows safe integer stroops." };
  }
  return { ok: true, stroops };
}

export function formatStroops(stroops: number, symbol = "USDC"): string {
  if (!Number.isFinite(stroops) || stroops < 0) return `0.000 ${symbol}`;
  const usdc = stroops / STROOPS_PER_USDC;
  const decimals = stroops > 0 && stroops < 10_000 ? 4 : 3;
  return `${usdc.toFixed(decimals)} ${symbol}`;
}

export function getRemainingBudgetStroops(agent: BuyingAgent): number {
  const cap = Number.isFinite(agent.spendCapStroops) ? Math.max(0, Math.floor(agent.spendCapStroops)) : 0;
  const spent = Number.isFinite(agent.spentStroops) ? Math.max(0, Math.floor(agent.spentStroops)) : 0;
  return Math.max(0, cap - spent);
}

export function getBudgetUtilizationPct(agent: BuyingAgent): number {
  if (agent.spendCapStroops <= 0) return 100;
  const pct = (agent.spentStroops / agent.spendCapStroops) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

export function getPoolTotals(agents: readonly BuyingAgent[]): {
  totalBalanceStroops: number;
  totalCapStroops: number;
  totalSpentStroops: number;
  totalRemainingStroops: number;
} {
  let totalBalanceStroops = 0;
  let totalCapStroops = 0;
  let totalSpentStroops = 0;
  for (const agent of agents) {
    totalBalanceStroops += Math.max(0, Math.floor(agent.usdcBalanceStroops));
    totalCapStroops += Math.max(0, Math.floor(agent.spendCapStroops));
    totalSpentStroops += Math.max(0, Math.floor(agent.spentStroops));
  }
  return {
    totalBalanceStroops,
    totalCapStroops,
    totalSpentStroops,
    totalRemainingStroops: Math.max(0, totalCapStroops - totalSpentStroops),
  };
}

export function applyPreset(
  presetId: string,
  presets: readonly ProcurementPreset[] = PROCUREMENT_PRESETS,
): { ok: true; preset: ProcurementPreset } | { ok: false; error: string } {
  const found = presets.find((p) => p.id === presetId);
  if (!found) {
    return { ok: false, error: `Unknown procurement preset: ${presetId}` };
  }
  return { ok: true, preset: found };
}

export function selectAgent(
  state: BuyingDashboardState,
  agentId: string,
): { ok: true; state: BuyingDashboardState } | { ok: false; error: string } {
  const exists = state.agents.some((a) => a.id === agentId);
  if (!exists) {
    return { ok: false, error: `Unknown buying agent: ${agentId}` };
  }
  return {
    ok: true,
    state: {
      ...state,
      selectedAgentId: agentId,
    },
  };
}

/**
 * Deterministic lightweight commitment preview for simulated orders (clearly NOT a Mainnet tx hash).
 */
export function buildSimulatedCommitment(
  agentId: string,
  itemTitle: string,
  amountStroops: number,
  idempotencyKey: string,
): string {
  const seed = `${agentId}|${itemTitle}|${amountStroops}|${idempotencyKey}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < seed.length; i++) {
    const c = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `sim-${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export function validatePurchase(
  state: BuyingDashboardState,
  request: PurchaseRequest,
): { ok: true; agent: BuyingAgent; stroops: number; itemTitle: string; vendor: string; idempotencyKey: string } | { ok: false; error: string } {
  const agent = state.agents.find((a) => a.id === request.agentId);
  if (!agent) {
    return { ok: false, error: "Selected buying agent was not found." };
  }

  const itemTitle = typeof request.itemTitle === "string" ? request.itemTitle.trim() : "";
  if (itemTitle.length === 0) {
    return { ok: false, error: "Enter an item or service description to procure." };
  }
  if (itemTitle.length > MAX_ITEM_TITLE_LEN) {
    return {
      ok: false,
      error: `Item description must be ${MAX_ITEM_TITLE_LEN} characters or fewer.`,
    };
  }

  const vendor = typeof request.vendor === "string" ? request.vendor.trim() : "";
  if (vendor.length === 0) {
    return { ok: false, error: "Enter a vendor or x402 provider name." };
  }
  if (vendor.length > MAX_VENDOR_LEN) {
    return {
      ok: false,
      error: `Vendor name must be ${MAX_VENDOR_LEN} characters or fewer.`,
    };
  }

  const idempotencyKey =
    typeof request.idempotencyKey === "string" ? request.idempotencyKey.trim() : "";
  if (idempotencyKey.length === 0) {
    return { ok: false, error: "Missing order nonce / idempotency key." };
  }
  if (state.seenOrderKeys.includes(idempotencyKey)) {
    return {
      ok: false,
      error: "Duplicate order blocked (replay protection): this order key was already processed.",
    };
  }

  const parsed = parseUsdcToStroops(request.amountUsdc);
  if (!parsed.ok) {
    return parsed;
  }

  const remaining = getRemainingBudgetStroops(agent);
  if (parsed.stroops > remaining) {
    return {
      ok: false,
      error: `Spend-cap exceeded: ${agent.name} has ${formatStroops(remaining)} remaining, cannot spend ${formatStroops(parsed.stroops)}.`,
    };
  }

  if (parsed.stroops > agent.usdcBalanceStroops) {
    return {
      ok: false,
      error: `Insufficient USDC balance: ${agent.name} holds ${formatStroops(agent.usdcBalanceStroops)}, cannot spend ${formatStroops(parsed.stroops)}.`,
    };
  }

  return {
    ok: true,
    agent,
    stroops: parsed.stroops,
    itemTitle,
    vendor,
    idempotencyKey,
  };
}

/**
 * Executes a clearly-labeled local interactive procurement simulation.
 * Enforces spend caps, wallet USDC balance, integer stroop accounting, and replay protection.
 * Never fabricates a Mainnet transaction hash (txHash is always undefined).
 */
export function executeSimulatedPurchase(
  state: BuyingDashboardState,
  request: PurchaseRequest,
): { ok: true; state: BuyingDashboardState; order: PurchaseOrder } | { ok: false; error: string } {
  const check = validatePurchase(state, request);
  if (!check.ok) {
    return check;
  }

  const nextSeq = state.orderSeq + 1;
  const createdAt = request.nowIso ?? new Date().toISOString();
  const order: PurchaseOrder = {
    id: `sim-order-${nextSeq}`,
    idempotencyKey: check.idempotencyKey,
    agentId: check.agent.id,
    agentName: check.agent.name,
    itemTitle: check.itemTitle,
    vendor: check.vendor,
    amountStroops: check.stroops,
    mode: "interactive_sim",
    proofBadge: "BN254 Groth16",
    authBadge: "ML-DSA-65",
    status: "Simulated (Sealed & Cleared)",
    txHash: undefined,
    commitmentPreview: buildSimulatedCommitment(
      check.agent.id,
      check.itemTitle,
      check.stroops,
      check.idempotencyKey,
    ),
    createdAt,
  };

  const nextAgents = state.agents.map((a) =>
    a.id === check.agent.id
      ? {
          ...a,
          usdcBalanceStroops: Math.max(0, a.usdcBalanceStroops - check.stroops),
          spentStroops: a.spentStroops + check.stroops,
          status: "Settled" as AgentStatus,
          lastBidStroops: check.stroops,
        }
      : a,
  );

  return {
    ok: true,
    order,
    state: {
      ...state,
      selectedAgentId: check.agent.id,
      agents: nextAgents,
      orders: [order, ...state.orders],
      seenOrderKeys: [...state.seenOrderKeys, check.idempotencyKey],
      orderSeq: nextSeq,
    },
  };
}

function safeStroops(raw?: string): number {
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

/**
 * Hydrates initial buying agents and real Mainnet settled orders from PublicState
 * (such as public/demo-state.json).
 */
export function hydrateBuyingStateFromSnapshot(
  snapshot: PublicState | null,
): BuyingDashboardState {
  const orderedIds = ["coder", "designer", "copywriter"];
  const snapshotAgents = new Map<string, BidView>();
  for (const a of snapshot?.agents ?? []) {
    snapshotAgents.set(a.agent, a);
  }

  // Sum real Mainnet spend per agent: winning auction settlement + x402 per-call micropayments
  const spentByAgent = new Map<string, number>();
  for (const id of orderedIds) spentByAgent.set(id, 0);

  const settledAuctions = snapshot?.auctions?.length
    ? snapshot.auctions
    : snapshot?.winner && snapshot?.winningBid
      ? [{ auctionId: snapshot.auctionId ?? 1, phase: snapshot.phase, winner: snapshot.winner, winningBid: snapshot.winningBid, settlementTx: snapshot.settlementTx, recordedAt: snapshot.recordedAt, agents: snapshot.agents }]
      : [];

  for (const auc of settledAuctions) {
    if (auc.winner && auc.winningBid) {
      const winStroops = safeStroops(auc.winningBid);
      for (const [id, view] of snapshotAgents.entries()) {
        if (view.bidder === auc.winner) {
          spentByAgent.set(id, (spentByAgent.get(id) ?? 0) + winStroops);
        }
      }
    }
  }

  for (const p of snapshot?.payments ?? []) {
    if (spentByAgent.has(p.agent)) {
      spentByAgent.set(p.agent, (spentByAgent.get(p.agent) ?? 0) + safeStroops(p.amount));
    }
  }

  const agents: BuyingAgent[] = orderedIds.map((id) => {
    const meta = AGENT_CATALOG[id];
    const view = snapshotAgents.get(id);
    const isWinner = Boolean(snapshot?.winner && view?.bidder === snapshot.winner);
    const status: AgentStatus =
      snapshot?.phase === "cleared"
        ? isWinner
          ? "Settled"
          : "Active"
        : view?.sealed
          ? "Bidding"
          : "Active";

    const spent = spentByAgent.get(id) ?? 0;

    return {
      id,
      name: meta.name,
      role: meta.role,
      blurb: meta.blurb,
      account:
        view?.bidder ||
        snapshot?.deployment?.contracts?.mldsaAccounts?.[id] ||
        meta.defaultAccount,
      usdcBalanceStroops: Math.max(0, meta.initialBalanceStroops - spent),
      spendCapStroops: meta.spendCapStroops,
      spentStroops: spent,
      mldsaVerified: view?.mldsaVerified ?? false,
      zkVerified: view?.zkVerified ?? false,
      status,
      lastBidStroops: view?.bidAmount ? safeStroops(view.bidAmount) : undefined,
      commitment: view?.commitment,
    };
  });

  const orders: PurchaseOrder[] = [];
  const seenOrderKeys: string[] = [];

  // Real Mainnet settled auction orders (Auction #2 + Auction #1)
  for (const auc of settledAuctions) {
    if (!auc.settlementTx || !auc.winningBid) continue;
    const winnerAgent =
      agents.find((a) => a.account === auc.winner) ?? agents[0];
    const key = `mainnet-auction-${auc.auctionId}-${auc.settlementTx}`;
    if (seenOrderKeys.includes(key)) continue;
    seenOrderKeys.push(key);
    const gigLabel = auc.gigTitle ? ` (${auc.gigTitle})` : "";
    orders.push({
      id: `mainnet-auction-${auc.auctionId}`,
      idempotencyKey: key,
      agentId: winnerAgent.id,
      agentName: winnerAgent.name,
      itemTitle: `Mainnet Auction #${auc.auctionId}${gigLabel} · Sealed-Bid Procurement`,
      vendor: "AgentVault Soroban Escrow (Circle USDC)",
      amountStroops: safeStroops(auc.winningBid),
      mode: "mainnet_verified",
      proofBadge: "BN254 Groth16",
      authBadge: "ML-DSA-65",
      status: "Settled on Mainnet",
      txHash: auc.settlementTx,
      commitmentPreview: auc.agents?.find((x) => x.bidder === auc.winner)?.commitment ?? winnerAgent.commitment,
      createdAt: auc.recordedAt ?? "2026-12-24T09:12:30.722Z",
    });
  }

  // Real Mainnet x402 per-call USDC micropayments
  for (let i = 0; i < (snapshot?.payments?.length ?? 0); i++) {
    const payment = snapshot!.payments[i];
    const meta = AGENT_CATALOG[payment.agent];
    const key = `mainnet-x402-${payment.txHash ?? i}`;
    seenOrderKeys.push(key);
    orders.push({
      id: `mainnet-x402-${i + 1}`,
      idempotencyKey: key,
      agentId: payment.agent,
      agentName: meta?.name ?? (payment.agent === "gateway" ? "x402 Gateway" : payment.agent),
      itemTitle: `x402 API Call · ${payment.route}`,
      vendor: "AgentVault x402 Gateway",
      amountStroops: safeStroops(payment.amount),
      mode: "mainnet_verified",
      proofBadge: "x402 Micropayment",
      authBadge: "x402 HTTP 402",
      status: "Settled on Mainnet",
      txHash: payment.txHash,
      createdAt: payment.at,
    });
  }

  return {
    selectedAgentId: DEFAULT_PRESET.agentId,
    selectedPresetId: DEFAULT_PRESET.id,
    agents,
    orders,
    seenOrderKeys,
    orderSeq: 0,
  };
}

export function getMainnetProofSummary(snapshot: PublicState | null): {
  contractId: string;
  usdcSac: string;
  settlementTx: string;
  isMainnet: boolean;
  networkLabel: string;
  explorerNetwork: "public" | "testnet";
} {
  const networkId = (
    snapshot?.network ??
    snapshot?.deployment?.network ??
    "stellar:pubnet"
  ).toLowerCase();
  const isMainnet =
    networkId === "stellar:pubnet" ||
    networkId === "pubnet" ||
    networkId === "mainnet";
  return {
    contractId:
      snapshot?.deployment?.contracts?.agentVault ?? MAINNET_CONTRACT_ID,
    usdcSac:
      snapshot?.deployment?.contracts?.usdcSac ??
      snapshot?.deployment?.officialUsdcSac ??
      MAINNET_USDC_SAC,
    settlementTx: snapshot?.settlementTx ?? MAINNET_SETTLEMENT_TX,
    isMainnet,
    networkLabel: isMainnet ? "Stellar Mainnet" : "Stellar Testnet",
    explorerNetwork: isMainnet ? "public" : "testnet",
  };
}


export interface WalkthroughStep {
  step: number;
  title: string;
  shortTitle: string;
  detail: string;
  judgeTip: string;
  tag: string;
}

export const GUIDED_WALKTHROUGH_STEPS: readonly WalkthroughStep[] = [
  {
    step: 1,
    title: "Set Task & Spend Cap",
    shortTitle: "Task & Cap",
    detail: "Choose a buying agent, pick a one-tap preset or custom item, and enforce a hard USDC spend cap.",
    judgeTip: "Try clicking any preset card below — the spend-cap guard updates live in integer stroops.",
    tag: "Policy Guard",
  },
  {
    step: 2,
    title: "Sealed-Bid ZK Proof",
    shortTitle: "Sealed ZK Bids",
    detail: "Competing agents submit hidden commitments with BN254 Groth16 proofs so rivals cannot peek or undercut.",
    judgeTip: "In Mainnet Auction #1, Designer (0.042), Copywriter (0.037), and Coder (0.031) all submitted verified ZK bids.",
    tag: "BN254 Groth16",
  },
  {
    step: 3,
    title: "On-Chain Settlement",
    shortTitle: "Settlement",
    detail: "Soroban clears the winning bid automatically using ML-DSA-65 post-quantum smart accounts.",
    judgeTip: "Click 'Verify Live on Mainnet' in the top bar to query Stellar Horizon directly — no wallet required.",
    tag: "ML-DSA-65",
  },
  {
    step: 4,
    title: "Purchase Confirmed & Receipt",
    shortTitle: "Receipt",
    detail: "The buyer receives a friendly Purchase Confirmed card alongside a verifiable Circle USDC & x402 receipt.",
    judgeTip: "Execute a simulated buy below to see the Purchase Confirmed card update alongside real Mainnet receipts.",
    tag: "x402 USDC",
  },
] as const;

export function clampWalkthroughStep(
  index: number,
  total: number = GUIDED_WALKTHROUGH_STEPS.length,
): number {
  if (!Number.isFinite(index) || total <= 0) return 0;
  const floored = Math.floor(index);
  if (floored < 0) return 0;
  if (floored >= total) return total - 1;
  return floored;
}

export function nextWalkthroughStep(
  current: number,
  direction: "prev" | "next",
  total: number = GUIDED_WALKTHROUGH_STEPS.length,
): number {
  const safe = clampWalkthroughStep(current, total);
  return clampWalkthroughStep(direction === "next" ? safe + 1 : safe - 1, total);
}

export interface PurchaseConfirmation {
  headline: string;
  thankYouNote: string;
  orderId: string;
  agentName: string;
  itemTitle: string;
  vendor: string;
  amountFormatted: string;
  mode: "mainnet_verified" | "interactive_sim";
  proofBadge: string;
  authBadge: string;
  txHash?: string;
  commitmentPreview?: string;
  createdAt: string;
}

export function buildPurchaseConfirmation(order: PurchaseOrder): PurchaseConfirmation {
  const isMainnet = order.mode === "mainnet_verified";
  return {
    headline: isMainnet ? "Purchase Confirmed · Settled on Stellar Mainnet" : "Thank You — Simulated Purchase Confirmed",
    thankYouNote: isMainnet
      ? `Thank you for your order. ${order.agentName} completed this sealed-bid purchase in real Circle USDC on Stellar Mainnet.`
      : `Thank you for testing AgentVault. ${order.agentName} cleared this simulated sealed-bid order within its USDC spend cap.`,
    orderId: order.id,
    agentName: order.agentName,
    itemTitle: order.itemTitle,
    vendor: order.vendor,
    amountFormatted: formatStroops(order.amountStroops, isMainnet ? "Circle USDC" : "USDC"),
    mode: order.mode,
    proofBadge: order.proofBadge,
    authBadge: order.authBadge,
    txHash: isMainnet ? order.txHash : undefined,
    commitmentPreview: order.commitmentPreview,
    createdAt: order.createdAt,
  };
}


// ============================================================================
// Compact dropdown / accordion state (all collapsed by default)
// ============================================================================

export const DASHBOARD_DISCLOSURES = [
  "walkthrough",
  "compareAgents",
  "customizeOrder",
  "receiptDetails",
  "x402Receipts",
  "mainnetContracts",
] as const;

export type DisclosureId = (typeof DASHBOARD_DISCLOSURES)[number];
export type DisclosureState = Record<DisclosureId, boolean>;

/** Every dropdown/accordion starts collapsed so the dashboard stays compact. */
export function defaultDisclosureState(): DisclosureState {
  return {
    walkthrough: false,
    compareAgents: false,
    customizeOrder: false,
    receiptDetails: false,
    x402Receipts: false,
    mainnetContracts: false,
  };
}

export function isDisclosureId(value: unknown): value is DisclosureId {
  return (
    typeof value === "string" &&
    (DASHBOARD_DISCLOSURES as readonly string[]).includes(value)
  );
}

/** Toggles one disclosure; unknown ids leave the state unchanged (returns a new object). */
export function toggleDisclosure(
  state: DisclosureState,
  id: unknown,
  forceOpen?: boolean,
): DisclosureState {
  if (!isDisclosureId(id)) return { ...state };
  const next = typeof forceOpen === "boolean" ? forceOpen : !state[id];
  return { ...state, [id]: next };
}

export function collapseAllDisclosures(): DisclosureState {
  return defaultDisclosureState();
}

export function countOpenDisclosures(state: DisclosureState): number {
  return DASHBOARD_DISCLOSURES.filter((id) => state[id] === true).length;
}

export interface LedgerPartition {
  /** Mainnet Auction settlement(s) plus any newly executed simulated orders. */
  featured: PurchaseOrder[];
  /** x402 per-call Circle USDC micropayment receipts (tucked behind a dropdown). */
  x402: PurchaseOrder[];
  x402TotalStroops: number;
}

export function partitionLedgerOrders(orders: readonly PurchaseOrder[]): LedgerPartition {
  const featured: PurchaseOrder[] = [];
  const x402: PurchaseOrder[] = [];
  let x402TotalStroops = 0;
  for (const order of orders) {
    if (order.proofBadge === "x402 Micropayment") {
      x402.push(order);
      const amt = Number.isFinite(order.amountStroops) ? Math.max(0, Math.floor(order.amountStroops)) : 0;
      x402TotalStroops += amt;
    } else {
      featured.push(order);
    }
  }
  return { featured, x402, x402TotalStroops };
}

export function x402ReceiptsSummaryLabel(partition: LedgerPartition): string {
  const n = partition.x402.length;
  return `x402 Micropayment Receipts (${n} · ${formatStroops(partition.x402TotalStroops)} total)`;
}
