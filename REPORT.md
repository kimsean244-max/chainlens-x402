# ChainLens — x402 micro-API build report

Built 2026-12-06. Code: `~/workspace/x402-api/` (Node 24, Express, official
`@x402/*` SDK v2.33.0). Payout wallet: `0x6f565a90E71333aEB318b50548D6b1Dd9ecA8a38`
(aa main EVM e0), USDC on Base mainnet.

## 1. The API chosen, and why

**ChainLens** — five pay-per-call on-chain read endpoints (ERC-20 metadata,
wallet balances, contract/EIP-1967-proxy check, gas price, tx status) across
Base, Ethereum, Polygon, Arbitrum, Optimism and BSC, priced **$0.001–$0.003/call**.

Why this, from market research (late 2026):

- **Crypto & DeFi is the largest x402 revenue category** — 497 merchants,
  $34,674 settled in 30 days, ahead of every other category
  ([decipherclub analysis](https://www.decipherclub.com/why-x402-merchants-are-poor/)).
- **Proven demand for exactly this shape**: AllTheBot sells Base reads
  (wallet/token/allowance/tx/gas) from $0.002 and had 72 distinct buyers in
  30 days; Arysphere sells token verdicts at $0.002–$0.01
  ([x402-list catalog](https://x402-list.com/services/category/ai?sort=buyers&dir=desc&page=3)).
  Median Base x402 payment is $0.006 ([Bitquery audit](https://payzum.com/blog/x402-audit-sellers-earnings/)),
  so $0.001–0.003 sits at the low, impulse-buy end.
- **Deterministic and key-free**: every answer is a plain `eth_*` RPC read
  against public endpoints. No paid data provider, no LLM cost, no API keys —
  marginal cost per call ≈ $0, so even cent-level revenue is profit.
- **Differentiator**: most listed sellers are Base-only; ChainLens covers six
  chains behind one wallet/price list, which matters to multi-chain agents
  (including our own airdrop/testnet workflows).
- **Fits the operator**: the user already runs crypto agent infrastructure;
  the same endpoints are useful internally for garapan checks.

Deliberately avoided: web search/extraction (dominated by Tavily/Exa/Parallel
with real infra), LLM inference (needs a paid model backend), anything with
per-call COGS.

## 2. How x402 selling works (verified against live docs + SDK)

Flow: unpaid call → `402` + `PAYMENT-REQUIRED` header (base64 JSON: scheme
`exact`, network `eip155:8453`, USDC asset, amount in atomic units, `payTo`) →
buyer signs an EIP-3009 authorization and retries with `PAYMENT-SIGNATURE` →
server asks a **facilitator** to `/verify` then `/settle` on-chain → `200` +
data + `PAYMENT-RESPONSE` receipt with tx hash. Buyer needs no account and no
gas; the facilitator submits the transfer.

Facilitator options (all verified working or documented):

| Facilitator | URL | Cost / auth | Discovery effect |
|---|---|---|---|
| **PayAI** (default in code) | `https://facilitator.payai.network` | Free, keyless | Settlements catalog into PayAI's discovery list |
| Coinbase CDP | `https://api.cdp.coinbase.com/platform/v2/x402` | CDP API key (JWT); 1,000 free settlements/mo, then $0.001/tx | **Required for Agentic.Market / x402 Bazaar indexing** |
| x402.org | `https://x402.org/facilitator` | Free, no key | Testnet only (Base Sepolia) — used for dev testing |

Sources: [Rightshold seller guide](https://www.rightshold.com/answers/how-to-accept-x402-payments-on-an-api),
[facilitator presets](https://docs.rine.network/payments/facilitators/),
[dev.to x402 walkthrough](https://dev.to/tanod/how-ai-agents-pay-for-apis-per-call-with-x402-and-where-they-find-them-3h3j).

## 3. Listing steps — Agentic.Market, HIVE402, and the other free directories

There is **no single registration form**; each directory has its own door.
All are free. Ordered by effort/impact:

1. **Deploy to a public HTTPS hostname** (prerequisite for everything; see §5).
   Indexers probe the live 402 and read `/openapi.json`. Tunnel hostnames
   (ngrok etc.) are weighted lower and **refused by PayAI's catalog** — a host
   subdomain (fly.dev, onrender.com…) or own domain is fine.
2. **x402scan** — register the origin at x402scan.com/resources/register; it
   reads `/openapi.json` (already includes `x-payment-info` + contact email)
   and verifies the live 402. Minutes of work.
3. **Agent402** — `POST https://agent402.tools/api/index/register`
   `{"origin": "https://<host>"}`; listed sellers can be routed buyers by its
   Smart Order Router.
4. **402 Index** — `POST https://402index.io/api/v1/register`
   `{url, name, protocol}`; probed, then review.
5. **x402dash** — `POST https://api.x402dash.com/v1/register` `{"url": "..."}`;
   liveness-checked every 30 min.
6. **PayAPI Market** — `POST https://payapi.market/api/agent/submit-listing`
   with route URL + contact email; goes live "settlement-verified" after
   PayAPI pays one test call itself (free for routes ≤ $0.10 — ours qualify).
7. **HIVE402** (ScriptMasterLabs) — free listing via its MCP `list_endpoint`
   tool (`https://hive402.scriptmasterlabs.com/mcp`) or the seller dashboard
   at hive402.scriptmasterlabs.com/apply. Guest sellers settle direct to their
   own wallet at **0% platform fee** on endpoint sales; optionally route
   settlement through their OMNIGATE facilitator (Base USDC, 0.005 USDC fee
   with a daily waiver budget). Catalog is probe-verified, so the endpoint
   must answer a valid 402 when probed — it does.
   ([HIVE402 seller guide](https://dev.to/scriptmasterlabs01/how-do-ai-agents-buy-paid-api-endpoints-and-how-do-sellers-list-them-on-hive402-5cg6))
8. **Agentic.Market** (Coinbase) — no form: a route is auto-indexed after
   **one successful paid call settles through the CDP facilitator**, provided
   the 402 declares Bazaar discovery metadata (ChainLens does — verified in
   tests). Indexing takes ≤15 min; routes with no settlement for 30 days are
   delisted. This requires switching `FACILITATOR_URL` to CDP and adding CDP
   JWT auth (see §5). Validate first with Agentic.Market's free endpoint
   validator.
   ([directory guide](https://youraitools.co/guides/where-to-list-x402-api),
   [seller field report](https://dev.to/regimecard/where-i-listed-my-x402-api-and-what-tripped-me-up-1lhf))

Practical sequence once deployed: steps 2–6 immediately (all agent-doable via
API calls), HIVE402 listing, then — only if pursuing Agentic.Market — the CDP
switch + one self-paid call to trigger indexing (a $0.001 call paid from any
funded Base wallet; note self-payments don't count as organic revenue, they
just trigger the index).

## 4. Test results (all local, no real funds moved)

`npm test` — **21/21 passed**. The suite boots the real server (Base Sepolia
payment config) against a mock facilitator that structurally validates
payloads, then checks:

- Free routes (`/`, `/openapi.json`, `/.well-known/x402`) answer 200 with
  payment metadata and contact email.
- Unpaid `GET /v1/gas` → **402** with decodable `PAYMENT-REQUIRED`:
  scheme `exact`, network `eip155:84532`, asset = Sepolia USDC, amount `1000`
  (=$0.001), `payTo` = owner wallet, **Bazaar discovery extension present**.
- `HEAD` on a paid route → 402 (indexer probes are read-only).
- Paid call using a **real EIP-3009 signature** produced by the official
  client SDK (`@x402/core/client` + `@x402/evm/exact/client`, throwaway test
  key) → mock facilitator verify/settle → **200 with live Base gas data** +
  `PAYMENT-RESPONSE` receipt (`success: true`).
- Paid `GET /v1/token` for Base USDC → real metadata (`USD Coin`, `USDC`, 6
  decimals) via public RPC.
- Garbage `PAYMENT-SIGNATURE` → 402; a $0.001 payload replayed against the
  $0.002 route → 402.

Also verified manually against **production mainnet config** (PayAI
facilitator): unpaid request returns a correct mainnet 402 (asset
`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, amount `2000`, owner `payTo`,
bazaar extension). With the CDP facilitator and no API key, the middleware
correctly refuses to initialize (401 from CDP `/supported`) — documented
behavior, not a bug: CDP requires credentials.

Not tested: a real mainnet settlement (would require spending real USDC —
user decision, ~$0.001–0.01 for a self-test).

## 5. What remains for the user

> **Deployment status (2026-12-06):** User approved Render deploy. Local prep
> done: `.gitignore` added, git repo initialized + committed (`dc800a3`,
> node_modules excluded), tests re-run 21/21, production-config smoke test
> confirms mainnet 402 + `/openapi.json` + `/.well-known/x402` all correct.
> Blocked on browser-only steps (no local GitHub/Render credentials; `gh` CLI
> unauthenticated): (a) create GitHub repo under `kimsean244-max` and push
> from `~/workspace/x402-api/`; (b) create Render account via GitHub OAuth
> (email `kimsean244@gmail.com`), create **Free** Web Service from the repo
> (Docker runtime, Dockerfile at repo root), env vars: `PAY_TO`
> (default already `0x6f565a90E71333aEB318b50548D6b1Dd9ecA8a38`),
> `FACILITATOR_URL=https://facilitator.payai.network`, `NETWORK=eip155:8453`,
> `CONTACT_EMAIL=kimsean244@gmail.com` (all also defaults in code — set them
> explicitly anyway); Render injects `PORT` automatically. **Do not add a
> credit card / do not upgrade.** After deploy: verify public URL returns 402
> unpaid + 200 on `/openapi.json` and `/.well-known/x402`, then run the free
> directory registrations in §3 (x402scan web form; Agent402 / 402 Index /
> x402dash / PayAPI via API POST; HIVE402 via MCP `list_endpoint`).

1. **Pick free hosting** (no account created by me, nothing deployed):
   - Fly.io / Railway (Dockerfile ready) — always-on, free allowances vary.
   - Render free tier — works but sleeps when idle; cold starts can fail
     indexer probes.
   - Oracle Cloud Always Free VM — best always-on option; needs Oracle account.
   - Cloudflare Tunnel from an always-on machine (e.g. the phone's Termux) —
     $0, but tunnel hostnames hurt discovery; pair with a cheap domain.
   The agent can do the deploy mechanics once the user picks/creates the account.
2. **Confirm the payout wallet**: `0x6f565a90E71333aEB318b50548D6b1Dd9ecA8a38`
   (aa main e0) is baked in as default `PAY_TO`. Confirm this is where USDC
   should land, or give another Base address.
3. **Decide on Agentic.Market**: worth it only with CDP credentials (free CDP
   account + API key; JWT auth via `@coinbase/cdp-sdk` — small code addition,
   agent-doable once keys exist). Without it, PayAI + x402scan + HIVE402 +
   Agent402 + 402 Index + PayAPI still give full discovery coverage except
   Coinbase's catalog.
4. **Optional $0.01 mainnet self-test**: one real paid call after deploy to
   prove settlement end-to-end (and to trigger Bazaar indexing if on CDP).

## 6. Realistic revenue expectations — read this before investing time

The x402 seller economy in late 2026 is real but **tiny and brutally skewed**:

- TRM Labs: agent-driven x402 volume ≈ **$5,000–$11,000/month across ALL
  sellers combined** ([dev.to analysis](https://dev.to/soloearn/how-much-do-x402-sellers-actually-earn-5hk2)).
- State of x402 (Oct 2026): only **91 of 37,495** seller wallets earned
  organic revenue (≥$100/30d, ≥3 buyers); **median seller earned $0.01/month**
  ([ScriptMasterLabs](https://scriptmasterlabs.com/how-many-businesses-earn-on-x402)).
- Decipherclub's 2,252-merchant census: median merchant earned **$0.06 in 30
  days**; 80% earned < $1; top 1% took 78.6% of revenue.
- Bitquery (Sep 2026): median Base seller $2.50/month; sellers with 10+
  payments keep 71% of buyers — demand compounds only after discovery.
- The earlier hunt's "$82K/day platform, ~$10/month average seller" figure is
  consistent with the *mean* being dragged up by a few winners; the *median*
  is cents.

**Honest expectation for ChainLens:** $0–$5/month for the first months, with
$0 the single most likely outcome; a good outcome (getting routed by
Agent402/HIVE402 and picked up by a few recurring agent buyers) might reach
$10–$50/month. Treat this as a **near-zero-cost option on a growing market**
plus reusable infrastructure for our own agent workflows — not as income to
plan around. The build cost is sunk; keeping it listed costs nothing but
hosting uptime.

## 7. Files

- `src/server.js` — Express + `@x402/express` middleware, routes, discovery, OpenAPI
- `src/rpc.js` — public-RPC reads + ABI decoding
- `test/mock-facilitator.js`, `test/test.js` — test harness (`npm test`)
- `README.md` — endpoint docs, run/deploy instructions
- `.env.example`, `Dockerfile` — config + container deploy
