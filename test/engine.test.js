import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateBitcoin, evaluateEvm, summarize, riskScore, valueComponent, dormancyComponent } from '../lib/engine.js';

const ASOF = '2026-12-01T00:00:00.000Z';
const btc = (o) => evaluateBitcoin({
  network: 'btc-mainnet', address: 'x', balanceSats: 1e8, utxoCount: 3, hasSpent: false, keyReuse: null,
  firstFundedTx: 'fund', firstFundedAt: '2020-01-01T00:00:00.000Z', firstSpendTx: null, firstSpendAt: null,
  lastSpendAt: null, btcUsd: 100000, asOf: ASOF, ...o,
});
const evm = (o) => evaluateEvm({ network: 'eth-mainnet', address: '0x', accountType: 'eoa', nonce: 0, balanceUsd: 5000, firstOutTx: null, firstOutAt: null, lastOutAt: null, asOf: ASOF, ...o });

// ---------- Bitcoin rules
test('P2PK: always exposed, PUBKEY_IN_OUTPUT', () => {
  const r = btc({ addressType: 'p2pk' });
  assert.equal(r.exposed, true); assert.equal(r.reason, 'PUBKEY_IN_OUTPUT');
  assert.equal(r.firstExposedTx, 'fund'); assert.equal(r.exposedUtxos, 3);
  assert.equal(r.recommendation, 'SWEEP_TO_FRESH_ADDRESS');
});
test('Bare multisig (P2MS): always exposed, PUBKEY_IN_OUTPUT', () => {
  const r = btc({ addressType: 'p2ms' });
  assert.equal(r.exposed, true); assert.equal(r.reason, 'PUBKEY_IN_OUTPUT');
});
test('P2TR: always exposed, TAPROOT_OUTPUT_KEY', () => {
  const r = btc({ addressType: 'p2tr' });
  assert.equal(r.exposed, true); assert.equal(r.reason, 'TAPROOT_OUTPUT_KEY'); assert.equal(r.recommendation, 'SWEEP_TO_FRESH_ADDRESS');
});
for (const t of ['p2pkh', 'p2wpkh', 'p2sh', 'p2wsh']) {
  test(`${t}: spent + unspent outputs remain => ADDRESS_REUSE`, () => {
    const r = btc({ addressType: t, hasSpent: true, firstSpendTx: 'spend', firstSpendAt: '2021-01-01T00:00:00.000Z', lastSpendAt: '2025-12-01T00:00:00.000Z' });
    assert.equal(r.exposed, true); assert.equal(r.reason, 'ADDRESS_REUSE');
    assert.equal(r.firstExposedTx, 'spend'); assert.equal(r.firstExposedAt, '2021-01-01T00:00:00.000Z');
    assert.equal(r.recommendation, 'SWEEP_TO_FRESH_ADDRESS');
  });
  test(`${t}: never spent, funded => not exposed, MONITOR`, () => {
    const r = btc({ addressType: t });
    assert.equal(r.exposed, false); assert.equal(r.reason, 'NEVER_SPENT');
    assert.equal(r.riskScore, 0); assert.equal(r.exposedUtxos, 0); assert.equal(r.recommendation, 'MONITOR');
  });
  test(`${t}: spent but zero balance => NO_FUNDS`, () => {
    const r = btc({ addressType: t, hasSpent: true, balanceSats: 0, utxoCount: 0 });
    assert.equal(r.exposed, false); assert.equal(r.reason, 'NO_FUNDS'); assert.equal(r.recommendation, 'NONE');
  });
}
for (const t of ['p2pkh', 'p2wpkh']) {
  test(`${t}: never spent but hash160 revealed elsewhere => KEY_REUSE`, () => {
    const r = btc({ addressType: t, keyReuse: { tx: 'sib', at: '2022-06-01T00:00:00.000Z' } });
    assert.equal(r.exposed, true); assert.equal(r.reason, 'KEY_REUSE'); assert.equal(r.firstExposedTx, 'sib');
  });
}
test('ADDRESS_REUSE takes precedence over KEY_REUSE', () => {
  assert.equal(btc({ addressType: 'p2pkh', hasSpent: true, keyReuse: { tx: 's' } }).reason, 'ADDRESS_REUSE');
});
test('P2MR (bc1z, BIP-360): recognized, not exposed at rest', () => {
  const r = btc({ addressType: 'p2mr' });
  assert.equal(r.exposed, false); assert.equal(r.reason, 'NOT_EXPOSED_AT_REST'); assert.equal(r.recommendation, 'MONITOR');
  assert.equal(btc({ addressType: 'p2mr', balanceSats: 0 }).reason, 'NO_FUNDS');
});
test('Zero balance: exposed=false, NO_FUNDS, even for always-exposed types', () => {
  for (const t of ['p2pk', 'p2ms', 'p2tr']) {
    const r = btc({ addressType: t, balanceSats: 0, utxoCount: 0 });
    assert.equal(r.exposed, false); assert.equal(r.reason, 'NO_FUNDS'); assert.equal(r.recommendation, 'NONE'); assert.equal(r.riskScore, 0);
  }
});

