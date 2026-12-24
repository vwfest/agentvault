import { useEffect, useMemo, useState } from "react";
import { connectWallet, detectWallets, type WalletKind, type WalletSession } from "./wallet";

type BidView = {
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
};

type PaymentReceipt = {
  agent: string;
  route: string;
  amount: string;
  txHash?: string;
  at: string;
};

type PublicState = {
  phase: string;
  auctionId: number | null;
  winner?: string;
  winningBid?: string;
  settlementTx?: string;
  agents: BidView[];
  payments: PaymentReceipt[];
  notes: string[];
  staticSnapshot?: boolean;
  deployment?: {
    contracts?: {
      agentVault?: string;
      testUsdc?: string;
      mldsaAccounts?: Record<string, string>;
    };
    officialUsdcSac?: string;
    transactions?: Record<string, string>;
    auctionId?: number;
  };
};


/**
 * Reads live state from the local x402 gateway when it is running. On a static
 * host (no gateway), falls back to the recorded Stellar Testnet demo snapshot
 * bundled at demo-state.json, so the dashboard still shows the latest recorded auction.
 */
async function loadPublicState(): Promise<PublicState | null> {
  try {
    const response = await fetch("/api/public/state", { headers: { accept: "application/json" } });
    const type = response.headers.get("content-type") ?? "";
    if (response.ok && type.includes("application/json")) {
      return (await response.json()) as PublicState;
    }
  } catch {
    // Gateway not reachable; use the recorded snapshot.
  }
  try {
    const snapshot = await fetch("./demo-state.json", { cache: "no-cache" });
    if (!snapshot.ok) return null;
    return (await snapshot.json()) as PublicState;
  } catch {
    return null;
  }
}

const AGENT_META: Record<string, { title: string; blurb: string }> = {
  designer: { title: "Designer", blurb: "Brand system, layout, visual direction" },
  coder: { title: "Coder", blurb: "Implementation, contracts, integration" },
  copywriter: { title: "Copywriter", blurb: "Launch copy, listing, narrative" },
};

