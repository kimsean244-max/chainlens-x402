// ChainLens — pay-per-call on-chain read API for AI agents (x402, USDC on Base).
//
// Paid routes are protected by the official @x402/express middleware (x402 v2,
// "exact" scheme). A facilitator verifies + settles each payment; USDC lands
// directly in PAY_TO. Free routes: /, /health, /openapi.json, /.well-known/x402.
//
// Configuration (env):
//   PORT                     listen port (default 4021)
//   PAY_TO                   wallet that receives USDC (default: owner wallet below)
//   NETWORK                  CAIP-2 network for payments (default eip155:8453 = Base mainnet;
//                            use eip155:84532 for Base Sepolia testnet)
//   FACILITATOR_URL          facilitator base URL (default: PayAI — keyless, works
//                            out of the box. For Agentic.Market/Bazaar indexing use
//                            the Coinbase CDP facilitator instead:
//                            https://api.cdp.coinbase.com/platform/v2/x402 — that one
//                            requires CDP API credentials, see README)
//   FACILITATOR_BEARER_TOKEN optional static bearer token for the facilitator
//   CONTACT_EMAIL            contact email published in OpenAPI/discovery docs

import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import {
  declareDiscoveryExtension,
  bazaarResourceServerExtension,
} from "@x402/extensions/bazaar";
import {
  CHAINS,
  getTokenInfo,
  getBalance,
  getContractInfo,
  getGas,
  getTx,
} from "./rpc.js";

const PORT = Number(process.env.PORT || 4021);
const PAY_TO =
  process.env.PAY_TO || "0x6f565a90E71333aEB318b50548D6b1Dd9ecA8a38";
const NETWORK = process.env.NETWORK || "eip155:8453";
const FACILITATOR_URL =
  process.env.FACILITATOR_URL || "https://facilitator.payai.network";
const CONTACT_EMAIL = process.env.CONTACT_EMAIL || "kimsean244@gmail.com";
const SERVICE_NAME = "ChainLens";

// ---------- tiny TTL cache (be gentle with public RPCs) ----------
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await fn();
  cache.set(key, { value, expires: Date.now() + ttlMs });
  return value;
}

// ---------- paid route definitions ----------
const CHAIN_ENUM = Object.keys(CHAINS);
const chainInput = { chain: "base" };
const chainSchema = {
  properties: {
    chain: { type: "string", enum: CHAIN_ENUM, description: "Chain key" },
  },
  required: ["chain"],
};

function paidRoute(price, description, discovery) {
  return {
    accepts: [{ scheme: "exact", payTo: PAY_TO, price, network: NETWORK }],
    description,
    mimeType: "application/json",
    serviceName: SERVICE_NAME,
    tags: ["onchain", "evm", "token", "wallet", "gas"],
    extensions: declareDiscoveryExtension(discovery),
  };
}

