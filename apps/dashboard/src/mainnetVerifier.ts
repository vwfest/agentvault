/**
 * Pure, testable Stellar Mainnet verifier for AgentVault.
 * Read-only, no wallet required: verifies contract ID integrity and queries
 * Stellar Mainnet Horizon for the 5 core Auction #1 Circle USDC transactions.
 */

export const MAINNET_CONTRACT_ID =
  "CC5QE6SKSTFBHUFT7N2ERVHZIRQ62K6LV2EP5KZ2NHWEB57PRFJWNMTN" as const;

export const MAINNET_USDC_SAC =
  "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75" as const;

export const MAINNET_SETTLEMENT_TX =
  "9f42638ae3c4e1deb02b428e0d646423b7e15b4d99a6d5bae7b7fe54002a6223" as const;

export const MAINNET_AUCTION_2_SETTLEMENT_TX =
  "befe80be249e8d4d31109772fd251e2a5f7de4b8015964e987e97e4e87b49ad0" as const;

export const HORIZON_MAINNET_URL = "https://horizon.stellar.org";

export interface MainnetTxEntry {
  label: string;
  hash: string;
}

/**
 * The five core Stellar Mainnet Auction #1 transactions (Circle USDC):
 * creation, the three sealed ZK bids, and settlement.
 */
export const MAINNET_AUCTION_TXS: readonly MainnetTxEntry[] = [
  {
    label: "Auction #1 creation",
    hash: "74ea109e493252372ecd15d11f8a5952f49c60d5c6131d78d16dba559a9b635f",
  },
  {
    label: "Designer sealed bid",
    hash: "0a0d4812cc78e82b5d6fbdc5ad71e95f60f181ecd95e77c2fa87a712dcbdd7de",
  },
  {
    label: "Coder sealed bid",
    hash: "8ce55094479d5d074cb408f4677b29c53cd6050296f337a4765dd6713e59d3ac",
  },
  {
    label: "Copywriter sealed bid",
    hash: "02050ce493c6ee649822acee0730e079c0ffc0f5cd4755699a50ea16293754b8",
  },
  {
    label: "Auction #1 settlement (0.031 USDC)",
    hash: MAINNET_SETTLEMENT_TX,
  },
  {
    label: "Auction #2 creation",
    hash: "da7082c78fb8204612a1f04d83a88df3fb932c0ac549d64c891220a271a0459f",
  },
  {
    label: "A2 Designer sealed bid",
    hash: "12851a9adda810fc1aafaf8212e913025b5b56fa7942658ebb43a884786169d1",
  },
  {
    label: "A2 Coder sealed bid",
    hash: "89b08de3cb529a9d97ecc9bfc05237304bc52a5db0dd0ef80484e33ff003c671",
  },
  {
    label: "A2 Copywriter sealed bid",
    hash: "b9bba59ef9895a9a9751d308c6167794d0518f1c3258e99ebffeecd062e74531",
  },
  {
    label: "Auction #2 settlement (0.028 USDC)",
    hash: MAINNET_AUCTION_2_SETTLEMENT_TX,
  },
] as const;

