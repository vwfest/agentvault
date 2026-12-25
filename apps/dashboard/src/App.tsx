import { useEffect, useMemo, useState } from "react";
import { connectWallet, detectWallets, type WalletKind, type WalletSession } from "./wallet";
import { MainnetVerify } from "./MainnetVerify";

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
  /** "stellar:pubnet" for the Stellar Mainnet snapshot; absent or "stellar:testnet" for Testnet. */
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
};


/**
 * Returns the live gateway state URL, or null when running on a static host.
 * Local dev (localhost / 127.0.0.1 / ::1) polls the local x402 gateway. A live
 * API can be configured explicitly with VITE_PUBLIC_STATE_URL. Every other host
 * (for example the static Render site) reads the bundled snapshot directly, so
 * no request is made to /api/public/state and the console stays free of 404s.
 */
function liveStateUrl(): string | null {
  const configured = (import.meta.env.VITE_PUBLIC_STATE_URL as string | undefined)?.trim();
  if (configured) return configured;
  const host = window.location.hostname;
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
    return "/api/public/state";
  }
  return null;
}

/**
 * Reads live state from the local x402 gateway when it is running. On a static
 * host (no gateway), uses the recorded demo snapshot bundled at
 * demo-state.json (currently the live Stellar Mainnet Auction #1 in Circle USDC),
 * so the dashboard still shows the latest recorded auction.
 */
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
      // Gateway not reachable; use the recorded snapshot.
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
  const networkId = (state?.network ?? state?.deployment?.network ?? "stellar:testnet").toLowerCase();
  const isMainnet = networkId === "stellar:pubnet" || networkId === "pubnet" || networkId === "mainnet";
  const explorerNetwork = isMainnet ? "public" : "testnet";
  const networkLabel = isMainnet ? "Stellar Mainnet" : "Stellar Testnet";
  const tokenSymbol = isMainnet ? "Circle USDC" : "USDC";
  const explorer = (id?: string) =>
    id ? `https://stellar.expert/explorer/${explorerNetwork}/contract/${id}` : undefined;
  const txExplorer = (hash?: string) =>
    hash ? `https://stellar.expert/explorer/${explorerNetwork}/tx/${hash}` : undefined;
  const amount = (value?: string) => formatAmount(value, tokenSymbol);
  const tokenContract = contracts?.testUsdc ?? contracts?.usdcSac;
  const settledAt = state?.recordedAt ?? "2026-12-24T07:54:05Z";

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
          <p className="eyebrow">{networkLabel}{isMainnet ? " · Circle USDC" : ""} · x402 · ML-DSA-65 · Groth16</p>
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
              <p className="muted">{session.network ?? (isMainnet ? "PUBLIC" : "TESTNET")}</p>
            </>
          ) : (
            <>
              <p className="muted">Connect Freighter or Varial to inspect {networkLabel} as yourself.</p>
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
          Showing the recorded live demo on {networkLabel}
          {isMainnet ? " in real Circle USDC" : ""} (Auction #{state.auctionId ?? state.deployment?.auctionId}, settled{" "}
          {new Date(settledAt).toLocaleString()}). Every contract and transaction below links to Stellar Expert.
        </p>
      )}

      {isMainnet && <MainnetVerify />}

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
          <strong>{amount(state?.winningBid)}</strong>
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
                      ? amount(agent.bidAmount)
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
                  <span>{amount(payment.amount)}</span>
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
              {isMainnet ? "Circle USDC" : "Demo USDC"}{" "}
              {tokenContract ? (
                <a href={explorer(tokenContract)} target="_blank" rel="noreferrer">
                  {short(tokenContract)}
                </a>
              ) : (
                "—"
              )}
            </li>
            <li>
              {isMainnet ? "Official Circle USDC SAC (Mainnet) " : "Official Testnet USDC SAC "}
              {state?.deployment?.officialUsdcSac ? (
                <a href={explorer(state.deployment.officialUsdcSac)} target="_blank" rel="noreferrer">
                  {short(state.deployment.officialUsdcSac)}
                </a>
              ) : (
                short("CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA")
              )}
            </li>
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

function formatAmount(value?: string, symbol = "USDC"): string {
  if (!value) return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  return `${(n / 10_000_000).toFixed(3)} ${symbol}`;
}