const routes = {
  "GET /v1/token": paidRoute(
    "$0.002",
    "ERC-20 token metadata (name, symbol, decimals, total supply) for any token contract on Base, Ethereum, Polygon, Arbitrum, Optimism or BSC. Use before interacting with an unfamiliar token.",
    {
      method: "GET",
      input: { chain: "base", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
      inputSchema: {
        properties: {
          chain: { type: "string", enum: CHAIN_ENUM },
          address: { type: "string", description: "Token contract address (0x...)" },
        },
        required: ["chain", "address"],
      },
      output: {
        example: {
          chain: "base",
          chainId: 8453,
          address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          isErc20: true,
          name: "USD Coin",
          symbol: "USDC",
          decimals: 6,
          totalSupply: "123456789000000",
          totalSupplyFormatted: "123456789",
          explorer: "https://basescan.org/token/0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        },
      },
    }
  ),
  "GET /v1/balance": paidRoute(
    "$0.002",
    "Native coin balance of any wallet, plus optional ERC-20 balance when a token address is given. Works on Base, Ethereum, Polygon, Arbitrum, Optimism and BSC.",
    {
      method: "GET",
      input: { chain: "base", address: "0x6f565a90E71333aEB318b50548D6b1Dd9ecA8a38" },
      inputSchema: {
        properties: {
          chain: { type: "string", enum: CHAIN_ENUM },
          address: { type: "string", description: "Wallet address (0x...)" },
          token: { type: "string", description: "Optional ERC-20 contract address" },
        },
        required: ["chain", "address"],
      },
      output: {
        example: {
          chain: "base",
          chainId: 8453,
          address: "0x6f565a90E71333aEB318b50548D6b1Dd9ecA8a38",
          native: { symbol: "ETH", balance: "1000000000000000000", balanceFormatted: "1" },
          token: null,
          explorer: "https://basescan.org/address/0x6f565a90E71333aEB318b50548D6b1Dd9ecA8a38",
        },
      },
    }
  ),
  "GET /v1/contract": paidRoute(
    "$0.003",
    "Contract check for an address: is it a contract, bytecode size, and EIP-1967 proxy implementation if present. Use to distinguish wallets from contracts and spot proxies before calling.",
    {
      method: "GET",
      input: { chain: "base", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
      inputSchema: {
        properties: {
          chain: { type: "string", enum: CHAIN_ENUM },
          address: { type: "string", description: "Address to inspect (0x...)" },
        },
        required: ["chain", "address"],
      },
      output: {
        example: {
          chain: "base",
          chainId: 8453,
          address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          isContract: true,
          bytecodeBytes: 1234,
          isEip1967Proxy: true,
          implementation: "0x0000000000000000000000000000000000000000",
          explorer: "https://basescan.org/address/0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        },
      },
    }
  ),
  "GET /v1/gas": paidRoute(
    "$0.001",
    "Current gas price and latest block base fee for Base, Ethereum, Polygon, Arbitrum, Optimism or BSC. Use before sending a transaction to estimate cost.",
    {
      method: "GET",
      input: chainInput,
      inputSchema: chainSchema,
      output: {
        example: {
          chain: "base",
          chainId: 8453,
          blockNumber: 39000000,
          gasPriceWei: "1000000",
          gasPriceGwei: "0.001",
          baseFeeWei: "500000",
          baseFeeGwei: "0.0005",
        },
      },
    }
  ),
  "GET /v1/tx": paidRoute(
    "$0.002",
    "Transaction status lookup by hash: pending/success/reverted, block number, from/to, value and gas used. Use to confirm whether a transaction landed.",
    {
      method: "GET",
      input: { chain: "base", hash: "0x0000000000000000000000000000000000000000000000000000000000000000" },
      inputSchema: {
        properties: {
          chain: { type: "string", enum: CHAIN_ENUM },
          hash: { type: "string", description: "Transaction hash (0x...)" },
        },
        required: ["chain", "hash"],
      },
      output: {
        example: {
          chain: "base",
          chainId: 8453,
          hash: "0x0000000000000000000000000000000000000000000000000000000000000000",
          status: "success",
          blockNumber: 39000000,
          from: "0x6f565a90E71333aEB318b50548D6b1Dd9ecA8a38",
          to: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          valueWei: "0",
          valueFormatted: "0",
          nativeSymbol: "ETH",
          gasUsed: 21000,
          effectiveGasPriceWei: "1000000",
          explorer: "https://basescan.org/tx/0x0000000000000000000000000000000000000000000000000000000000000000",
        },
      },
    }
  ),
};

// ---------- x402 setup ----------
const facilitatorConfig = { url: FACILITATOR_URL };
if (process.env.FACILITATOR_BEARER_TOKEN) {
  const headers = { Authorization: `Bearer ${process.env.FACILITATOR_BEARER_TOKEN}` };
  facilitatorConfig.createAuthHeaders = async () => ({
    verify: headers,
    settle: headers,
    supported: headers,
  });
}
const facilitatorClient = new HTTPFacilitatorClient(facilitatorConfig);
const resourceServer = new x402ResourceServer(facilitatorClient)
  .register(NETWORK, new ExactEvmScheme())
  .registerExtension(bazaarResourceServerExtension);

// ---------- app ----------
const app = express();
app.disable("x-powered-by");
// Behind Railway's TLS-terminating proxy: without this, req.protocol is
// "http" and the x402 payment-required resource.url is advertised as http://
// even though the endpoint is served over https (flagged by x402 Doctor).
app.set("trust proxy", 1);
app.use(express.json());
// CORS for browser agents: they must be able to read the 402 quote headers.
app.use((_req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader(
    "Access-Control-Expose-Headers",
    "PAYMENT-REQUIRED, PAYMENT-RESPONSE",
  );
  next();
});

// Free routes (registered before the payment middleware; unlisted routes are never charged)
app.get("/", (_req, res) => {
  res.json({
    service: SERVICE_NAME,
    description:
      "Pay-per-call on-chain read API for AI agents. ERC-20 metadata, wallet balances, contract/proxy checks, gas prices and tx status across Base, Ethereum, Polygon, Arbitrum, Optimism and BSC. Paid in USDC over x402 — no account, no API key.",
    payment: { protocol: "x402", scheme: "exact", network: NETWORK, payTo: PAY_TO },
    endpoints: Object.entries(routes).map(([route, cfg]) => ({
      route,
      price: cfg.accepts[0].price,
      description: cfg.description,
    })),
    docs: "/openapi.json",
    discovery: "/.well-known/x402",
  });
});

app.get("/health", (_req, res) => res.json({ ok: true, service: SERVICE_NAME }));

app.get("/.well-known/x402", (_req, res) => {
  res.json({
    version: 1,
    service: SERVICE_NAME,
    contact: CONTACT_EMAIL,
    payment: { protocol: "x402", scheme: "exact", network: NETWORK, payTo: PAY_TO },
    resources: Object.entries(routes).map(([route, cfg]) => {
      const [method, path] = route.split(" ");
      return { method, path, price: cfg.accepts[0].price, description: cfg.description };
    }),
  });
});

app.get("/openapi.json", (_req, res) => res.json(buildOpenApi()));

// true402-style service manifest (also usable by other registries)
app.get("/.well-known/x402-service.json", (req, res) => {
  const origin = `${req.protocol}://${req.get("host")}`;
  res.json({
    x402: "1.0",
    name: SERVICE_NAME,
    description:
      "Pay-per-call on-chain read API for AI agents: ERC-20 metadata, wallet balances, contract/proxy checks, gas prices and tx status across Base, Ethereum, Polygon, Arbitrum, Optimism and BSC. USDC over x402, no account or API key.",
    capabilities: [
      "crypto",
      "onchain-data",
      "token-metadata",
      "wallet-balance",
      "gas",
      "tx-status",
      "contract-check",
    ],
    pricing: { currency: "USDC", base: "0.001", unit: "request" },
    payment: {
      address: PAY_TO,
      chain: "base-mainnet",
      facilitator: FACILITATOR_URL,
    },
    endpoint: `${origin}/v1/gas`,
    endpoints: Object.entries(routes).map(([route, cfg]) => {
      const [method, path] = route.split(" ");
      return { method, path, price: cfg.accepts[0].price, description: cfg.description };
    }),
    contact: CONTACT_EMAIL,
  });
});

// llms.txt — plain-text summary for LLM/agent discovery
app.get("/llms.txt", (req, res) => {
  const origin = `${req.protocol}://${req.get("host")}`;
  const lines = Object.entries(routes).map(([route, cfg]) => {
    const [method, path] = route.split(" ");
    return `- ${method} ${origin}${path} — ${cfg.accepts[0].price}/call — ${cfg.description}`;
  });
  res
    .type("text/plain")
    .send(
      [
        "# ChainLens",
        "",
        "Pay-per-call on-chain read API for AI agents. Paid in USDC on Base over the x402 protocol (exact scheme) — no account, no API key. An unpaid request returns HTTP 402 with payment terms in the PAYMENT-REQUIRED header; sign the EIP-3009 authorization and retry with PAYMENT-SIGNATURE.",
        "",
        `Pay to: ${PAY_TO} (USDC on Base, eip155:8453)`,
        `OpenAPI: ${origin}/openapi.json`,
        `Discovery: ${origin}/.well-known/x402`,
        `Contact: ${CONTACT_EMAIL}`,
        "",
        "## Paid endpoints",
        ...lines,
        "",
        "Chains: base, ethereum, polygon, arbitrum, optimism, bsc (pass ?chain=).",
        "Example: GET /v1/gas?chain=base",
        "",
      ].join("\n")
    );
});

// 402 Index domain verification: serves only the SHA-256 hash issued by
// POST https://402index.io/api/v1/claim, set via env at deploy time.
app.get("/.well-known/402index-verify.txt", (_req, res) => {
  const hash = process.env.INDEX402_VERIFY_HASH;
  if (!hash) return res.status(404).type("text/plain").send("not configured");
  res.type("text/plain").send(hash);
});

// Payment middleware (charges only the routes listed above)
app.use(paymentMiddleware(routes, resourceServer));

// Paid handlers
function handler(fn) {
  return async (req, res) => {
    try {
      res.json(await fn(req.query));
    } catch (err) {
      const status = err.status || 502;
      res.status(status).json({ error: err.message || "Upstream RPC failure" });
    }
  };
}

app.get(
  "/v1/token",
  handler((q) =>
    cached(`token:${q.chain}:${String(q.address).toLowerCase()}`, 60_000, () =>
      getTokenInfo(q.chain, q.address)
    )
  )
);
app.get(
  "/v1/balance",
  handler((q) => getBalance(q.chain, q.address, q.token || undefined))
);
app.get(
  "/v1/contract",
  handler((q) =>
    cached(`contract:${q.chain}:${String(q.address).toLowerCase()}`, 60_000, () =>
      getContractInfo(q.chain, q.address)
    )
  )
);
app.get(
  "/v1/gas",
  handler((q) => cached(`gas:${q.chain}`, 5_000, () => getGas(q.chain)))
);
app.get("/v1/tx", handler((q) => getTx(q.chain, q.hash)));

app.use((_req, res) => res.status(404).json({ error: "Not found" }));

function buildOpenApi() {
  const paymentInfo = (price) => ({
    "x-payment-info": {
      protocol: "x402",
      scheme: "exact",
      network: NETWORK,
      asset: "USDC",
      price,
      payTo: PAY_TO,
    },
  });
  const param = (name, description, required = true) => ({
    name,
    in: "query",
    required,
    description,
    schema: { type: "string" },
  });
  const ok = (description) => ({
    description,
    content: { "application/json": { schema: { type: "object" } } },
  });
  const payRequired = {
    description: "Payment required (x402). Retry with PAYMENT-SIGNATURE header.",
  };
  return {
    openapi: "3.1.0",
    info: {
      title: SERVICE_NAME,
      version: "1.0.0",
      description:
        "Pay-per-call on-chain read API for AI agents: ERC-20 metadata, wallet balances, contract/proxy checks, gas prices, tx status. Paid in USDC over x402 (exact scheme), no account or API key.",
      contact: { email: CONTACT_EMAIL },
    },
    paths: {
      "/v1/token": {
        get: {
          summary: "ERC-20 token metadata",
          parameters: [param("chain", "base | ethereum | polygon | arbitrum | optimism | bsc"), param("address", "Token contract address")],
          responses: { 200: ok("Token metadata"), 402: payRequired },
          ...paymentInfo("$0.002"),
        },
      },
      "/v1/balance": {
        get: {
          summary: "Wallet native + optional ERC-20 balance",
          parameters: [
            param("chain", "base | ethereum | polygon | arbitrum | optimism | bsc"),
            param("address", "Wallet address"),
            param("token", "Optional ERC-20 contract address", false),
          ],
          responses: { 200: ok("Balances"), 402: payRequired },
          ...paymentInfo("$0.002"),
        },
      },
      "/v1/contract": {
        get: {
          summary: "Contract / EIP-1967 proxy check",
          parameters: [param("chain", "base | ethereum | polygon | arbitrum | optimism | bsc"), param("address", "Address to inspect")],
          responses: { 200: ok("Contract info"), 402: payRequired },
          ...paymentInfo("$0.003"),
        },
      },
      "/v1/gas": {
        get: {
          summary: "Current gas price + base fee",
          parameters: [param("chain", "base | ethereum | polygon | arbitrum | optimism | bsc")],
          responses: { 200: ok("Gas info"), 402: payRequired },
          ...paymentInfo("$0.001"),
        },
      },
      "/v1/tx": {
        get: {
          summary: "Transaction status by hash",
          parameters: [param("chain", "base | ethereum | polygon | arbitrum | optimism | bsc"), param("hash", "Transaction hash")],
          responses: { 200: ok("Tx info"), 402: payRequired },
          ...paymentInfo("$0.002"),
        },
      },
    },
  };
}

const server = app.listen(PORT, () => {
  console.log(
    `${SERVICE_NAME} listening on :${PORT} | network=${NETWORK} payTo=${PAY_TO} facilitator=${FACILITATOR_URL}`
  );
});

export { app, server };
