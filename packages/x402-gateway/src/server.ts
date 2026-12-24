import cors from "cors";
import express from "express";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import {
  CALL_PRICE_STROOPS,
  TESTNET,
  loadDeployment,
  loadSecrets,
  repoRoot,
} from "./config.ts";
import { createLocalFacilitator, mountFacilitatorRoutes } from "./facilitator.ts";
import {
  addNote,
  addPayment,
  getState,
  patchState,
  upsertAgent,
  type AgentName,
} from "./state.ts";

const PORT = Number(process.env.PORT ?? "8787");
const HOST = process.env.HOST ?? "0.0.0.0";

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: "2mb" }));

  const secrets = loadSecrets();
  const deployment = loadDeployment();
  const payTo = secrets?.gatewayPayTo ?? process.env.PAY_TO;
  const asset =
    deployment?.contracts.testUsdc ??
    process.env.ASSET_CONTRACT ??
    TESTNET.officialUsdcSac;

  if (secrets?.facilitatorSecret) {
    const { facilitator } = createLocalFacilitator(secrets.facilitatorSecret);
    mountFacilitatorRoutes(app, facilitator);

    if (payTo) {
      const resourceServer = new x402ResourceServer(facilitator).register(
        TESTNET.network,
        new ExactStellarScheme(),
      );
      const price = { asset, amount: CALL_PRICE_STROOPS };
      const paid = {
        accepts: {
          scheme: "exact",
          price,
          network: TESTNET.network,
          payTo,
        },
        mimeType: "application/json",
      };
      app.use(
        paymentMiddleware(
          {
            "GET /api/auctions/:id": {
              ...paid,
              description: "Read a live AgentVault auction",
            },
            "POST /api/auctions/:id/bids": {
              ...paid,
              description: "Submit a sealed AgentVault bid",
            },
            "GET /api/auctions/:id/status": {
              ...paid,
              description: "Read AgentVault auction status",
            },
          },
          resourceServer,
        ),
      );
    }
  }

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      service: "agentvault-x402-gateway",
      network: TESTNET.network,
      paywalled: Boolean(secrets?.facilitatorSecret && payTo),
    });
  });

  app.get("/api/public/state", (_req, res) => {
    const current = getState();
    res.json({
      ...current,
      deployment: loadDeployment(),
    });
  });

  app.post("/api/internal/state", (req, res) => {
    if (!isLocal(req.ip) && process.env.ALLOW_INTERNAL !== "1") {
      res.status(403).json({ error: "internal state updates are local-only" });
      return;
    }
    const body = req.body ?? {};
    if (body.state) patchState(body.state);
    if (body.agent) upsertAgent(body.agent);
    if (body.payment) {
      addPayment(body.payment);
    }
    if (body.note) addNote(String(body.note));
    res.json(getState());
  });

  app.get("/api/auctions/:id", (req, res) => {
    recordPaidCall(req, "GET /api/auctions/:id");
    res.json({
      auctionId: Number(req.params.id),
      state: getState(),
      deployment: loadDeployment(),
    });
  });

  app.get("/api/auctions/:id/status", (req, res) => {
    recordPaidCall(req, "GET /api/auctions/:id/status");
    const current = getState();
    res.json({
      auctionId: Number(req.params.id),
      phase: current.phase,
      winner: current.winner ?? null,
      winningBid: current.winningBid ?? null,
      settlementTx: current.settlementTx ?? null,
    });
  });

  app.post("/api/auctions/:id/bids", (req, res) => {
    recordPaidCall(req, "POST /api/auctions/:id/bids");
    const agent = String(req.body?.agent ?? "") as AgentName;
    if (agent) {
      upsertAgent({
        agent,
        sealed: true,
        commitment: req.body?.commitment,
        encryptedBid: req.body?.encryptedBid,
        mldsaPubkeyHash: req.body?.mldsaPubkeyHash,
        mldsaSigHash: req.body?.mldsaSigHash,
        mldsaVerified: Boolean(req.body?.mldsaVerified),
        zkVerified: Boolean(req.body?.zkVerified),
        zkProofHash: req.body?.zkProofHash,
        bidder: req.body?.bidder,
      });
    }
    res.json({ accepted: true, auctionId: Number(req.params.id), agent });
  });

  const dashboardDist = resolve(repoRoot(), "apps/dashboard/dist");
  if (existsSync(dashboardDist)) {
    app.use(express.static(dashboardDist));
    app.get(/.*/, (_req, res) => {
      res.sendFile(resolve(dashboardDist, "index.html"));
    });
  } else {
    app.get("/", (_req, res) => {
      res
        .type("html")
        .send(
          "<!doctype html><title>AgentVault</title><p>Build the dashboard with <code>npm run build:dashboard</code>.</p>",
        );
    });
  }

  return app;
}

function recordPaidCall(req: express.Request, route: string) {
  const paymentHeader = req.header("PAYMENT-RESPONSE") ?? "";
  const txHash = /^[a-f0-9]{64}$/.test(paymentHeader) ? paymentHeader : undefined;
  addPayment({
    agent: String(req.header("x-agentvault-agent") ?? "unknown"),
    route,
    amount: CALL_PRICE_STROOPS,
    asset: loadDeployment()?.contracts.testUsdc ?? TESTNET.officialUsdcSac,
    txHash,
    at: new Date().toISOString(),
  });
}

function isLocal(ip: string | undefined): boolean {
  return !ip || ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

const entry = process.argv[1] ?? "";
const launchedDirectly =
  entry.endsWith("packages/x402-gateway/src/server.ts") ||
  entry.endsWith("packages/x402-gateway/src/server.js");

if (launchedDirectly) {
  const app = createApp();
  app.listen(PORT, HOST, () => {
    console.log(`AgentVault gateway listening on http://${HOST}:${PORT}`);
  });
}
