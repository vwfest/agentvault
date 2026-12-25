import { useState } from "react";

/**
 * The five core Stellar Mainnet Auction #1 transactions (Circle USDC):
 * creation, the three sealed ZK bids, and settlement.
 */
export const MAINNET_AUCTION_TXS: { label: string; hash: string }[] = [
  { label: "Auction #1 creation", hash: "74ea109e493252372ecd15d11f8a5952f49c60d5c6131d78d16dba559a9b635f" },
  { label: "Designer sealed bid", hash: "0a0d4812cc78e82b5d6fbdc5ad71e95f60f181ecd95e77c2fa87a712dcbdd7de" },
  { label: "Coder sealed bid", hash: "8ce55094479d5d074cb408f4677b29c53cd6050296f337a4765dd6713e59d3ac" },
  { label: "Copywriter sealed bid", hash: "02050ce493c6ee649822acee0730e079c0ffc0f5cd4755699a50ea16293754b8" },
  { label: "Settlement (Circle USDC)", hash: "9f42638ae3c4e1deb02b428e0d646423b7e15b4d99a6d5bae7b7fe54002a6223" },
];

const HORIZON = "https://horizon.stellar.org";

type TxResult = {
  label: string;
  hash: string;
  ok: boolean;
  ledger?: number;
  createdAt?: string;
  successful?: boolean;
  error?: string;
};

type VerifyState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; results: TxResult[]; checkedAt: Date };

async function fetchTx(entry: { label: string; hash: string }): Promise<TxResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`${HORIZON}/transactions/${entry.hash}`, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (response.status === 429) {
      return { ...entry, ok: false, error: "Rate limited by Horizon. Please try again in a moment." };
    }
    if (response.status === 404) {
      return { ...entry, ok: false, error: "Transaction not found on Stellar Mainnet." };
    }
    if (!response.ok) {
      return { ...entry, ok: false, error: `Horizon returned HTTP ${response.status}.` };
    }
    const body = (await response.json()) as { ledger?: number; created_at?: string; successful?: boolean };
    const successful = body.successful === true;
    return {
      ...entry,
      ok: successful,
      ledger: body.ledger,
      createdAt: body.created_at,
      successful,
      error: successful ? undefined : "Transaction was included but not successful.",
    };
  } catch (error) {
    const aborted = error instanceof DOMException && error.name === "AbortError";
    return {
      ...entry,
      ok: false,
      error: aborted
        ? "Timed out reaching Stellar Mainnet Horizon."
        : "Could not reach Stellar Mainnet Horizon. Check your connection and try again.",
    };
  } finally {
    clearTimeout(timer);
  }
}

function shortHash(value: string): string {
  return `${value.slice(0, 8)}…${value.slice(-6)}`;
}

function formatUtc(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().replace("T", " ").replace(".000Z", " UTC").replace(/Z$/, " UTC");
}

function formatLocal(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

/**
 * Read-only, no-wallet check: asks Stellar Mainnet Horizon directly from the
 * browser whether each Auction #1 transaction is live and successful.
 */
export function MainnetVerify() {
  const [state, setState] = useState<VerifyState>({ status: "idle" });

  async function verify() {
    setState({ status: "loading" });
    const results = await Promise.all(MAINNET_AUCTION_TXS.map(fetchTx));
    setState({ status: "done", results, checkedAt: new Date() });
  }

  const loading = state.status === "loading";
  const results = state.status === "done" ? state.results : [];
  const verified = results.filter((r) => r.ok).length;
  const total = MAINNET_AUCTION_TXS.length;
  const allOk = state.status === "done" && verified === total;

  return (
    <section className="verify" aria-labelledby="verify-title">
      <div className="verify-head">
        <div>
          <h2 id="verify-title">Live on Stellar Mainnet</h2>
          <p className="muted small">
            Read-only check straight from Stellar Mainnet Horizon. No wallet needed.
          </p>
        </div>
        <button type="button" className="verify-button" onClick={verify} disabled={loading}>
          {loading ? "Checking Mainnet…" : state.status === "done" ? "Verify again" : "Verify Live on Mainnet"}
        </button>
      </div>

      {state.status === "done" && (
        <div className="verify-panel" role="status" aria-live="polite">
          <p className={allOk ? "verify-summary ok" : "verify-summary warn"}>
            {allOk
              ? `${verified}/${total} Verified Live on Stellar Mainnet`
              : `${verified}/${total} verified live on Stellar Mainnet`}
            <span className="muted small"> · checked {state.checkedAt.toLocaleTimeString()}</span>
          </p>
          <ul className="verify-list">
            {results.map((r) => (
              <li key={r.hash} className={r.ok ? "verify-item ok" : "verify-item fail"}>
                <div className="verify-item-head">
                  <strong>{r.label}</strong>
                  {r.ok ? (
                    <span className="badge ok">successful: true</span>
                  ) : (
                    <span className="badge bad">{r.successful === false ? "successful: false" : "Not verified"}</span>
                  )}
                </div>
                <dl className="verify-meta">
                  <div>
                    <dt>Ledger</dt>
                    <dd>{r.ledger ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>Time (UTC)</dt>
                    <dd>{formatUtc(r.createdAt)}</dd>
                  </div>
                  <div>
                    <dt>Time (local)</dt>
                    <dd>{formatLocal(r.createdAt)}</dd>
                  </div>
                </dl>
                {r.error && <p className="error small">{r.error}</p>}
                <a
                  href={`https://stellar.expert/explorer/public/tx/${r.hash}`}
                  target="_blank"
                  rel="noreferrer"
                  title={r.hash}
                >
                  {shortHash(r.hash)} on Stellar Expert
                </a>
              </li>
            ))}
          </ul>
          {!allOk && (
            <p className="muted small">
              Some transactions could not be confirmed right now. You can still open each Stellar Expert link, or press
              “Verify again”.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
