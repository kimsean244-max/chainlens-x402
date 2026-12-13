// ChainLens RPC layer: minimal JSON-RPC over public endpoints (no API keys).
// All reads are deterministic eth_* calls; nothing here signs or sends transactions.

export const CHAINS = {
  base: {
    chainId: 8453,
    name: "Base",
    rpc: "https://base-rpc.publicnode.com",
    nativeSymbol: "ETH",
    explorer: "https://basescan.org",
  },
  ethereum: {
    chainId: 1,
    name: "Ethereum",
    rpc: "https://ethereum-rpc.publicnode.com",
    nativeSymbol: "ETH",
    explorer: "https://etherscan.io",
  },
  polygon: {
    chainId: 137,
    name: "Polygon",
    rpc: "https://polygon-bor-rpc.publicnode.com",
    nativeSymbol: "POL",
    explorer: "https://polygonscan.com",
  },
  arbitrum: {
    chainId: 42161,
    name: "Arbitrum One",
    rpc: "https://arb1.arbitrum.io/rpc",
    nativeSymbol: "ETH",
    explorer: "https://arbiscan.io",
  },
  optimism: {
    chainId: 10,
    name: "Optimism",
    rpc: "https://mainnet.optimism.io",
    nativeSymbol: "ETH",
    explorer: "https://optimistic.etherscan.io",
  },
  bsc: {
    chainId: 56,
    name: "BNB Smart Chain",
    rpc: "https://bsc-dataseed.binance.org",
    nativeSymbol: "BNB",
    explorer: "https://bscscan.com",
  },
};

const RPC_TIMEOUT_MS = 10_000;

export function getChain(chainKey) {
  const key = String(chainKey || "").toLowerCase();
  const chain = CHAINS[key];
  if (!chain) {
    const err = new Error(
      `Unknown chain "${chainKey}". Supported: ${Object.keys(CHAINS).join(", ")}`
    );
    err.status = 400;
    throw err;
  }
  return { key, ...chain };
}

export function assertAddress(address, field = "address") {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(address || ""))) {
    const err = new Error(`Invalid ${field}: expected 0x + 40 hex chars`);
    err.status = 400;
    throw err;
  }
  return address;
}

export function assertTxHash(hash) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(String(hash || ""))) {
    const err = new Error("Invalid hash: expected 0x + 64 hex chars");
    err.status = 400;
    throw err;
  }
  return hash;
}

let rpcId = 0;

export async function rpc(chain, method, params = []) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
  try {
    const res = await fetch(chain.rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`RPC HTTP ${res.status} from ${chain.rpc}`);
    const json = await res.json();
    if (json.error) {
      const err = new Error(`RPC error: ${json.error.message || JSON.stringify(json.error)}`);
      err.rpcError = json.error;
      throw err;
    }
    return json.result;
  } finally {
    clearTimeout(timer);
  }
}

// --- ABI helpers (only what the endpoints need) ---

const SELECTORS = {
  name: "0x06fdde03",
  symbol: "0x95d89b41",
  decimals: "0x313ce567",
  totalSupply: "0x18160ddd",
  balanceOf: "0x70a08231",
};

function encodeAddressArg(address) {
  return address.toLowerCase().replace(/^0x/, "").padStart(64, "0");
}

export async function ethCall(chain, to, data) {
  return rpc(chain, "eth_call", [{ to, data }, "latest"]);
}

export function decodeUint256(hex) {
  if (!hex || hex === "0x") return null;
  return BigInt(hex);
}

/** Decode an ABI string return; falls back to bytes32 (pre-standard tokens like old MKR). */
export function decodeString(hex) {
  if (!hex || hex === "0x") return null;
  const body = hex.slice(2);
  if (body.length === 64) {
    // bytes32-encoded string
    const bytes = Buffer.from(body, "hex");
    const end = bytes.indexOf(0);
    return bytes.subarray(0, end === -1 ? 32 : end).toString("utf8");
  }
  const length = Number(BigInt("0x" + body.slice(64, 128)));
  const dataHex = body.slice(128, 128 + length * 2);
  return Buffer.from(dataHex, "hex").toString("utf8");
}

