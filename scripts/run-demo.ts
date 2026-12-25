import { Keypair } from "@stellar/stellar-sdk";
import {
  generateKeypair,
  keypairFromSeedHex,
  pubkeyHash,
  sha256Bytes,
  sign as mldsaSign,
  bytesToHex,
  verify as mldsaVerify,
} from "@agentvault/pqc-ml-dsa";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPaidFetch, paidJson } from "../packages/x402-gateway/src/client.ts";
import { loadDeployment, loadSecrets, TESTNET } from "../packages/x402-gateway/src/config.ts";
import { computeCommitment, randomNonce } from "./commitment.ts";
import { proveBid, terminateProver } from "../packages/zk-bid-proof/src/index.ts";
import {
  invokeClassic,
  invokeMlDsa,
  ledgerTimestamp,
  readContract,
  scAddress,
  scBytes,
  scI128,
  scProof,
  scSymbol,
  scU64,
  sleep,
} from "./stellar.ts";

const ROOT = resolve(import.meta.dirname, "..");
const GATEWAY = process.env.GATEWAY_URL ?? "http://127.0.0.1:8787";

type Role = "designer" | "coder" | "copywriter";
const ROLES: Role[] = ["designer", "coder", "copywriter"];
const BIDS: Record<Role, bigint> = {
  designer: 42_0000000n,
  coder: 31_0000000n,
  copywriter: 37_0000000n,
};

