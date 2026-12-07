// Bitcoin facts from a public Esplora-compatible API (mempool.space, blockstream.info).
// PROTOTYPE ONLY: production reads the internal UTXO + spent-output index instead.
import { parseBitcoin, siblingAddresses } from './btc-address.js';
import { firstOk, getJson } from './http.js';

const BASES = ['https://mempool.space/api', 'https://blockstream.info/api'];
const PAGE = 25;
const iso = (s) => (s ? new Date(s * 1000).toISOString() : null);

export function createBtcProvider({ fetch, maxPages = 6 }) {
  let headP, priceP;
  const head = () => (headP ??= firstOk(fetch, BASES, '/blocks').then((b) => ({ height: b[0].height, asOf: iso(b[0].timestamp) })));
  const price = () => (priceP ??= getJson(fetch, 'https://mempool.space/api/v1/prices').then((p) => p.USD)
    .catch(() => getJson(fetch, 'https://api.coinbase.com/v2/prices/BTC-USD/spot').then((p) => Number(p.data.amount))));

  const path = (lookup) => `/${lookup.kind}/${lookup.id}`;

  async function stats(lookup) {
    let s = await firstOk(fetch, BASES, path(lookup));
    if (lookup.kind === 'scripthash' && s.chain_stats.funded_txo_count === 0) {
      // Some Esplora deployments key by byte-reversed sha256(script).
      const rev = { kind: 'scripthash', id: Buffer.from(lookup.id, 'hex').reverse().toString('hex') };
      const s2 = await firstOk(fetch, BASES, path(rev)).catch(() => null);
      if (s2 && s2.chain_stats.funded_txo_count > 0) { s = s2; lookup.id = rev.id; }
    }
    const c = s.chain_stats; // confirmed only: mempool is out of scope for v1
    return { balanceSats: c.funded_txo_sum - c.spent_txo_sum, utxoCount: c.funded_txo_count - c.spent_txo_count, spentCount: c.spent_txo_count, txCount: c.tx_count };
  }

  // Newest-first confirmed history, up to `pages` pages. complete=true if we reached the oldest tx.
  async function history(lookup, txCount, pages) {
    const txs = []; let last = '';
    for (let p = 0; p < pages && txs.length < txCount; p++) {
      const page = await firstOk(fetch, BASES, `${path(lookup)}/txs/chain${last ? '/' + last : ''}`);
      if (!page.length) break;
      txs.push(...page); last = page[page.length - 1].txid;
      if (page.length < PAGE) break;
    }
    return { txs, complete: txs.length >= txCount };
  }

  const spends = (tx, script) => tx.vin.some((v) => v.prevout && v.prevout.scriptpubkey === script);

  async function facts(input) {
    const parsed = parseBitcoin(input);
    const [h, btcUsd, st] = await Promise.all([head(), price(), stats(parsed.lookup)]);
    const f = {
      addressType: parsed.addressType, address: parsed.address,
      balanceSats: st.balanceSats, utxoCount: st.utxoCount, hasSpent: st.spentCount > 0,
      keyReuse: null, firstFundedTx: null, firstFundedAt: null, firstSpendTx: null, firstSpendAt: null,
      lastSpendAt: null, btcUsd, asOf: h.asOf, warnings: [],
    };
    if (!(st.balanceSats > 0)) return f;

    const alwaysExposed = ['p2pk', 'p2ms', 'p2tr'].includes(parsed.addressType);
    if (alwaysExposed || f.hasSpent) {
      // If the full history cannot fit in the paging budget, read only the newest page (for last spend).
      const { txs, complete } = await history(parsed.lookup, st.txCount, st.txCount > maxPages * PAGE ? 1 : maxPages);
      const spendTxs = txs.filter((t) => spends(t, parsed.script));
      if (spendTxs.length) f.lastSpendAt = iso(spendTxs[0].status.block_time);
      else if (f.hasSpent && txs.length) {
        // last spend is older than everything we paged: use the oldest seen tx as a lower bound
        f.lastSpendAt = iso(txs[txs.length - 1].status.block_time);
        f.warnings.push('lastSpend is a lower bound (history deeper than prototype paging limit)');
      }
      if (complete) {
        const oldest = txs[txs.length - 1];
        if (oldest) { f.firstFundedTx = oldest.txid; f.firstFundedAt = iso(oldest.status.block_time); }
        const firstSpend = spendTxs[spendTxs.length - 1];
        if (firstSpend) { f.firstSpendTx = firstSpend.txid; f.firstSpendAt = iso(firstSpend.status.block_time); }
      } else {
        f.warnings.push(`firstExposedTx unavailable: ${st.txCount} txs exceeds prototype paging limit (needs spent-output index)`);
      }
    } else {
      // Cross-format key reuse: same hash160(pubkey) spent under another script form.
      for (const sib of siblingAddresses(parsed)) {
        const lookup = { kind: 'address', id: sib.address };
        const ss = await stats(lookup).catch(() => null);
        if (!ss || ss.spentCount === 0) continue;
        f.keyReuse = { tx: null, at: null, via: sib.address, viaType: sib.addressType };
        const script = parseBitcoin(sib.address).script;
        const { txs, complete } = await history(lookup, ss.txCount, Math.min(4, maxPages));
        const sp = txs.filter((t) => spends(t, script));
        if (complete && sp.length) { const t = sp[sp.length - 1]; f.keyReuse.tx = t.txid; f.keyReuse.at = iso(t.status.block_time); }
        if (sp.length) f.lastSpendAt = iso(sp[0].status.block_time);
        break;
      }
      if (parsed.addressType === 'p2sh') f.warnings.push('KEY_REUSE not checked for P2SH (needs revealed-hash160 index)');
      else if (!f.keyReuse && parsed.hash160) f.warnings.push('KEY_REUSE checked against sibling P2PKH/P2WPKH/P2SH-P2WPKH only; keys revealed in P2PK outputs or scripts need the revealed-hash160 index');
    }
    return f;
  }

  return { facts, head };
}
