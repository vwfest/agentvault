export type AgentName = "designer" | "coder" | "copywriter";

export type PaymentReceipt = {
  agent: string;
  route: string;
  amount: string;
  asset: string;
  txHash?: string;
  payer?: string;
  at: string;
};

export type BidView = {
  agent: AgentName;
  bidder: string;
  sealed: boolean;
  revealed: boolean;
  commitment?: string;
  encryptedBid?: string;
  mldsaPubkeyHash?: string;
  mldsaSigHash?: string;
  mldsaVerified: boolean;
  zkVerified?: boolean;
  zkProofHash?: string;
  bidAmount?: string;
  role?: string;
};

export type DemoState = {
  network: string;
  auctionId: number | null;
  phase: "idle" | "commit" | "reveal" | "cleared" | "cancelled";
  contracts: Record<string, string>;
  agents: BidView[];
  payments: PaymentReceipt[];
  settlementTx?: string;
  winner?: string;
  winningBid?: string;
  notes: string[];
};

const state: DemoState = {
  network: "stellar:testnet",
  auctionId: null,
  phase: "idle",
  contracts: {},
  agents: [
    emptyAgent("designer"),
    emptyAgent("coder"),
    emptyAgent("copywriter"),
  ],
  payments: [],
  notes: [],
};

function emptyAgent(agent: AgentName): BidView {
  return {
    agent,
    bidder: "",
    sealed: false,
    revealed: false,
    mldsaVerified: false,
  };
}

export function getState(): DemoState {
  return state;
}

export function patchState( partial: Partial<DemoState>): DemoState {
  Object.assign(state, partial);
  return state;
}

export function upsertAgent(update: Partial<BidView> & { agent: AgentName }): void {
  const idx = state.agents.findIndex((a) => a.agent === update.agent);
  if (idx >= 0) {
    state.agents[idx] = { ...state.agents[idx], ...update };
  }
}

export function addPayment(receipt: PaymentReceipt): void {
  state.payments.unshift(receipt);
}

export function addNote(note: string): void {
  state.notes.unshift(`${new Date().toISOString()} ${note}`);
  state.notes = state.notes.slice(0, 40);
}