/** Format a raw uint256 amount with the given decimals, as a decimal string. */
export function formatUnits(raw, decimals) {
  const value = typeof raw === "bigint" ? raw : BigInt(raw);
  const d = Number(decimals);
  if (d === 0) return value.toString();
  const s = value.toString().padStart(d + 1, "0");
  const whole = s.slice(0, -d);
  const frac = s.slice(-d).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

async function callString(chain, to, selector) {
  try {
    return decodeString(await ethCall(chain, to, selector));
  } catch {
    return null;
  }
}

async function callUint(chain, to, selector) {
  try {
    return decodeUint256(await ethCall(chain, to, selector));
  } catch {
    return null;
  }
}

// --- Endpoint implementations ---

export async function getTokenInfo(chainKey, address) {
  const chain = getChain(chainKey);
  assertAddress(address);
  const [name, symbol, decimalsRaw, totalSupplyRaw] = await Promise.all([
    callString(chain, address, SELECTORS.name),
    callString(chain, address, SELECTORS.symbol),
    callUint(chain, address, SELECTORS.decimals),
    callUint(chain, address, SELECTORS.totalSupply),
  ]);
  const decimals = decimalsRaw === null ? null : Number(decimalsRaw);
  return {
    chain: chain.key,
    chainId: chain.chainId,
    address,
    isErc20: name !== null || symbol !== null || decimals !== null,
    name,
    symbol,
    decimals,
    totalSupply: totalSupplyRaw === null ? null : totalSupplyRaw.toString(),
    totalSupplyFormatted:
      totalSupplyRaw === null || decimals === null
        ? null
        : formatUnits(totalSupplyRaw, decimals),
    explorer: `${chain.explorer}/token/${address}`,
  };
}

export async function getBalance(chainKey, address, tokenAddress) {
  const chain = getChain(chainKey);
  assertAddress(address);
  const nativeRaw = BigInt(await rpc(chain, "eth_getBalance", [address, "latest"]));
  const result = {
    chain: chain.key,
    chainId: chain.chainId,
    address,
    native: {
      symbol: chain.nativeSymbol,
      balance: nativeRaw.toString(),
      balanceFormatted: formatUnits(nativeRaw, 18),
    },
    token: null,
    explorer: `${chain.explorer}/address/${address}`,
  };
  if (tokenAddress) {
    assertAddress(tokenAddress, "token");
    const [balRaw, decimalsRaw, symbol] = await Promise.all([
      callUint(chain, tokenAddress, SELECTORS.balanceOf + encodeAddressArg(address)),
      callUint(chain, tokenAddress, SELECTORS.decimals),
      callString(chain, tokenAddress, SELECTORS.symbol),
    ]);
    const decimals = decimalsRaw === null ? null : Number(decimalsRaw);
    result.token = {
      address: tokenAddress,
      symbol,
      decimals,
      balance: balRaw === null ? null : balRaw.toString(),
      balanceFormatted:
        balRaw === null || decimals === null ? null : formatUnits(balRaw, decimals),
    };
  }
  return result;
}

// EIP-1967 implementation slot
const EIP1967_IMPL_SLOT =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

export async function getContractInfo(chainKey, address) {
  const chain = getChain(chainKey);
  assertAddress(address);
  const [code, implRaw] = await Promise.all([
    rpc(chain, "eth_getCode", [address, "latest"]),
    rpc(chain, "eth_getStorageAt", [address, EIP1967_IMPL_SLOT, "latest"]).catch(() => null),
  ]);
  const isContract = code !== "0x" && code.length > 2;
  const bytecodeBytes = isContract ? (code.length - 2) / 2 : 0;
  let implementation = null;
  if (implRaw && implRaw !== "0x" + "0".repeat(64)) {
    implementation = "0x" + implRaw.slice(-40);
  }
  return {
    chain: chain.key,
    chainId: chain.chainId,
    address,
    isContract,
    bytecodeBytes,
    isEip1967Proxy: implementation !== null,
    implementation,
    explorer: `${chain.explorer}/address/${address}`,
  };
}

export async function getGas(chainKey) {
  const chain = getChain(chainKey);
  const [gasPriceHex, block] = await Promise.all([
    rpc(chain, "eth_gasPrice", []),
    rpc(chain, "eth_getBlockByNumber", ["latest", false]),
  ]);
  const gasPriceWei = BigInt(gasPriceHex);
  const baseFeeWei = block?.baseFeePerGas ? BigInt(block.baseFeePerGas) : null;
  return {
    chain: chain.key,
    chainId: chain.chainId,
    blockNumber: block ? Number(BigInt(block.number)) : null,
    gasPriceWei: gasPriceWei.toString(),
    gasPriceGwei: formatUnits(gasPriceWei, 9),
    baseFeeWei: baseFeeWei === null ? null : baseFeeWei.toString(),
    baseFeeGwei: baseFeeWei === null ? null : formatUnits(baseFeeWei, 9),
  };
}

export async function getTx(chainKey, hash) {
  const chain = getChain(chainKey);
  assertTxHash(hash);
  const [tx, receipt] = await Promise.all([
    rpc(chain, "eth_getTransactionByHash", [hash]),
    rpc(chain, "eth_getTransactionReceipt", [hash]),
  ]);
  if (!tx) {
    const err = new Error("Transaction not found (unknown hash or not yet propagated)");
    err.status = 404;
    throw err;
  }
  const valueWei = BigInt(tx.value);
  return {
    chain: chain.key,
    chainId: chain.chainId,
    hash,
    status: receipt ? (receipt.status === "0x1" ? "success" : "reverted") : "pending",
    blockNumber: tx.blockNumber ? Number(BigInt(tx.blockNumber)) : null,
    from: tx.from,
    to: tx.to,
    valueWei: valueWei.toString(),
    valueFormatted: formatUnits(valueWei, 18),
    nativeSymbol: chain.nativeSymbol,
    gasUsed: receipt ? Number(BigInt(receipt.gasUsed)) : null,
    effectiveGasPriceWei: receipt?.effectiveGasPrice
      ? BigInt(receipt.effectiveGasPrice).toString()
      : null,
    explorer: `${chain.explorer}/tx/${hash}`,
  };
}
