// EVM facts. Uses Alchemy when ALCHEMY_API_KEY is set; otherwise free public
// endpoints (publicnode RPC + Blockscout). PROTOTYPE ONLY: production reads the
// internal account/transaction index, Token API and Prices API.
import { getJson } from './http.js';

export const EVM_NETWORKS = {
  'eth-mainnet':     { rpc: 'https://ethereum-rpc.publicnode.com',     scout: 'https://eth.blockscout.com' },
  'base-mainnet':    { rpc: 'https://base-rpc.publicnode.com',         scout: 'https://base.blockscout.com' },
  'arb-mainnet':     { rpc: 'https://arbitrum-one-rpc.publicnode.com', scout: 'https://arbitrum.blockscout.com' },
  'opt-mainnet':     { rpc: 'https://optimism-rpc.publicnode.com',     scout: 'https://optimism.blockscout.com' },
  'polygon-mainnet': { rpc: 'https://polygon-bor-rpc.publicnode.com',  scout: 'https://polygon.blockscout.com' },
};
const iso = (s) => (s ? new Date(Number(s) * 1000).toISOString() : null);
const units = (raw, dec) => Number(BigInt(raw)) / 10 ** Number(dec ?? 18);

export function createEvmProvider({ fetch, alchemyKey }) {
  const heads = new Map(), prices = new Map(), sent = new Map();
  const rpcUrl = (n) => (alchemyKey ? `https://${n}.g.alchemy.com/v2/${alchemyKey}` : EVM_NETWORKS[n].rpc);

  async function rpc(network, method, params) {
    const j = await getJson(fetch, rpcUrl(network), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    if (j.error) throw new Error(`${method}: ${j.error.message}`);
    return j.result;
  }

  function head(network) {
    if (!heads.has(network)) heads.set(network, rpc(network, 'eth_getBlockByNumber', ['latest', false])
      .then((b) => ({ height: Number(b.number), tag: b.number, asOf: iso(b.timestamp) })));
    return heads.get(network);
  }

  // Has this key sent on a given chain? Memoized. null = that chain did not answer.
  function hasSigned(network, address) {
    const k = network + ':' + address;
    if (!sent.has(k)) sent.set(k, rpc(network, 'eth_getTransactionCount', [address, 'latest']).then((n) => Number(n) > 0).catch(() => null));
    return sent.get(k);
  }

  // ---- Alchemy backend
  async function alchemyValue(network, address) {
    let usd = 0, pageKey, pages = 0;
    do {
      const j = await getJson(fetch, `https://api.g.alchemy.com/data/v1/${alchemyKey}/assets/tokens/by-address`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ addresses: [{ address, networks: [network] }], withMetadata: true, withPrices: true, ...(pageKey ? { pageKey } : {}) }),
      });
      for (const t of j.data.tokens || []) {
        const p = (t.tokenPrices || []).find((x) => x.currency === 'usd');
        if (!p || !t.tokenBalance || BigInt(t.tokenBalance) === 0n) continue;
        usd += units(t.tokenBalance, t.tokenMetadata?.decimals ?? 18) * Number(p.value);
      }
      pageKey = j.data.pageKey;
    } while (pageKey && ++pages < 5);
    return usd;
  }
  async function alchemyEdge(network, address, toBlock, order) {
    const r = await rpc(network, 'alchemy_getAssetTransfers', [{
      fromBlock: '0x0', toBlock, fromAddress: address, category: ['external'],
      excludeZeroValue: false, withMetadata: true, maxCount: '0x1', order,
    }]);
    const t = r.transfers?.[0];
    return t ? { tx: t.hash, at: t.metadata?.blockTimestamp ?? null } : null;
  }

  // ---- Keyless backend (Blockscout)
  function nativePrice(network) {
    const pair = network === 'polygon-mainnet' ? 'POL-USD' : 'ETH-USD';
    if (!prices.has(network)) prices.set(network, getJson(fetch, `${EVM_NETWORKS[network].scout}/api/v2/stats`).then((s) => Number(s.coin_price))
      .catch(() => getJson(fetch, `https://api.coinbase.com/v2/prices/${pair}/spot`).then((p) => Number(p.data.amount))));
    return prices.get(network);
  }
  async function scoutTokens(network, address) {
    const list = await getJson(fetch, `${EVM_NETWORKS[network].scout}/api/v2/addresses/${address}/token-balances`, {}, { timeoutMs: 4000 }).catch(() => null);
    if (!Array.isArray(list)) return null; // lookup failed
    let usd = 0;
    for (const b of list) {
      const t = b.token || {};
      if (t.type !== 'ERC-20' || !t.exchange_rate || !b.value) continue;
      usd += units(b.value, t.decimals) * Number(t.exchange_rate);
    }
    return usd;
  }
  async function scoutEdge(network, address, sort) {
    const j = await getJson(fetch, `${EVM_NETWORKS[network].scout}/api?module=account&action=txlist&address=${address}&sort=${sort}&page=1&offset=100`, {}, { timeoutMs: 5000 });
    const t = (Array.isArray(j.result) ? j.result : []).find((x) => String(x.from).toLowerCase() === address);
    return t ? { tx: t.hash, at: iso(t.timeStamp) } : null;
  }

  async function facts(network, input) {
    const address = String(input).trim().toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(address)) throw new Error('unrecognized EVM address');
    const h = await head(network);
    const [nonceHex, code, balHex] = await Promise.all([
      rpc(network, 'eth_getTransactionCount', [address, h.tag]),
      rpc(network, 'eth_getCode', [address, h.tag]),
      rpc(network, 'eth_getBalance', [address, h.tag]),
    ]);
    const nonce = Number(nonceHex);
    // EIP-7702: an EOA with a delegation designator (0xef0100 + 20 bytes) is still key-controlled.
    const delegated = /^0xef0100[0-9a-f]{40}$/i.test(code);
    const accountType = code && code !== '0x' && !delegated ? 'contract' : 'eoa';
    const warnings = [];
    if (delegated) warnings.push('EIP-7702 delegated EOA: treated as EOA (the key still controls the account)');

    // One key, every EVM chain: a wallet that never sent here is still exposed if it sent anywhere else.
    let signedElsewhere = [];
    if (accountType === 'eoa' && nonce === 0) {
      const others = Object.keys(EVM_NETWORKS).filter((n) => n !== network);
      const flags = await Promise.all(others.map((n) => hasSigned(n, address)));
      signedElsewhere = others.filter((_, i) => flags[i] === true);
      if (flags.some((x) => x === null)) warnings.push('Cross-chain check incomplete: one or more chains did not answer');
    }

    let balanceUsd, first = null, last = null;
    const wantEdges = accountType === 'eoa' && nonce > 0;
    if (alchemyKey) {
      [balanceUsd, first, last] = await Promise.all([
        alchemyValue(network, address),
        wantEdges ? alchemyEdge(network, address, h.tag, 'asc') : null,
        wantEdges ? alchemyEdge(network, address, h.tag, 'desc') : null,
      ]);
    } else {
      const [px, tok, a, d] = await Promise.all([
        nativePrice(network), scoutTokens(network, address),
        wantEdges ? scoutEdge(network, address, 'asc').catch(() => null) : null,
        wantEdges ? scoutEdge(network, address, 'desc').catch(() => null) : null,
      ]);
      balanceUsd = units(balHex, 18) * px + (tok ?? 0); first = a; last = d;
      if (tok === null) warnings.push('ERC-20 balances unavailable from public source: balanceUsd is native balance only');
      if (wantEdges && !first) warnings.push('firstExposedTx unavailable: first outgoing tx not within first 100 txs (needs tx index)');
    }
    return {
      accountType, address, nonce, balanceUsd, signedElsewhere,
      firstOutTx: first?.tx ?? null, firstOutAt: first?.at ?? null, lastOutAt: last?.at ?? null,
      asOf: h.asOf, warnings,
    };
  }

  return { facts, head, backend: alchemyKey ? 'alchemy' : 'publicnode+blockscout' };
}
