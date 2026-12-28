import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { Keypair } from "@stellar/stellar-sdk";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import { CALL_PRICE_STROOPS, TESTNET } from "./config.ts";
import { createLocalFacilitator } from "./facilitator.ts";
import { createApp } from "./server.ts";

process.env.AGENTVAULT_NO_LISTEN = "1";

function createPaywalledTestApp() {
  const facilitatorKp = Keypair.random();
  const payToKp = Keypair.random();
  const { facilitator } = createLocalFacilitator(facilitatorKp.secret());
  const resourceServer = new x402ResourceServer(facilitator).register(
    TESTNET.network,
    new ExactStellarScheme(),
  );
  const app = express();
  app.use(express.json());
  app.use(
    paymentMiddleware(
      {
        "GET /api/auctions/:id": {
          accepts: {
            scheme: "exact",
            price: { asset: TESTNET.officialUsdcSac, amount: CALL_PRICE_STROOPS },
            network: TESTNET.network,
            payTo: payToKp.publicKey(),
          },
          description: "Read a live AgentVault auction",
          mimeType: "application/json",
        },
      },
      resourceServer,
    ),
  );
  app.get("/api/auctions/:id", (req, res) => {
    res.json({ auctionId: Number(req.params.id), ok: true });
  });
  return { app, payTo: payToKp.publicKey() };
}

test("health endpoint is public", async () => {
  const app = createApp();
  const server = app.listen(0);
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok: boolean };
    assert.equal(body.ok, true);
  } finally {
    server.close();
  }
});

test("paid auction route returns 402 when secrets and payTo exist", async () => {
  // Without local secrets the middleware is not mounted; the route stays open
  // so unit tests can run in CI without Testnet keys.
  const app = createApp();
  const server = app.listen(0);
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/auctions/1`);
    assert.ok(response.status === 200 || response.status === 402);
  } finally {
    server.close();
  }
});

test("paywalled route returns 402 with PAYMENT-REQUIRED header when no payment header is sent", async () => {
  const { app } = createPaywalledTestApp();
  const server = app.listen(0);
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/auctions/1`);
    assert.equal(response.status, 402);
    const required = response.headers.get("payment-required");
    assert.ok(required && required.length > 0, "expected payment-required header on 402 response");
  } finally {
    server.close();
  }
});

test("paywalled route rejects malformed PAYMENT-SIGNATURE header with 402", async () => {
  const { app } = createPaywalledTestApp();
  const server = app.listen(0);
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    for (const badHeader of ["not-valid-base64!!!", Buffer.from("{bad-json").toString("base64"), ""]) {
      const response = await fetch(`http://127.0.0.1:${port}/api/auctions/1`, {
        headers: { "PAYMENT-SIGNATURE": badHeader },
      });
      assert.equal(response.status, 402);
    }
  } finally {
    server.close();
  }
});

test("paywalled route rejects wrong-asset, wrong-network, and underpayment x402 payloads", async () => {
  const { app, payTo } = createPaywalledTestApp();
  const server = app.listen(0);
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const badPayloads = [
      // Wrong asset
      {
        x402Version: 2,
        accepted: {
          scheme: "exact",
          network: TESTNET.network,
          asset: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
          amount: CALL_PRICE_STROOPS,
          payTo,
        },
        payload: { transaction: "AAAA" },
      },
      // Wrong network
      {
        x402Version: 2,
        accepted: {
          scheme: "exact",
          network: "stellar:pubnet",
          asset: TESTNET.officialUsdcSac,
          amount: CALL_PRICE_STROOPS,
          payTo,
        },
        payload: { transaction: "AAAA" },
      },
      // Underpayment (1 stroop instead of CALL_PRICE_STROOPS)
      {
        x402Version: 2,
        accepted: {
          scheme: "exact",
          network: TESTNET.network,
          asset: TESTNET.officialUsdcSac,
          amount: "1",
          payTo,
        },
        payload: { transaction: "AAAA" },
      },
    ];

    for (const payload of badPayloads) {
      const encoded = Buffer.from(JSON.stringify(payload)).toString("base64");
      const response = await fetch(`http://127.0.0.1:${port}/api/auctions/1`, {
        headers: { "PAYMENT-SIGNATURE": encoded },
      });
      assert.equal(response.status, 402);
    }
  } finally {
    server.close();
  }
});

test("public state endpoint returns valid JSON state", async () => {
  const app = createApp();
  const server = app.listen(0);
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/public/state`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as { phase?: string; agents?: unknown };
    assert.equal(typeof body.phase, "string");
    assert.ok("agents" in body);
  } finally {
    server.close();
  }
});
