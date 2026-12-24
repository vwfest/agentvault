import { x402Facilitator } from "@x402/core/facilitator";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/facilitator";
import type { Request, Response } from "express";
import { TESTNET } from "./config.ts";

export function createLocalFacilitator(facilitatorSecret: string) {
  const signer = createEd25519Signer(facilitatorSecret, TESTNET.network);
  const facilitator = new x402Facilitator();
  facilitator.register(
    TESTNET.network,
    new ExactStellarScheme([signer], {
      rpcConfig: { url: TESTNET.rpcUrl, horizonUrl: TESTNET.horizonUrl },
      // Testnet Soroban resource fees often exceed the SDK default 50_000 stroop ceiling.
      maxTransactionFeeStroops: 1_000_000,
    }),
  );
  return { facilitator, signer };
}

export function mountFacilitatorRoutes(
  app: { get: Function; post: Function },
  facilitator: x402Facilitator,
) {
  app.get("/facilitator/supported", (_req: Request, res: Response) => {
    res.json(facilitator.getSupported());
  });

  app.post("/facilitator/verify", async (req: Request, res: Response) => {
    try {
      const { paymentPayload, paymentRequirements } = req.body ?? {};
      const result = await facilitator.verify(paymentPayload, paymentRequirements);
      res.json(result);
    } catch (error) {
      res.status(400).json({
        isValid: false,
        invalidReason: error instanceof Error ? error.message : "verify_failed",
      });
    }
  });

  app.post("/facilitator/settle", async (req: Request, res: Response) => {
    try {
      const { paymentPayload, paymentRequirements } = req.body ?? {};
      const result = await facilitator.settle(paymentPayload, paymentRequirements);
      res.json(result);
    } catch (error) {
      res.status(400).json({
        success: false,
        errorReason: error instanceof Error ? error.message : "settle_failed",
      });
    }
  });
}
