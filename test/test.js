// End-to-end test for ChainLens x402 flow.
//
// Boots a mock facilitator + the real API server (Base Sepolia payment config),
// then verifies:
//   1. Free routes answer 200 (/ , /openapi.json, /.well-known/x402)
//   2. Unpaid request to a paid route -> HTTP 402 with valid PAYMENT-REQUIRED
//      (payTo = owner wallet, correct USDC amount, exact scheme, discovery metadata)
//   3. Paid request (real EIP-3009 signature from the official client SDK,
//      settled by the mock facilitator) -> HTTP 200 with live on-chain data
//      and a PAYMENT-RESPONSE receipt header
//   4. Garbage payment header -> HTTP 402 again
//   5. HEAD on a paid route -> 402 (discovery probes are read-only)
//
// Run: npm test

import { spawn } from "node:child_process";
import { createMockFacilitator } from "./mock-facilitator.js";
import { x402Client } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import {
  encodePaymentSignatureHeader,
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
} from "@x402/core/http";
import { privateKeyToAccount } from "viem/accounts";

const API_PORT = 44021;
const FACILITATOR_PORT = 44022;
const API = `http://127.0.0.1:${API_PORT}`;
const PAY_TO = "0x6f565a90E71333aEB318b50548D6b1Dd9ecA8a38";
const NETWORK = "eip155:84532"; // Base Sepolia
const SEPOLIA_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
// Public Hardhat test account #0 — test-only key, holds no funds.
const TEST_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

let passed = 0;
let failed = 0;
function check(name, cond, extra = "") {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name} ${extra}`);
  }
}

async function waitForHealth(timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${API}/health`);
      if (res.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function main() {
  // 1) mock facilitator
  const facilitator = createMockFacilitator({ network: NETWORK }).listen(FACILITATOR_PORT);

  // 2) API server child process
  const server = spawn("node", ["src/server.js"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: {
      ...process.env,
      PORT: String(API_PORT),
      PAY_TO,
      NETWORK,
      FACILITATOR_URL: `http://127.0.0.1:${FACILITATOR_PORT}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverLog = "";
  server.stdout.on("data", (d) => (serverLog += d));
  server.stderr.on("data", (d) => (serverLog += d));

  try {
    console.log("Booting ChainLens (test config: Base Sepolia + mock facilitator)...");
    const up = await waitForHealth();
    check("server boots and /health answers", up, serverLog.slice(-500));
    if (!up) throw new Error("server did not start");

    // --- free routes ---
    const root = await (await fetch(`${API}/`)).json();
    check("GET / returns service info", root.service === "ChainLens" && root.endpoints.length === 5);

    const openapi = await (await fetch(`${API}/openapi.json`)).json();
    check(
      "GET /openapi.json carries x-payment-info + contact",
      Boolean(openapi.paths["/v1/token"].get["x-payment-info"]) &&
        Boolean(openapi.info.contact.email)
    );

    const wk = await (await fetch(`${API}/.well-known/x402`)).json();
    check("GET /.well-known/x402 lists resources", wk.resources.length === 5 && wk.payment.payTo === PAY_TO);

    // --- unpaid -> 402 ---
    const unpaid = await fetch(`${API}/v1/gas?chain=base`);
    check("unpaid GET /v1/gas -> 402", unpaid.status === 402, `got ${unpaid.status}`);
    const prHeader = unpaid.headers.get("payment-required");
    check("402 carries PAYMENT-REQUIRED header", Boolean(prHeader));
    const paymentRequired = decodePaymentRequiredHeader(prHeader);
    const req0 = paymentRequired.accepts[0];
    check("accepts[0] scheme = exact", req0.scheme === "exact");
    check("accepts[0] network = Base Sepolia", req0.network === NETWORK, req0.network);
    check("accepts[0] payTo = owner wallet", req0.payTo.toLowerCase() === PAY_TO.toLowerCase());
    check("accepts[0] asset = Sepolia USDC", req0.asset.toLowerCase() === SEPOLIA_USDC.toLowerCase(), req0.asset);
    check("accepts[0] amount = 1000 (=$0.001)", String(req0.amount) === "1000", String(req0.amount));
    check(
      "402 carries bazaar discovery extension",
      Boolean(paymentRequired.extensions && Object.keys(paymentRequired.extensions).length > 0),
      JSON.stringify(Object.keys(paymentRequired.extensions || {}))
    );

    // --- HEAD probe -> 402 ---
    const head = await fetch(`${API}/v1/gas?chain=base`, { method: "HEAD" });
    check("HEAD /v1/gas -> 402 (probe-friendly)", head.status === 402, `got ${head.status}`);

    // --- paid flow with the official client SDK ---
    const account = privateKeyToAccount(TEST_KEY);
    const client = new x402Client();
    registerExactEvmScheme(client, { signer: account });
    const payload = await client.createPaymentPayload(paymentRequired);
    const signatureHeader = encodePaymentSignatureHeader(payload);

    const paid = await fetch(`${API}/v1/gas?chain=base`, {
      headers: { "PAYMENT-SIGNATURE": signatureHeader },
    });
    check("paid GET /v1/gas -> 200", paid.status === 200, `got ${paid.status}`);
    const gas = await paid.json();
    check(
      "paid response has live gas data",
      gas.chain === "base" && typeof gas.gasPriceGwei === "string" && gas.blockNumber > 0,
      JSON.stringify(gas)
    );
    const prResponse = paid.headers.get("payment-response");
    check("200 carries PAYMENT-RESPONSE receipt", Boolean(prResponse));
    if (prResponse) {
      const receipt = decodePaymentResponseHeader(prResponse);
      check("receipt says success", receipt.success === true, JSON.stringify(receipt));
    }

    // --- paid token lookup (real Base mainnet RPC read) ---
    const unpaidToken = await fetch(
      `${API}/v1/token?chain=base&address=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`
    );
    const tokenPR = decodePaymentRequiredHeader(unpaidToken.headers.get("payment-required"));
    check("token route amount = 2000 (=$0.002)", String(tokenPR.accepts[0].amount) === "2000");
    const tokenPayload = await client.createPaymentPayload(tokenPR);
    const paidToken = await fetch(
      `${API}/v1/token?chain=base&address=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`,
      { headers: { "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(tokenPayload) } }
    );
    const token = await paidToken.json();
    check(
      "paid token lookup returns real USDC metadata",
      paidToken.status === 200 && token.symbol === "USDC" && token.decimals === 6 && token.name === "USD Coin",
      JSON.stringify(token)
    );

    // --- garbage payment -> 402 ---
    const garbage = await fetch(`${API}/v1/gas?chain=base`, {
      headers: { "PAYMENT-SIGNATURE": "not-a-real-payment" },
    });
    check("garbage PAYMENT-SIGNATURE -> 402", garbage.status === 402, `got ${garbage.status}`);

    // --- wrong amount payment (pay for gas, call token) -> 402 ---
    const wrongRoute = await fetch(
      `${API}/v1/token?chain=base&address=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`,
      { headers: { "PAYMENT-SIGNATURE": signatureHeader } } // gas-priced payload ($0.001 < $0.002)
    );
    check("underpaid payload on pricier route -> 402", wrongRoute.status === 402, `got ${wrongRoute.status}`);
  } finally {
    server.kill("SIGTERM");
    facilitator.close();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error("Test crashed:", err);
  process.exit(1);
});