// ---------- EVM rules
test('EOA nonce > 0: HAS_SIGNED_TX, firstExposedAt = first outgoing tx', () => {
  const r = evm({ nonce: 7, firstOutTx: '0xabc', firstOutAt: '2019-05-01T00:00:00.000Z', lastOutAt: '2026-11-01T00:00:00.000Z' });
  assert.equal(r.exposed, true); assert.equal(r.reason, 'HAS_SIGNED_TX'); assert.equal(r.addressType, 'eoa');
  assert.equal(r.firstExposedTx, '0xabc'); assert.equal(r.firstExposedAt, '2019-05-01T00:00:00.000Z');
  assert.equal(r.recommendation, 'MIGRATE_TO_SMART_ACCOUNT'); assert.equal(r.exposedUtxos, null);
});
test('EOA nonce 0 with funds: NEVER_SIGNED, MONITOR', () => {
  const r = evm({});
  assert.equal(r.exposed, false); assert.equal(r.reason, 'NEVER_SIGNED'); assert.equal(r.recommendation, 'MONITOR'); assert.equal(r.riskScore, 0);
});
test('EOA nonce 0 without funds: NEVER_SIGNED, NONE', () => {
  assert.equal(evm({ balanceUsd: 0 }).recommendation, 'NONE');
});
test('EOA nonce 0 here but signed on another EVM chain: SIGNED_ON_OTHER_CHAIN', () => {
  const r = evm({ signedElsewhere: ['base-mainnet'] });
  assert.equal(r.exposed, true); assert.equal(r.reason, 'SIGNED_ON_OTHER_CHAIN');
  assert.equal(r.recommendation, 'MIGRATE_TO_SMART_ACCOUNT'); assert.ok(r.riskScore >= 50);
  assert.equal(evm({ signedElsewhere: [] }).reason, 'NEVER_SIGNED');
});
test('Contract: exposed null, OWNER_ANALYSIS_NOT_SUPPORTED', () => {
  const r = evm({ accountType: 'contract', nonce: 1 });
  assert.equal(r.accountType, 'contract'); assert.equal(r.addressType, 'contract');
  assert.equal(r.exposed, null); assert.equal(r.reason, 'OWNER_ANALYSIS_NOT_SUPPORTED'); assert.equal(r.riskScore, 0);
});

// ---------- Risk score
test('risk: not exposed = 0, exposed base = 50', () => {
  assert.equal(riskScore({ exposed: false, balanceUsd: 1e9, dormancyDays: 9999 }), 0);
  assert.equal(riskScore({ exposed: true, balanceUsd: 500, dormancyDays: 0 }), 50);
});
test('risk: value component is log scale, $1k=0, $100M+=30', () => {
  assert.equal(valueComponent(1000), 0);
  assert.equal(valueComponent(100e6), 30);
  assert.equal(valueComponent(5e9), 30);
  assert.ok(Math.abs(valueComponent(1e6) - 18) < 1e-9); // 3 of 5 decades
});
test('risk: dormancy component is linear, 0d=0, 730d+=20', () => {
  assert.equal(dormancyComponent(0), 0); assert.equal(dormancyComponent(365), 10);
  assert.equal(dormancyComponent(730), 20); assert.equal(dormancyComponent(5000), 20);
});
test('risk: max is 100', () => assert.equal(riskScore({ exposed: true, balanceUsd: 1e12, dormancyDays: 1e5 }), 100));
test('risk: dormancy uses last outgoing tx; falls back to first exposure when never spent', () => {
  const recent = btc({ addressType: 'p2pkh', hasSpent: true, lastSpendAt: ASOF });           // $100k, 0 days
  assert.equal(recent.riskScore, 62);                                                           // 50 + 12 + 0
  const taproot = btc({ addressType: 'p2tr', firstFundedAt: '2020-01-01T00:00:00.000Z' });      // never spent, >730d
  assert.equal(taproot.riskScore, 82);                                                          // 50 + 12 + 20
});

// ---------- Summary
test('summary: totals, exposedPct, value-weighted score; contracts and errors handled', () => {
  const s = summarize([
    { exposed: true, balanceUsd: 300, riskScore: 80 },
    { exposed: false, balanceUsd: 600, riskScore: 0 },
    { exposed: null, balanceUsd: 100, riskScore: 0 },
    { error: { code: 'X' } },
  ]);
  assert.deepEqual(s, { totalValueUsd: 1000, exposedValueUsd: 300, exposedPct: 30, riskScore: 24 });
  assert.deepEqual(summarize([]), { totalValueUsd: 0, exposedValueUsd: 0, exposedPct: 0, riskScore: 0 });
});
test('determinism: same facts => identical output', () => {
  assert.deepEqual(btc({ addressType: 'p2tr' }), btc({ addressType: 'p2tr' }));
});
