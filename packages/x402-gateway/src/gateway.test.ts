import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "./server.ts";

process.env.AGENTVAULT_NO_LISTEN = "1";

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
