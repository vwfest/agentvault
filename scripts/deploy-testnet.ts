import { Keypair } from "@stellar/stellar-sdk";
import { generateKeypair, bytesToHex } from "@agentvault/pqc-ml-dsa";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { TESTNET } from "../packages/x402-gateway/src/config.ts";
import {
  fund,
  invokeClassic,
  latestAccountTx,
  scAddress,
  scI128,
  scString,
  scU32,
  sleep,
} from "./stellar.ts";

const ROOT = resolve(import.meta.dirname, "..");
const SECRETS_PATH = resolve(ROOT, ".agentvault/secrets.json");
const DEPLOY_PATH = resolve(ROOT, "deployments/testnet.json");

type AgentRole = "designer" | "coder" | "copywriter";
const ROLES: AgentRole[] = ["designer", "coder", "copywriter"];

async function main() {
  mkdirSync(resolve(ROOT, ".agentvault"), { recursive: true });
  mkdirSync(resolve(ROOT, "deployments"), { recursive: true });

  ensureBuilt();

  const deployer = Keypair.random();
  const facilitator = Keypair.random();
  const poster = Keypair.random();
  const agents = Object.fromEntries(
    ROLES.map((role) => {
      const payment = Keypair.random();
      const mldsa = generateKeypair();
      return [
        role,
        {
          payment,
          mldsa,
        },
      ];
    }),
  ) as Record<AgentRole, { payment: Keypair; mldsa: ReturnType<typeof generateKeypair> }>;

  console.log("Funding Testnet accounts via Friendbot…");
  for (const kp of [
    deployer,
    facilitator,
    poster,
    ...ROLES.map((role) => agents[role].payment),
  ]) {
    await fund(kp.publicKey());
    await sleep(400);
  }

  const testUsdc = deployWasm("test_usdc.wasm", deployer.secret(), [
    "--admin",
    deployer.publicKey(),
    "--decimal",
    "7",
    "--name",
    "AgentVault USD",
    "--symbol",
    "avUSDC",
  ]);
  const deployTxs: Record<string, string> = {
    testUsdcDeploy: await latestAccountTx(deployer.publicKey()),
  };
  const agentVault = deployWasm("agent_vault.wasm", deployer.secret(), []);
  deployTxs.agentVaultDeploy = await latestAccountTx(deployer.publicKey());

  const mldsaAccounts: Record<string, string> = {};
  for (const role of ROLES) {
    mldsaAccounts[role] = deployWasm("mldsa_account.wasm", deployer.secret(), [
      "--public_key",
      bytesToHex(agents[role].mldsa.publicKey),
    ]);
    deployTxs[`mldsa_${role}`] = await latestAccountTx(deployer.publicKey());
  }

  console.log("Minting demo avUSDC…");
  const mintPoster = await invokeClassic({
    source: deployer,
    contractId: testUsdc,
    method: "mint",
    args: [scAddress(poster.publicKey()), scI128(500_0000000n)],
  });
  deployTxs.mintPoster = mintPoster.hash;

  for (const role of ROLES) {
    const minted = await invokeClassic({
      source: deployer,
      contractId: testUsdc,
      method: "mint",
      args: [scAddress(agents[role].payment.publicKey()), scI128(10_0000000n)],
    });
    deployTxs[`mint_${role}`] = minted.hash;
  }

  const secrets = {
    deployerSecret: deployer.secret(),
    facilitatorSecret: facilitator.secret(),
    posterSecret: poster.secret(),
    gatewayPayTo: deployer.publicKey(),
    agents: Object.fromEntries(
      ROLES.map((role) => [
        role,
        {
          paymentSecret: agents[role].payment.secret(),
          paymentPublic: agents[role].payment.publicKey(),
          mldsaSeedHex: bytesToHex(agents[role].mldsa.seed),
          accountContract: mldsaAccounts[role],
        },
      ]),
    ),
  };
  writeFileSync(SECRETS_PATH, JSON.stringify(secrets, null, 2));

  const deployment = {
    network: TESTNET.network,
    rpcUrl: TESTNET.rpcUrl,
    horizonUrl: TESTNET.horizonUrl,
    passphrase: TESTNET.passphrase,
    officialUsdcSac: TESTNET.officialUsdcSac,
    officialUsdcIssuer: TESTNET.officialUsdcIssuer,
    contracts: {
      agentVault,
      testUsdc,
      mldsaAccounts,
    },
    accounts: {
      deployer: { publicKey: deployer.publicKey() },
      facilitator: { publicKey: facilitator.publicKey() },
      poster: { publicKey: poster.publicKey() },
      designer: { publicKey: agents.designer.payment.publicKey() },
      coder: { publicKey: agents.coder.payment.publicKey() },
      copywriter: { publicKey: agents.copywriter.payment.publicKey() },
    },
    transactions: deployTxs,
    deployedAt: new Date().toISOString(),
    notes: [
      "Demo settlement uses the mintable SEP-41 avUSDC token so the flow is self-contained.",
      "Official Stellar Testnet USDC SAC is documented as officialUsdcSac.",
      "Private keys live only in .agentvault/secrets.json and are gitignored.",
    ],
  };
  writeFileSync(DEPLOY_PATH, JSON.stringify(deployment, null, 2));
  console.log(`Wrote ${DEPLOY_PATH}`);
  console.log(`Auction contract: ${agentVault}`);
  console.log(`Demo USDC: ${testUsdc}`);
}

function ensureBuilt() {
  run("stellar", ["contract", "build"], ROOT);
}

function deployWasm(wasmName: string, sourceSecret: string, ctor: string[]): string {
  const wasm = resolve(ROOT, "target/wasm32v1-none/release", wasmName);
  const args = [
    "contract",
    "deploy",
    "--wasm",
    wasm,
    "--source-account",
    sourceSecret,
    "--rpc-url",
    TESTNET.rpcUrl,
    "--network-passphrase",
    TESTNET.passphrase,
  ];
  if (ctor.length) {
    args.push("--", ...ctor);
  }
  const output = run("stellar", args, ROOT);
  const id = output
    .split(/\s+/)
    .map((part) => part.trim())
    .find((part) => /^C[A-Z0-9]{55}$/.test(part));
  if (!id) {
    throw new Error(`Could not parse contract id from deploy output:\n${output}`);
  }
  console.log(`Deployed ${wasmName}: ${id}`);
  return id;
}

function run(cmd: string, args: string[], cwd: string): string {
  const result = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH}` },
  });
  if (result.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed:\n${result.stdout}\n${result.stderr}`);
  }
  return `${result.stdout}\n${result.stderr}`;
}

void scString;
void scU32;

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
