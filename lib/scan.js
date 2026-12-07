import { evaluateBitcoin, evaluateEvm, summarize } from './engine.js';
import { createBtcProvider } from './btc-provider.js';
import { createEvmProvider, EVM_NETWORKS } from './evm-provider.js';
import { pool } from './http.js';
import { parseBitcoin } from './btc-address.js';

// Stand-in for the revealed-hash160 index: public keys known to be revealed in P2PK outputs,
// keyed by hash160(pubkey). ONE entry today (the genesis block key), so the best-known address
// in Bitcoin is answered correctly. The real fix is an index of every revealed key.
const REVEALED_IN_P2PK = {
  '62e907b15cbf27d5425399ebf6f0fb50ebb88f18': {
    tx: '4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b', at: '2009-01-03T18:15:05.000Z',
    via: 'P2PK output in the genesis block',
  },
};

export const SPEC_LIMIT = 1000;
export const NETWORKS = ['btc-mainnet', ...Object.keys(EVM_NETWORKS)];

export class RequestError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

export function validate(body, limit) {
  const list = body?.addresses;
  if (!Array.isArray(list) || list.length === 0) throw new RequestError(400, 'INVALID_REQUEST', '"addresses" must be a non-empty array of { network, address }');
  if (list.length > SPEC_LIMIT) throw new RequestError(413, 'TOO_MANY_ADDRESSES', `Limit is ${SPEC_LIMIT} addresses per request. Use POST /v1/quantum/exposure/jobs for larger sets.`);
  if (list.length > limit) throw new RequestError(413, 'PROTOTYPE_LIMIT', `This prototype runs on public data sources and accepts ${limit} addresses per request (spec limit: ${SPEC_LIMIT}).`);
  for (const a of list) {
    if (!a || typeof a.address !== 'string' || !NETWORKS.includes(a.network)) throw new RequestError(400, 'INVALID_REQUEST', `Each entry needs a supported "network" (${NETWORKS.join(', ')}) and an "address"`);
  }
  return list;
}

export async function scan(body, { fetch = globalThis.fetch, alchemyKey, limit = 25, concurrency = 6 } = {}) {
  const list = validate(body, limit);
  const btc = createBtcProvider({ fetch });
  const evm = createEvmProvider({ fetch, alchemyKey });

  const results = await pool(list, concurrency, async ({ network, address }) => {
    try {
      let r, warnings;
      if (network === 'btc-mainnet') {
        const f = await btc.facts(address); warnings = f.warnings;
        if (!f.hasSpent && !f.keyReuse && f.balanceSats > 0 && ['p2pkh', 'p2wpkh'].includes(f.addressType)) {
          const seed = REVEALED_IN_P2PK[parseBitcoin(address).hash160];
          if (seed) { f.keyReuse = seed; warnings = warnings.filter((w) => !w.startsWith('KEY_REUSE checked')); }
        }
        r = evaluateBitcoin({ ...f, network });
        if (f.keyReuse && r.reason === 'KEY_REUSE') r.keyReuseVia = f.keyReuse.via;
      } else {
        const f = await evm.facts(network, address); warnings = f.warnings;
        r = evaluateEvm({ ...f, network });
        if (r.reason === 'SIGNED_ON_OTHER_CHAIN') r.exposedVia = f.signedElsewhere;
      }
      if (warnings?.length) r.warnings = warnings;
      return r;
    } catch (e) {
      return { network, address, error: { code: /unrecognized|bad |unsupported|mixed|wrong|not a mainnet/i.test(e.message) ? 'INVALID_ADDRESS' : 'UPSTREAM_ERROR', message: e.message } };
    }
  });

  const blockHeights = {};
  for (const n of new Set(list.map((a) => a.network))) {
    try { blockHeights[n] = (n === 'btc-mainnet' ? await btc.head() : await evm.head(n)).height; } catch { blockHeights[n] = null; }
  }
  return {
    summary: summarize(results),
    results,
    metadata: {
      blockHeights,
      generatedAt: new Date().toISOString(),
      apiVersion: 'v1-prototype',
      dataSources: { bitcoin: 'esplora (mempool.space / blockstream.info)', evm: evm.backend },
      terminology: 'Results use "exposed" and "not exposed at rest". Nothing here is a guarantee against future attacks.',
    },
  };
}
