// Pure rule engine. No I/O. Given facts about an address at a block height,
// returns the exposure result. Deterministic for identical facts.

export const REASONS = {
  PUBKEY_IN_OUTPUT: 'PUBKEY_IN_OUTPUT',
  TAPROOT_OUTPUT_KEY: 'TAPROOT_OUTPUT_KEY',
  ADDRESS_REUSE: 'ADDRESS_REUSE',
  KEY_REUSE: 'KEY_REUSE',
  NO_FUNDS: 'NO_FUNDS',
  NEVER_SPENT: 'NEVER_SPENT',                 // BTC hash-type address, funded, never spent (not in spec; added)
  NOT_EXPOSED_AT_REST: 'NOT_EXPOSED_AT_REST', // P2MR / BIP-360 (not in spec; added)
  HAS_SIGNED_TX: 'HAS_SIGNED_TX',
  SIGNED_ON_OTHER_CHAIN: 'SIGNED_ON_OTHER_CHAIN', // EOA never sent here but has on another EVM chain: same key (not in spec; added)
  NEVER_SIGNED: 'NEVER_SIGNED',
  OWNER_ANALYSIS_NOT_SUPPORTED: 'OWNER_ANALYSIS_NOT_SUPPORTED',
};

export const REC = {
  NONE: 'NONE',
  SWEEP: 'SWEEP_TO_FRESH_ADDRESS',
  MIGRATE: 'MIGRATE_TO_SMART_ACCOUNT',
  MONITOR: 'MONITOR',
};

const DAY_MS = 86_400_000;
const round2 = (n) => Math.round(n * 100) / 100;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

// value: 0-30, log scale. $1k -> 0, $100M+ -> 30.
export function valueComponent(usd) {
  if (!(usd > 1000)) return 0;
  return clamp(((Math.log10(usd) - 3) / 5) * 30, 0, 30);
}

// dormancy: 0-20, linear. 0 days -> 0, 730+ days -> 20.
export function dormancyComponent(days) {
  if (!(days > 0)) return 0;
  return clamp((days / 730) * 20, 0, 20);
}

export function riskScore({ exposed, balanceUsd, dormancyDays }) {
  if (exposed !== true) return 0;
  return Math.round(50 + valueComponent(balanceUsd) + dormancyComponent(dormancyDays));
}

function daysBetween(fromIso, asOfIso) {
  if (!fromIso || !asOfIso) return 0;
  return Math.max(0, (Date.parse(asOfIso) - Date.parse(fromIso)) / DAY_MS);
}

/**
 * Bitcoin. facts:
 *  addressType: p2pk|p2ms|p2tr|p2pkh|p2wpkh|p2sh|p2wsh|p2mr
 *  balanceSats, utxoCount, hasSpent (bool)
 *  keyReuse: null | { tx, at }   -- hash160 matches a pubkey revealed elsewhere on-chain
 *  firstFundedTx/At, firstSpendTx/At, lastSpendAt, btcUsd, asOf (ISO time of the block used)
 */
export function evaluateBitcoin(f) {
  const balanceUsd = round2((f.balanceSats / 1e8) * f.btcUsd);
  const base = {
    network: f.network, address: f.address, addressType: f.addressType,
    exposed: false, reason: REASONS.NO_FUNDS,
    firstExposedTx: null, firstExposedAt: null,
    balanceUsd, exposedUtxos: 0, riskScore: 0, recommendation: REC.NONE,
  };
  if (!(f.balanceSats > 0)) return base;

  let exposed = false, reason, tx = null, at = null;
  switch (f.addressType) {
    case 'p2pk':
    case 'p2ms':
      exposed = true; reason = REASONS.PUBKEY_IN_OUTPUT; tx = f.firstFundedTx; at = f.firstFundedAt; break;
    case 'p2tr':
      exposed = true; reason = REASONS.TAPROOT_OUTPUT_KEY; tx = f.firstFundedTx; at = f.firstFundedAt; break;
    case 'p2pkh':
    case 'p2wpkh':
    case 'p2sh':
    case 'p2wsh':
      if (f.hasSpent) { exposed = true; reason = REASONS.ADDRESS_REUSE; tx = f.firstSpendTx; at = f.firstSpendAt; }
      else if (f.keyReuse) { exposed = true; reason = REASONS.KEY_REUSE; tx = f.keyReuse.tx ?? null; at = f.keyReuse.at ?? null; }
      else reason = REASONS.NEVER_SPENT;
      break;
    case 'p2mr':
      reason = REASONS.NOT_EXPOSED_AT_REST; break;
    default:
      throw new Error(`Unsupported Bitcoin address type: ${f.addressType}`);
  }

  if (!exposed) return { ...base, reason, recommendation: REC.MONITOR };

  // Dormancy = days since last outgoing tx. If the address never spent (P2TR, P2PK,
  // KEY_REUSE), fall back to days since first exposure.
  const dormancyDays = daysBetween(f.lastSpendAt ?? at, f.asOf);
  return {
    ...base, exposed: true, reason,
    firstExposedTx: tx ?? null, firstExposedAt: at ?? null,
    exposedUtxos: f.utxoCount,
    riskScore: riskScore({ exposed: true, balanceUsd, dormancyDays }),
    recommendation: REC.SWEEP,
  };
}

/**
 * EVM. facts: accountType 'eoa'|'contract', nonce, balanceUsd,
 *  firstOutTx/At, lastOutAt, asOf, signedElsewhere (other EVM networks where this key has sent)
 */
export function evaluateEvm(f) {
  const balanceUsd = round2(f.balanceUsd);
  const base = {
    network: f.network, address: f.address, addressType: f.accountType,
    exposed: false, reason: REASONS.NEVER_SIGNED,
    firstExposedTx: null, firstExposedAt: null,
    balanceUsd, exposedUtxos: null, riskScore: 0,
    recommendation: balanceUsd > 0 ? REC.MONITOR : REC.NONE,
  };
  if (f.accountType === 'contract') {
    return { ...base, accountType: 'contract', exposed: null, reason: REASONS.OWNER_ANALYSIS_NOT_SUPPORTED };
  }
  if (!(f.nonce > 0)) {
    // One key controls the account on every EVM chain. Sent anywhere means exposed everywhere.
    if (f.signedElsewhere && f.signedElsewhere.length) {
      return {
        ...base, exposed: true, reason: REASONS.SIGNED_ON_OTHER_CHAIN,
        riskScore: riskScore({ exposed: true, balanceUsd, dormancyDays: 0 }),
        recommendation: REC.MIGRATE,
      };
    }
    return base;
  }
  const dormancyDays = daysBetween(f.lastOutAt ?? f.firstOutAt, f.asOf);
  return {
    ...base, exposed: true, reason: REASONS.HAS_SIGNED_TX,
    firstExposedTx: f.firstOutTx ?? null, firstExposedAt: f.firstOutAt ?? null,
    riskScore: riskScore({ exposed: true, balanceUsd, dormancyDays }),
    recommendation: REC.MIGRATE,
  };
}

export function summarize(results) {
  const ok = results.filter((r) => !r.error);
  const total = ok.reduce((s, r) => s + r.balanceUsd, 0);
  const exposedValue = ok.filter((r) => r.exposed === true).reduce((s, r) => s + r.balanceUsd, 0);
  const weighted = ok.reduce((s, r) => s + r.riskScore * r.balanceUsd, 0);
  return {
    totalValueUsd: round2(total),
    exposedValueUsd: round2(exposedValue),
    exposedPct: total > 0 ? round2((exposedValue / total) * 100) : 0,
    riskScore: total > 0 ? Math.round(weighted / total) : 0,
  };
}
