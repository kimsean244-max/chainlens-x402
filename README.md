# ChainLens — pay-per-call on-chain read API for AI agents

ChainLens sells small, deterministic on-chain lookups to AI agents over the
[x402 protocol](https://docs.x402.org): the agent calls an endpoint, gets
`402 Payment Required` with the price, signs a USDC payment on Base, retries,
and receives the data plus an on-chain settlement receipt. No account, no API
key, no subscription — for buyer or seller.

Payments settle in **USDC on Base** directly to the configured `PAY_TO` wallet
via a facilitator (default: [PayAI](https://facilitator.payai.network), keyless).

## Endpoints

| Route | Price | What it returns |
|---|---|---|
| `GET /v1/token?chain=&address=` | $0.002 | ERC-20 metadata: name, symbol, decimals, total supply (+ formatted) |
| `GET /v1/balance?chain=&address=&token=` | $0.002 | Native balance; ERC-20 balance too when `token` is given |
| `GET /v1/contract?chain=&address=` | $0.003 | Is-contract check, bytecode size, EIP-1967 proxy implementation |
| `GET /v1/gas?chain=` | $0.001 | Gas price + latest block base fee (wei and gwei) |
| `GET /v1/tx?chain=&hash=` | $0.002 | Tx status (pending/success/reverted), block, from/to, value, gas used |

Chains: `base`, `ethereum`, `polygon`, `arbitrum`, `optimism`, `bsc`
(read via public RPCs — no API keys).

Free routes: `GET /` (service info), `GET /health`, `GET /openapi.json`
(OpenAPI 3.1 with `x-payment-info`), `GET /.well-known/x402` (discovery manifest).
Every paid route's 402 also carries x402 **Bazaar discovery metadata**, and
GET/HEAD probes both answer 402, as discovery indexers require.

## Run locally

```bash
npm install
npm start            # listens on :4021 (PORT env)
```

Test the payment flow (mock facilitator + Base Sepolia config, no real funds):

```bash
npm test             # 21 checks: 402 shape, paid 200 + receipt, rejection paths
```

Try it by hand:

```bash
curl -i "http://localhost:4021/v1/gas?chain=base"   # -> 402 + PAYMENT-REQUIRED header
```

## Configuration

See `.env.example`. The important ones:

- `PAY_TO` — wallet receiving USDC.
- `NETWORK` — `eip155:8453` (Base mainnet, default) or `eip155:84532` (Base Sepolia).
- `FACILITATOR_URL` — default PayAI (keyless). For **Agentic.Market / x402 Bazaar
  indexing**, settlements must go through Coinbase's CDP facilitator
  (`https://api.cdp.coinbase.com/platform/v2/x402`), which requires CDP API
  credentials sent as JWT auth headers — see REPORT.md for the switch-over steps.

## Deploy (free options)

The service is a plain Node 24 HTTP app (`Dockerfile` included). Any always-on
host works; discovery indexers prefer a real hostname over tunnel domains:

- **Fly.io / Railway / Render** — deploy the Dockerfile or `npm start`. Note
  Render's free tier sleeps when idle (cold starts can fail indexer probes).
- **Oracle Cloud Always Free VM** — truly always-on; needs an Oracle account.
- **Cloudflare Tunnel from an always-on machine** — free, but tunnel hostnames
  are weighted lower by some indexers and refused by PayAI's catalog; a cheap
  domain (~$1–10/yr) pointed at the tunnel fixes that.

## How buyers pay (for agent developers)

1. `GET /v1/token?chain=base&address=0x...` → `402` + `PAYMENT-REQUIRED` header
   (base64 JSON: scheme `exact`, network, USDC asset, amount, `payTo`).
2. Sign an EIP-3009 `transferWithAuthorization` for that amount (any x402
   client SDK does this) and retry with the `PAYMENT-SIGNATURE` header.
3. `200` + JSON data + `PAYMENT-RESPONSE` header with the settlement tx hash.

## Layout

```
src/server.js            Express app + @x402/express payment middleware + routes
src/rpc.js               Public-RPC reads + ABI decoding (no keys, no signing)
test/mock-facilitator.js Local facilitator stub (tests only — never production)
test/test.js             End-to-end payment-flow tests
```
