import { evaluateBitcoin, evaluateEvm, summarize } from './engine.js';
import { createBtcProvider } from './btc-provider.js';
import { createEvmProvider, EVM_NETWORKS } from './evm-provider.js';
import { pool } from './http.js';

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

export async function scan(body, { fetch = globalThis.fetch, alchemyKey, limit = 25, concurrency = 4 } = {}) {
  const list = validate(body, limit);
  const btc = createBtcProvider({ fetch });
  const evm = createEvmProvider({ fetch, alchemyKey });

  const results = await pool(list, concurrency, async ({ network, address }) => {
    try {
      let r, warnings;
      if (network === 'btc-mainnet') {
        const f = await btc.facts(address); warnings = f.warnings;
        r = evaluateBitcoin({ ...f, network });
        if (f.keyReuse && r.reason === 'KEY_REUSE') r.keyReuseVia = f.keyReuse.via;
      } else {
        const f = await evm.facts(network, address); warnings = f.warnings;
        r = evaluateEvm({ ...f, network });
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