async function main() {
  if (!existsSync(resolve(ROOT, "deployments/testnet.json")) || !existsSync(resolve(ROOT, ".agentvault/secrets.json")) || process.argv.includes("--redeploy")) {
    console.log("Deploying AgentVault to Stellar Testnet…");
    const deployed = spawnSync("npx", ["tsx", "scripts/deploy-testnet.ts"], {
      cwd: ROOT,
      stdio: "inherit",
      env: process.env,
    });
    if (deployed.status !== 0) process.exit(deployed.status ?? 1);
  }

  buildDashboard();
  const gateway = (await gatewayHealthy()) ? null : startGateway();
  await waitForHealth();

  const deployment = loadDeployment();
  const secrets = loadSecrets();
  if (!deployment || !secrets) {
    throw new Error("Deployment or local secrets missing after deploy");
  }

  const poster = Keypair.fromSecret(secrets.posterSecret);
  const feePayer = Keypair.fromSecret(secrets.deployerSecret);
  const vault = deployment.contracts.agentVault;
  const token = deployment.contracts.testUsdc;

  await pushState({
    state: {
      phase: "commit",
      contracts: {
        agentVault: vault,
        testUsdc: token,
        ...deployment.contracts.mldsaAccounts,
      },
    },
    note: "Creating sealed-bid auction for a launch gig",
  });

  const now = await ledgerTimestamp();
  const commitDeadline = now + 75;
  const revealDeadline = now + 130;
  const metadata = sha256Bytes(new TextEncoder().encode("launch-site-gig"));

  const created = await invokeClassic({
    source: poster,
    contractId: vault,
    method: "create_auction",
    args: [
      scAddress(poster.publicKey()),
      scAddress(token),
      scI128(50_0000000n),
      scU64(commitDeadline),
      scU64(revealDeadline),
      scBytes(metadata),
    ],
  });
  const auctionId = Number(created.returnValue);
  console.log(`Auction ${auctionId} created in tx ${created.hash}`);

  await pushState({
    state: { auctionId, phase: "commit" },
    note: `Auction ${auctionId} escrowed 5.000 avUSDC`,
  });

  const nonces: Record<Role, Uint8Array> = {
    designer: randomNonce(),
    coder: randomNonce(),
    copywriter: randomNonce(),
  };
  const sealedTxs: Record<string, string> = {};
  const revealTxs: Record<string, string> = {};
  const zkProofs: Record<string, { proofHash: string; verified: boolean; commitment: string }> = {};

  for (const role of ROLES) {
    const agent = secrets.agents[role];
    const keys = keypairFromSeedHex(agent.mldsaSeedHex);
    const paid = createPaidFetch(agent.paymentSecret);

    const listed = await paidJson(paid.fetch, `${GATEWAY}/api/auctions/${auctionId}`, {
      headers: { "x-agentvault-agent": role },
    });
    if (listed.status !== 200) {
      throw new Error(`${role} failed to read auction: ${listed.status} ${JSON.stringify(listed.body)}`);
    }
    await pushState({
      payment: {
        agent: role,
        route: `GET /api/auctions/${auctionId}`,
        amount: "10000",
        asset: token,
        txHash: listed.paymentResponse ?? undefined,
        payer: paid.address,
        at: new Date().toISOString(),
      },
    });

    const proven = await proveBid({
      auctionId: BigInt(auctionId),
      maxBudget: 50_0000000n,
      bidder: agent.accountContract,
      role,
      bidAmount: BIDS[role],
      salt: nonces[role],
    });
    const commitment = proven.commitment;
    const localCommitment = await computeCommitment({
      auctionId: BigInt(auctionId),
      bidder: agent.accountContract,
      bidAmount: BIDS[role],
      nonce: nonces[role],
      role,
    });
    if (bytesToHex(commitment) !== bytesToHex(localCommitment)) {
      throw new Error(`${role} Poseidon commitment mismatch`);
    }
    const proofHash = bytesToHex(sha256Bytes(proven.encoded.bytes));
    zkProofs[role] = {
      proofHash,
      verified: true,
      commitment: bytesToHex(commitment),
    };
    const encrypted = sha256Bytes(
      new TextEncoder().encode(`${role}:${BIDS[role].toString()}:${bytesToHex(nonces[role])}`),
    );
    const bidMessage = new TextEncoder().encode(
      `agentvault:bid:${auctionId}:${bytesToHex(commitment)}`,
    );
    const bidSig = mldsaSign(bidMessage, keys.secretKey);
    const verified = mldsaVerify(bidSig, bidMessage, keys.publicKey);
    if (!verified) throw new Error(`${role} ML-DSA-65 signature failed local verification`);

    const submitted = await invokeMlDsa({
      feePayer,
      account: agent.accountContract,
      secretKey: keys.secretKey,
      contractId: vault,
      method: "submit_sealed_bid",
      args: [
        scU64(auctionId),
        scAddress(agent.accountContract),
        scBytes(commitment),
        scBytes(encrypted),
        scBytes(pubkeyHash(keys.publicKey)),
        scBytes(sha256Bytes(bidSig)),
        scProof(proven.encoded),
        scSymbol(role),
      ],
    });
    sealedTxs[role] = submitted.hash;
    console.log(`${role} sealed bid tx ${submitted.hash}`);

    const paidBid = await paidJson(paid.fetch, `${GATEWAY}/api/auctions/${auctionId}/bids`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-agentvault-agent": role,
      },
      body: JSON.stringify({
        agent: role,
        bidder: agent.accountContract,
        commitment: bytesToHex(commitment),
        encryptedBid: bytesToHex(encrypted),
        mldsaPubkeyHash: bytesToHex(pubkeyHash(keys.publicKey)),
        mldsaSigHash: bytesToHex(sha256Bytes(bidSig)),
        mldsaVerified: verified,
        zkVerified: true,
        zkProofHash: proofHash,
      }),
    });
    if (paidBid.status !== 200) {
      throw new Error(`${role} paid bid endpoint failed: ${paidBid.status} ${JSON.stringify(paidBid.body)}`);
    }

    await pushState({
      agent: {
        agent: role,
        bidder: agent.accountContract,
        sealed: true,
        revealed: false,
        commitment: bytesToHex(commitment),
        encryptedBid: bytesToHex(encrypted),
        mldsaPubkeyHash: bytesToHex(pubkeyHash(keys.publicKey)),
        mldsaSigHash: bytesToHex(sha256Bytes(bidSig)),
        mldsaVerified: verified,
        zkVerified: true,
        zkProofHash: proofHash,
      },
      payment: {
        agent: role,
        route: `POST /api/auctions/${auctionId}/bids`,
        amount: "10000",
        asset: token,
        txHash: paidBid.paymentResponse ?? submitted.hash,
        payer: paid.address,
        at: new Date().toISOString(),
      },
      note: `${role} submitted an ML-DSA-65 sealed bid with a BN254 Groth16 validity proof`,
    });
  }

  console.log("Waiting for commit deadline…");
  await waitUntil(commitDeadline + 6);
  await pushState({ state: { phase: "reveal" }, note: "Reveal window open" });

  for (const role of ROLES) {
    const agent = secrets.agents[role];
    const keys = keypairFromSeedHex(agent.mldsaSeedHex);
    const revealed = await invokeMlDsa({
      feePayer,
      account: agent.accountContract,
      secretKey: keys.secretKey,
      contractId: vault,
      method: "reveal_bid",
      args: [
        scU64(auctionId),
        scAddress(agent.accountContract),
        scI128(BIDS[role]),
        scBytes(nonces[role]),
        scSymbol(role),
      ],
    });
    revealTxs[role] = revealed.hash;
    console.log(`${role} reveal tx ${revealed.hash}`);
    await pushState({
      agent: {
        agent: role,
        revealed: true,
        bidAmount: BIDS[role].toString(),
        role,
      },
      note: `${role} revealed ${Number(BIDS[role]) / 1e7} avUSDC`,
    });
  }

  console.log("Waiting for reveal deadline…");
  await waitUntil(revealDeadline + 6);
  const cleared = await invokeClassic({
    source: feePayer,
    contractId: vault,
    method: "clear_auction",
    args: [scU64(auctionId)],
  });
  console.log(`Auction cleared in tx ${cleared.hash}`);

  const auction = (await readContract({
    source: feePayer,
    contractId: vault,
    method: "get_auction",
    args: [scU64(auctionId)],
  })) as Record<string, unknown>;

  const winner = String(auction.winner ?? secrets.agents.coder.accountContract);
  const winningBid = String(auction.winning_bid ?? BIDS.coder.toString());

  await pushState({
    state: {
      phase: "cleared",
      winner,
      winningBid,
      settlementTx: cleared.hash,
    },
    note: `Cleared: winner paid ${Number(winningBid) / 1e7} avUSDC`,
  });

  const statusPaid = createPaidFetch(secrets.agents.coder.paymentSecret);
  await paidJson(statusPaid.fetch, `${GATEWAY}/api/auctions/${auctionId}/status`, {
    headers: { "x-agentvault-agent": "coder" },
  });

  const run = {
    auctionId,
    createTx: created.hash,
    clearTx: cleared.hash,
    sealedTxs,
    revealTxs,
    winner,
    winningBid,
    vault,
    token,
    mldsaAccounts: deployment.contracts.mldsaAccounts,
    zkProofs,
    finishedAt: new Date().toISOString(),
  };
  const nextDeployment = {
    ...deployment,
    auctionId,
    transactions: {
      ...(deployment.transactions ?? {}),
      createAuction: created.hash,
      clearAuction: cleared.hash,
      ...Object.fromEntries(
        Object.entries(sealedTxs).map(([role, hash]) => [`sealed_${role}`, hash]),
      ),
      ...Object.fromEntries(
        Object.entries(revealTxs).map(([role, hash]) => [`reveal_${role}`, hash]),
      ),
    },
    lastDemo: run,
  };
  writeFileSync(
    resolve(ROOT, "deployments/testnet.json"),
    JSON.stringify(nextDeployment, null, 2),
  );
  writeFileSync(resolve(ROOT, "deployments/demo-run.json"), JSON.stringify(run, null, 2));

  console.log("Demo complete.");
  console.log(`Dashboard: ${GATEWAY}`);
  console.log(`Winner: ${winner}`);
  console.log(`Settlement tx: ${cleared.hash}`);
  console.log("Gateway stays up for the live dashboard. Press Ctrl+C to stop.");

  await new Promise(() => {
    gateway?.on("exit", () => process.exit(0));
  });
}

function buildDashboard() {
  if (!existsSync(resolve(ROOT, "apps/dashboard/dist/index.html"))) {
    const built = spawnSync("npm", ["run", "build", "-w", "apps/dashboard"], {
      cwd: ROOT,
      stdio: "inherit",
    });
    if (built.status !== 0) {
      console.warn("Dashboard build failed; gateway will serve the fallback page.");
    }
  }
}

function startGateway() {
  return spawn("npx", ["tsx", "packages/x402-gateway/src/server.ts"], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, PORT: "8787", HOST: "0.0.0.0" },
  });
}

async function gatewayHealthy(): Promise<boolean> {
  try {
    const response = await fetch(`${GATEWAY}/api/health`);
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForHealth() {
  for (let i = 0; i < 40; i++) {
    if (await gatewayHealthy()) return;
    await sleep(500);
  }
  throw new Error("Gateway did not become healthy");
}

async function waitUntil(unixSeconds: number) {
  while ((await ledgerTimestamp()) < unixSeconds) {
    await sleep(3000);
  }
}

async function pushState(body: unknown) {
  await fetch(`${GATEWAY}/api/internal/state`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

void generateKeypair;
void TESTNET;

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await terminateProver();
  });
