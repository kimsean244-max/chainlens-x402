// Mock x402 facilitator for local tests ONLY.
// Implements the standard facilitator HTTP surface (GET /supported, POST /verify,
// POST /settle) with structural validation of the payment payload, but performs
// NO on-chain settlement. Never use this in production.

import express from "express";

export function createMockFacilitator({ network = "eip155:84532" } = {}) {
  const app = express();
  app.use(express.json());

  app.get("/supported", (_req, res) => {
    res.json({
      kinds: [{ x402Version: 2, scheme: "exact", network }],
      extensions: [],
      signers: {},
    });
  });

  function checkPayload(body) {
    const { paymentPayload, paymentRequirements } = body || {};
    if (!paymentPayload || !paymentRequirements) return "missing payload or requirements";
    const accepted = paymentPayload.accepted || {};
    const auth = paymentPayload.payload?.authorization;
    if (!auth) return "missing authorization";
    if (accepted.scheme !== paymentRequirements.scheme) return "scheme mismatch";
    if (accepted.network !== paymentRequirements.network) return "network mismatch";
    if (String(accepted.payTo).toLowerCase() !== String(paymentRequirements.payTo).toLowerCase())
      return "payTo mismatch";
    if (String(accepted.amount) !== String(paymentRequirements.amount))
      return "amount mismatch";
    if (String(auth.to).toLowerCase() !== String(paymentRequirements.payTo).toLowerCase())
      return "authorization.to mismatch";
    if (String(auth.value) !== String(paymentRequirements.amount))
      return "authorization.value mismatch";
    if (!paymentPayload.payload.signature) return "missing signature";
    return null;
  }

  app.post("/verify", (req, res) => {
    const problem = checkPayload(req.body);
    if (problem) {
      return res.json({ isValid: false, invalidReason: problem });
    }
    res.json({ isValid: true, payer: req.body.paymentPayload.payload.authorization.from });
  });

  app.post("/settle", (req, res) => {
    const problem = checkPayload(req.body);
    if (problem) {
      return res.json({
        success: false,
        errorReason: problem,
        transaction: "",
        network,
      });
    }
    res.json({
      success: true,
      transaction: "0x" + "cd".repeat(32), // fake tx hash — mock only
      network,
      payer: req.body.paymentPayload.payload.authorization.from,
    });
  });

  return app;
}