export interface TxResult {
  label: string;
  hash: string;
  ok: boolean;
  ledger?: number;
  createdAt?: string;
  successful?: boolean;
  error?: string;
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const STELLAR_CONTRACT_RE = /^C[A-Z2-7]{55}$/;
const HEX_TX_HASH_RE = /^[0-9a-f]{64}$/i;

export function isValidStellarContractId(id: unknown): id is string {
  return typeof id === "string" && STELLAR_CONTRACT_RE.test(id);
}

export function isValidTxHash(hash: unknown): hash is string {
  return typeof hash === "string" && HEX_TX_HASH_RE.test(hash);
}

export function verifyContractIdIntegrity(
  candidate: unknown,
  expected: string = MAINNET_CONTRACT_ID,
): { ok: true; contractId: string } | { ok: false; error: string } {
  if (!isValidStellarContractId(candidate)) {
    return {
      ok: false,
      error: "Invalid Stellar Soroban contract ID format (expected 56-char C... strkey).",
    };
  }
  if (candidate !== expected) {
    return {
      ok: false,
      error: `Contract ID mismatch: expected ${shortHash(expected)}, got ${shortHash(candidate)}.`,
    };
  }
  return { ok: true, contractId: candidate };
}

export function parseHorizonTxPayload(
  entry: MainnetTxEntry,
  raw: unknown,
): TxResult {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ...entry,
      ok: false,
      error: "Malformed Horizon response payload (expected JSON object).",
    };
  }

  const record = raw as Record<string, unknown>;
  if (typeof record.successful !== "boolean") {
    return {
      ...entry,
      ok: false,
      error: "Malformed Horizon response: missing boolean 'successful' field.",
    };
  }

  if (
    record.ledger !== undefined &&
    (typeof record.ledger !== "number" ||
      !Number.isInteger(record.ledger) ||
      record.ledger <= 0)
  ) {
    return {
      ...entry,
      ok: false,
      error: "Malformed Horizon response: invalid 'ledger' number.",
    };
  }

  if (
    record.created_at !== undefined &&
    (typeof record.created_at !== "string" ||
      Number.isNaN(Date.parse(record.created_at)))
  ) {
    return {
      ...entry,
      ok: false,
      error: "Malformed Horizon response: invalid 'created_at' timestamp.",
    };
  }

  const successful = record.successful === true;
  const ledger = typeof record.ledger === "number" ? record.ledger : undefined;
  const createdAt =
    typeof record.created_at === "string" ? record.created_at : undefined;

  if (successful && ledger === undefined) {
    return {
      ...entry,
      ok: false,
      successful,
      createdAt,
      error: "Malformed Horizon response: successful transaction missing ledger.",
    };
  }

  return {
    ...entry,
    ok: successful,
    ledger,
    createdAt,
    successful,
    error: successful
      ? undefined
      : "Transaction was included but not successful.",
  };
}

export async function fetchMainnetTx(
  entry: MainnetTxEntry,
  options?: {
    fetchImpl?: FetchLike;
    horizonUrl?: string;
    timeoutMs?: number;
  },
): Promise<TxResult> {
  if (!isValidTxHash(entry.hash)) {
    return {
      ...entry,
      ok: false,
      error: "Invalid transaction hash format.",
    };
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const horizonUrl = (options?.horizonUrl ?? HORIZON_MAINNET_URL).replace(/\/+$/, "");
  const timeoutMs = options?.timeoutMs ?? 15000;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${horizonUrl}/transactions/${entry.hash}`, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (response.status === 429) {
      return {
        ...entry,
        ok: false,
        error: "Rate limited by Horizon. Please try again in a moment.",
      };
    }
    if (response.status === 404) {
      return {
        ...entry,
        ok: false,
        error: "Transaction not found on Stellar Mainnet.",
      };
    }
    if (!response.ok) {
      return {
        ...entry,
        ok: false,
        error: `Horizon returned HTTP ${response.status}.`,
      };
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return {
        ...entry,
        ok: false,
        error: "Malformed JSON returned by Stellar Mainnet Horizon.",
      };
    }
    return parseHorizonTxPayload(entry, body);
  } catch (error) {
    const aborted =
      (error instanceof DOMException && error.name === "AbortError") ||
      (error instanceof Error && error.name === "AbortError");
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

export async function verifyAllMainnetTxs(options?: {
  txs?: readonly MainnetTxEntry[];
  contractId?: string;
  fetchImpl?: FetchLike;
  horizonUrl?: string;
  timeoutMs?: number;
}): Promise<{
  contractCheck: { ok: true; contractId: string } | { ok: false; error: string };
  results: TxResult[];
  verifiedCount: number;
  totalCount: number;
  allOk: boolean;
}> {
  const contractCheck = verifyContractIdIntegrity(
    options?.contractId ?? MAINNET_CONTRACT_ID,
  );
  const txs = options?.txs ?? MAINNET_AUCTION_TXS;
  const results = await Promise.all(
    txs.map((entry) => fetchMainnetTx(entry, options)),
  );
  const verifiedCount = results.filter((r) => r.ok).length;
  const totalCount = txs.length;
  return {
    contractCheck,
    results,
    verifiedCount,
    totalCount,
    allOk: contractCheck.ok && verifiedCount === totalCount,
  };
}

export function shortHash(value: string): string {
  if (value.length <= 16) return value;
  return `${value.slice(0, 8)}…${value.slice(-6)}`;
}

export function formatUtc(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d
    .toISOString()
    .replace("T", " ")
    .replace(".000Z", " UTC")
    .replace(/Z$/, " UTC");
}

export function formatLocal(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}
