import { useState } from "react";
import {
  MAINNET_AUCTION_TXS,
  MAINNET_CONTRACT_ID,
  MAINNET_SETTLEMENT_TX,
  formatLocal,
  formatUtc,
  shortHash,
  verifyAllMainnetTxs,
  type TxResult,
} from "./mainnetVerifier";

export { MAINNET_AUCTION_TXS };

type VerifyState =
  | { status: "idle" }
  | { status: "loading" }
  | {
      status: "done";
      results: TxResult[];
      verifiedCount: number;
      totalCount: number;
      allOk: boolean;
      contractError?: string;
      checkedAt: Date;
    };

interface MainnetProofBarProps {
  contractId?: string;
  settlementTx?: string;
  networkLabel?: string;
  explorerNetwork?: "public" | "testnet";
  isMainnet?: boolean;
}

/**
 * Compact, high-trust Top Stellar Mainnet Proof Bar with 1-click Copy,
 * Stellar Expert links, and 1-Click Live Mainnet Horizon Verifier.
 */
export function MainnetVerify({
  contractId = MAINNET_CONTRACT_ID,
  settlementTx = MAINNET_SETTLEMENT_TX,
  networkLabel = "Stellar Mainnet",
  explorerNetwork = "public",
  isMainnet = true,
}: MainnetProofBarProps) {
  const [state, setState] = useState<VerifyState>({ status: "idle" });
  const [copied, setCopied] = useState(false);

  async function verify() {
    setState({ status: "loading" });
    const summary = await verifyAllMainnetTxs({ contractId });
    setState({
      status: "done",
      results: summary.results,
      verifiedCount: summary.verifiedCount,
      totalCount: summary.totalCount,
      allOk: summary.allOk,
      contractError: summary.contractCheck.ok ? undefined : summary.contractCheck.error,
      checkedAt: new Date(),
    });
  }

  async function copyContract() {
    try {
      await navigator.clipboard.writeText(contractId);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  const loading = state.status === "loading";
  const contractUrl = `https://stellar.expert/explorer/${explorerNetwork}/contract/${contractId}`;
  const settlementUrl = `https://stellar.expert/explorer/${explorerNetwork}/tx/${settlementTx}`;

  return (
    <section className="proof-bar-wrap" aria-label="Stellar Mainnet proof and live verifier">
      <div className="proof-bar">
        <div className="proof-bar-left">
          <span className="live-pill">
            <span className="live-dot" aria-hidden="true" />
            {networkLabel} · Live
          </span>

          <div className="proof-chip">
            <span className="proof-chip-label">Contract</span>
            <a href={contractUrl} target="_blank" rel="noreferrer" title={contractId}>
              {shortHash(contractId)}
            </a>
            <button
              type="button"
              className="icon-copy-btn"
              onClick={copyContract}
              aria-label="Copy Stellar Mainnet contract address"
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </div>

          <div className="proof-chip">
            <span className="proof-chip-label">Settlement</span>
            <a href={settlementUrl} target="_blank" rel="noreferrer" title={settlementTx}>
              {shortHash(settlementTx)}
            </a>
          </div>
        </div>

        <div className="proof-bar-right">
          {isMainnet && (
            <button
              type="button"
              className="verify-button"
              onClick={verify}
              disabled={loading}
            >
              {loading
                ? "Verifying Mainnet…"
                : state.status === "done"
                  ? `${state.verifiedCount}/${state.totalCount} Verified · Re-check`
                  : "Verify Live on Mainnet"}
            </button>
          )}
        </div>
      </div>

      {state.status === "done" && (
        <div className="verify-panel" role="status" aria-live="polite">
          <div className="verify-panel-head">
            <p className={state.allOk ? "verify-summary ok" : "verify-summary warn"}>
              {state.allOk
                ? `${state.verifiedCount}/${state.totalCount} Verified Live on Stellar Mainnet`
                : `${state.verifiedCount}/${state.totalCount} verified live on Stellar Mainnet`}
              <span className="muted small">
                {" "}
                · checked {state.checkedAt.toLocaleTimeString()} · direct Horizon read-only check
              </span>
            </p>
            <button
              type="button"
              className="ghost-btn small"
              onClick={() => setState({ status: "idle" })}
            >
              Hide
            </button>
          </div>

          {state.contractError && <p className="error small">{state.contractError}</p>}

          <ul className="verify-list">
            {state.results.map((r) => (
              <li key={r.hash} className={r.ok ? "verify-item ok" : "verify-item fail"}>
                <div className="verify-item-head">
                  <strong>{r.label}</strong>
                  {r.ok ? (
                    <span className="badge ok">successful: true</span>
                  ) : (
                    <span className="badge bad">
                      {r.successful === false ? "successful: false" : "Not verified"}
                    </span>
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
                    <dt>Local</dt>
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
                  {shortHash(r.hash)} on Stellar Expert ↗
                </a>
              </li>
            ))}
          </ul>

          {!state.allOk && (
            <p className="muted small" style={{ marginTop: 10 }}>
              Some transactions could not be confirmed right now. You can open each Stellar Expert
              link directly or click Re-check.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
