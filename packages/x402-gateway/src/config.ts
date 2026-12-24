import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

export type Deployment = {
  network: string;
  rpcUrl: string;
  horizonUrl: string;
  passphrase: string;
  contracts: {
    agentVault: string;
    testUsdc: string;
    mldsaAccounts: Record<string, string>;
  };
  officialUsdcSac: string;
  accounts: Record<string, { publicKey: string }>;
  auctionId?: number;
  transactions?: Record<string, string>;
};

export type RuntimeSecrets = {
  deployerSecret: string;
  facilitatorSecret: string;
  posterSecret: string;
  gatewayPayTo: string;
  agents: Record<
    string,
    {
      paymentSecret: string;
      paymentPublic: string;
      mldsaSeedHex: string;
      accountContract: string;
    }
  >;
};

const ROOT = resolve(import.meta.dirname, "../../..");

export function repoRoot(): string {
  return ROOT;
}

export function loadDeployment(): Deployment | null {
  const path = resolve(ROOT, "deployments/testnet.json");
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as Deployment;
}

export function loadSecrets(): RuntimeSecrets | null {
  const path = resolve(ROOT, ".agentvault/secrets.json");
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as RuntimeSecrets;
}

export const TESTNET = {
  rpcUrl: "https://soroban-testnet.stellar.org",
  horizonUrl: "https://horizon-testnet.stellar.org",
  friendbotUrl: "https://friendbot.stellar.org",
  passphrase: "Test SDF Network ; September 2015",
  network: "stellar:testnet",
  officialUsdcSac: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
  officialUsdcIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};

export const CALL_PRICE_STROOPS = "10000"; // 0.001 avUSDC with 7 decimals