export function App() {
  const [state, setState] = useState<PublicState | null>(null);
  const [wallets, setWallets] = useState<WalletKind[]>([]);
  const [session, setSession] = useState<WalletSession | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const body = await loadPublicState();
        if (body && !cancelled) setState(body);
      } catch {
        // Gateway may still be starting.
      }
    };
    load();
    const id = setInterval(load, 2500);
    detectWallets().then(setWallets).catch(() => setWallets([]));
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  const contracts = state?.deployment?.contracts;
  const explorer = (id?: string) =>
    id ? `https://stellar.expert/explorer/testnet/contract/${id}` : undefined;
  const txExplorer = (hash?: string) =>
    hash ? `https://stellar.expert/explorer/testnet/tx/${hash}` : undefined;

  const phaseLabel = useMemo(() => {
    switch (state?.phase) {
      case "commit":
        return "Sealed bidding";
      case "reveal":
        return "Reveal window";
      case "cleared":
        return "Settled";
      case "cancelled":
        return "Refunded";
      default:
        return "Waiting for demo";
    }
  }, [state?.phase]);

  async function onConnect(kind: WalletKind) {
    setBusy(true);
    setWalletError(null);
    try {
      setSession(await connectWallet(kind));
    } catch (error) {
      setWalletError(error instanceof Error ? error.message : "Wallet connection failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <header className="hero">
        <div>
          <p className="eyebrow">Stellar Testnet · x402 · ML-DSA-65 · Groth16</p>
          <h1>AgentVault</h1>
          <p className="tagline">
            Sealed-bid AI agent marketplace with post-quantum security and zero-knowledge bid proofs on Stellar.
          </p>
        </div>
        <div className="wallet-card">
          <p className="wallet-label">Wallet</p>
          {session ? (
            <>
              <p className="wallet-kind">{session.kind === "varial" ? "Varial" : "Freighter"}</p>
              <code>{short(session.address)}</code>
              <p className="muted">{session.network ?? "TESTNET"}</p>
            </>
          ) : (
            <>
              <p className="muted">Connect Freighter or Varial to inspect Testnet as yourself.</p>
              <div className="wallet-actions">
                <button disabled={busy} onClick={() => onConnect("varial")}>
                  Connect Varial
                </button>
                <button disabled={busy} className="secondary" onClick={() => onConnect("freighter")}>
                  Connect Freighter
                </button>
              </div>
              {wallets.length === 0 && (
                <p className="muted small">No browser wallet detected yet. The live demo still runs from the CLI.</p>
              )}
              {walletError && <p className="error">{walletError}</p>}
            </>
          )}
        </div>
      </header>

      {state?.staticSnapshot && (
        <p className="snapshot-note">
          Showing the recorded live demo on Stellar Testnet (Auction #{state.auctionId ?? state.deployment?.auctionId}, settled{" "}
          {new Date("2026-12-24T07:54:05Z").toLocaleString()}). Every contract and transaction below links to Stellar Expert.
        </p>
      )}

      <section className="status-row">
        <article>
          <span>Phase</span>
          <strong>{phaseLabel}</strong>
        </article>
        <article>
          <span>Auction</span>
          <strong>{state?.auctionId ?? state?.deployment?.auctionId ?? "—"}</strong>
        </article>
        <article>
          <span>Winner</span>
          <strong>{state?.winner ? short(state.winner) : "—"}</strong>
        </article>
        <article>
          <span>Winning bid</span>
          <strong>{formatAmount(state?.winningBid)}</strong>
        </article>
      </section>

      <section className="agents">
        {(state?.agents ?? fallbackAgents()).map((agent) => {
          const meta = AGENT_META[agent.agent] ?? { title: agent.agent, blurb: "" };
          return (
            <article key={agent.agent} className="agent-card">
              <div className="agent-head">
                <h2>{meta.title}</h2>
                <div className="badge-row">
                  <span className={agent.mldsaVerified ? "badge ok" : "badge"}>
                    {agent.mldsaVerified ? "ML-DSA-65 Verified" : "Awaiting signature"}
                  </span>
                  <span className={agent.zkVerified ? "badge ok" : "badge"}>
                    {agent.zkVerified ? "ZK Groth16 Verified" : "Awaiting ZK proof"}
                  </span>
                </div>
              </div>
              <p className="muted">{meta.blurb}</p>
              <dl>
                <div>
                  <dt>Account</dt>
                  <dd>{agent.bidder ? short(agent.bidder) : "—"}</dd>
                </div>
                <div>
                  <dt>Bid</dt>
                  <dd>
                    {agent.revealed
                      ? formatAmount(agent.bidAmount)
                      : agent.sealed
                        ? "Sealed"
                        : "Not submitted"}
                  </dd>
                </div>
                <div>
                  <dt>Commitment</dt>
                  <dd>{agent.commitment ? short(agent.commitment) : "—"}</dd>
                </div>
              </dl>
            </article>
          );
        })}
      </section>

      <section className="split">
        <article className="panel">
          <h2>x402 payment receipts</h2>
          {(state?.payments?.length ?? 0) === 0 ? (
            <p className="muted">Per-call USDC micropayments will appear here as agents query the marketplace.</p>
          ) : (
            <ul className="receipts">
              {state!.payments.map((payment, index) => (
                <li key={`${payment.at}-${index}`}>
                  <strong>{payment.agent}</strong>
                  <span>{payment.route}</span>
                  <span>{formatAmount(payment.amount)}</span>
                  <span className="muted">{new Date(payment.at).toLocaleTimeString()}</span>
                  {payment.txHash && (
                    <a href={txExplorer(payment.txHash)} target="_blank" rel="noreferrer">
                      {short(payment.txHash)}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
        </article>
        <article className="panel">
          <h2>Settlement</h2>
          <p>
            {state?.settlementTx ? (
              <a href={txExplorer(state.settlementTx)} target="_blank" rel="noreferrer">
                {state.settlementTx}
              </a>
            ) : (
              <span className="muted">The winning agent is paid in USDC as soon as the auction clears.</span>
            )}
          </p>
          <h3>Contracts</h3>
          <ul className="contracts">
            <li>
              Auction{" "}
              {contracts?.agentVault ? (
                <a href={explorer(contracts.agentVault)} target="_blank" rel="noreferrer">
                  {short(contracts.agentVault)}
                </a>
              ) : (
                "—"
              )}
            </li>
            <li>
              Demo USDC{" "}
              {contracts?.testUsdc ? (
                <a href={explorer(contracts.testUsdc)} target="_blank" rel="noreferrer">
                  {short(contracts.testUsdc)}
                </a>
              ) : (
                "—"
              )}
            </li>
            <li>Official Testnet USDC SAC {short(state?.deployment?.officialUsdcSac ?? "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA")}</li>
            {contracts?.mldsaAccounts &&
              Object.entries(contracts.mldsaAccounts).map(([role, id]) => (
                <li key={role}>
                  {(AGENT_META[role]?.title ?? role)} ML-DSA-65 account{" "}
                  <a href={explorer(id)} target="_blank" rel="noreferrer">
                    {short(id)}
                  </a>
                </li>
              ))}
          </ul>
          <p className="muted small">
            <a href="https://github.com/vwfest/agentvault" target="_blank" rel="noreferrer">
              Source code on GitHub
            </a>
          </p>
        </article>
      </section>
    </div>
  );
}

function fallbackAgents(): BidView[] {
  return ["designer", "coder", "copywriter"].map((agent) => ({
    agent,
    bidder: "",
    sealed: false,
    revealed: false,
    mldsaVerified: false,
  }));
}

function short(value: string): string {
  if (value.length <= 16) return value;
  return `${value.slice(0, 8)}…${value.slice(-6)}`;
}

function formatAmount(value?: string): string {
  if (!value) return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  return `${(n / 10_000_000).toFixed(3)} USDC`;
}
