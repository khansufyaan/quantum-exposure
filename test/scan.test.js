// End-to-end through scan() with a fake network: checks address parsing, provider
// wiring, KEY_REUSE sibling lookup, EIP-7702 handling, validation and wording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scan, RequestError } from '../lib/scan.js';
import { parseBitcoin, siblingAddresses, segwitEncode } from '../lib/btc-address.js';

const st = (funded, spent, sum = 5e7, txs = funded + spent) => ({ chain_stats: { funded_txo_count: funded, funded_txo_sum: sum * funded, spent_txo_count: spent, spent_txo_sum: sum * spent, tx_count: txs }, mempool_stats: {} });
const tx = (txid, time, inScripts, outScripts) => ({ txid, status: { block_time: time }, vin: inScripts.map((s) => ({ prevout: { scriptpubkey: s } })), vout: outScripts.map((s) => ({ scriptpubkey: s })) });
const res = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => String(body) });

function fakeFetch(routes) {
  const calls = [];
  const f = async (url, init) => {
    calls.push(url);
    if (init?.body && url.includes('rpc')) {
      const { method, params } = JSON.parse(init.body);
      const r = routes.rpc?.[method];
      return res({ result: typeof r === 'function' ? r(params, url) : r });
    }
    for (const [k, v] of Object.entries(routes)) if (k !== 'rpc' && url.endsWith(k)) return res(v);
    return { ok: false, status: 404, json: async () => ({}) };
  };
  f.calls = calls; return f;
}
const common = { '/api/blocks': [{ height: 900000, timestamp: 1796083200 }], '/api/v1/prices': { USD: 100000 } };
const run = (addresses, routes) => scan({ addresses }, { fetch: fakeFetch({ ...common, ...routes }) });

const P2PKH = '1FeexV6bAHb8ybZjqQMjJrcCrHGW9sb6uF';
const pk = parseBitcoin(P2PKH);
const [sibWpkh] = siblingAddresses(pk);

test('P2PKH never spent, sibling P2WPKH spent => KEY_REUSE', async () => {
  const sibScript = parseBitcoin(sibWpkh.address).script;
  const out = await run([{ network: 'btc-mainnet', address: P2PKH }], {
    [`/address/${P2PKH}`]: st(2, 0),
    [`/address/${sibWpkh.address}`]: st(1, 1),
    [`/address/${sibWpkh.address}/txs/chain`]: [tx('spendtx', 1700000000, [sibScript], []), tx('fundtx', 1600000000, [], [sibScript])],
  });
  const r = out.results[0];
  assert.equal(r.addressType, 'p2pkh'); assert.equal(r.exposed, true); assert.equal(r.reason, 'KEY_REUSE');
  assert.equal(r.firstExposedTx, 'spendtx'); assert.equal(r.keyReuseVia, sibWpkh.address);
  assert.equal(out.metadata.blockHeights['btc-mainnet'], 900000);
});
test('P2PKH never spent, no sibling activity => NEVER_SPENT / MONITOR', async () => {
  const out = await run([{ network: 'btc-mainnet', address: P2PKH }], { [`/address/${P2PKH}`]: st(2, 0) });
  assert.equal(out.results[0].reason, 'NEVER_SPENT'); assert.equal(out.results[0].recommendation, 'MONITOR');
  assert.equal(out.summary.exposedPct, 0);
});
test('P2WPKH reused => ADDRESS_REUSE with first spend tx and exposedUtxos', async () => {
  const a = sibWpkh.address, s = parseBitcoin(a).script;
  const out = await run([{ network: 'btc-mainnet', address: a }], {
    [`/address/${a}`]: st(3, 1),
    [`/address/${a}/txs/chain`]: [tx('t4', 1790000000, [], [s]), tx('t3', 1750000000, [s], []), tx('t2', 1700000000, [], [s]), tx('t1', 1600000000, [], [s])],
  });
  const r = out.results[0];
  assert.equal(r.reason, 'ADDRESS_REUSE'); assert.equal(r.firstExposedTx, 't3'); assert.equal(r.exposedUtxos, 2);
  assert.equal(r.balanceUsd, 100000);
});
test('P2TR funded => TAPROOT_OUTPUT_KEY, firstExposed = first funding', async () => {
  const a = segwitEncode('bc', 1, Buffer.alloc(32, 9)), s = parseBitcoin(a).script;
  const out = await run([{ network: 'btc-mainnet', address: a }], { [`/address/${a}`]: st(1, 0), [`/address/${a}/txs/chain`]: [tx('f1', 1650000000, [], [s])] });
  assert.equal(out.results[0].reason, 'TAPROOT_OUTPUT_KEY'); assert.equal(out.results[0].firstExposedTx, 'f1');
});
test('P2PK raw pubkey => PUBKEY_IN_OUTPUT via scripthash lookup', async () => {
  const pub = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
  const p = parseBitcoin(pub);
  const out = await run([{ network: 'btc-mainnet', address: pub }], { [`/scripthash/${p.lookup.id}`]: st(1, 0), [`/scripthash/${p.lookup.id}/txs/chain`]: [tx('cb', 1231006505, [], [p.script])] });
  assert.equal(out.results[0].addressType, 'p2pk'); assert.equal(out.results[0].reason, 'PUBKEY_IN_OUTPUT');
});
test('Bare multisig script => p2ms, PUBKEY_IN_OUTPUT', async () => {
  const k = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
  const script = `5121${k}21${k}52ae`; const p = parseBitcoin(script);
  assert.equal(p.addressType, 'p2ms');
  const out = await run([{ network: 'btc-mainnet', address: script }], { [`/scripthash/${p.lookup.id}`]: st(1, 0), [`/scripthash/${p.lookup.id}/txs/chain`]: [tx('m1', 1400000000, [], [script])] });
  assert.equal(out.results[0].reason, 'PUBKEY_IN_OUTPUT');
});
test('P2MR bc1z recognized and handled gracefully', async () => {
  const a = segwitEncode('bc', 2, Buffer.alloc(32, 7));
  assert.ok(a.startsWith('bc1z'));
  const empty = await run([{ network: 'btc-mainnet', address: a }], { [`/address/${a}`]: st(0, 0) });
  assert.equal(empty.results[0].addressType, 'p2mr'); assert.equal(empty.results[0].reason, 'NO_FUNDS');
  const funded = await run([{ network: 'btc-mainnet', address: a }], { [`/address/${a}`]: st(1, 0) });
  assert.equal(funded.results[0].exposed, false); assert.equal(funded.results[0].reason, 'NOT_EXPOSED_AT_REST');
});
test('address parsing: all formats + bad checksum rejected', () => {
  assert.equal(parseBitcoin('34xp4vRoCGJym3xR7yCVPFHoCNxv4Twseo').addressType, 'p2sh');
  assert.equal(parseBitcoin('bc1qgdjqv0av3q56jvd82tkdjpy7gdp9ut8tlqmgrpmv24sq90ecnvqqjwvw97').addressType, 'p2wsh');
  assert.equal(parseBitcoin('bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr').addressType, 'p2tr');
  assert.throws(() => parseBitcoin('1FeexV6bAHb8ybZjqQMjJrcCrHGW9sb6uG'));
  assert.throws(() => parseBitcoin('bc1qm34lsc65zpw79lxes69zkqmk6ee3ewf0j77s3x'));
});

// ---------- EVM through scan
const EOA = '0xd8da6bf26964af9d7eed9e03e53415d37aa96045';
const evmRoutes = (o) => ({
  rpc: { eth_getBlockByNumber: { number: '0x1500000', timestamp: '0x6b0f1a00' }, eth_getTransactionCount: '0x0', eth_getCode: '0x', eth_getBalance: '0xde0b6b3a7640000', ...o.rpc },
  '/api/v2/stats': { coin_price: '2000' },
  [`/addresses/${EOA}/token-balances`]: o.tokens ?? [],
  ...(o.extra || {}),
});
test('EVM EOA with outgoing tx => HAS_SIGNED_TX; value = native + ERC-20', async () => {
  const out = await run([{ network: 'eth-mainnet', address: EOA.toUpperCase().replace('0X', '0x') }], evmRoutes({
    rpc: { eth_getTransactionCount: '0x5' },
    tokens: [{ value: '1500000000', token: { type: 'ERC-20', decimals: '6', exchange_rate: '1.0' } }, { value: '1', token: { type: 'ERC-721', exchange_rate: '9' } }, { value: '5', token: { type: 'ERC-20', decimals: '0', exchange_rate: null } }],
    extra: {
      'sort=asc&page=1&offset=100': { result: [{ from: '0xother', hash: '0xin', timeStamp: '1443428683' }, { from: EOA, hash: '0xfirst', timeStamp: '1443722885' }] },
      'sort=desc&page=1&offset=100': { result: [{ from: EOA, hash: '0xlast', timeStamp: '1790000000' }] },
    },
  }));
  const r = out.results[0];
  assert.equal(r.reason, 'HAS_SIGNED_TX'); assert.equal(r.firstExposedTx, '0xfirst');
  assert.equal(r.firstExposedAt, '2015-10-01T18:08:05.000Z'); assert.equal(r.balanceUsd, 3500);
  assert.equal(r.recommendation, 'MIGRATE_TO_SMART_ACCOUNT'); assert.equal(out.metadata.blockHeights['eth-mainnet'], 0x1500000);
});
test('EVM EOA nonce 0 => NEVER_SIGNED', async () => {
  const out = await run([{ network: 'eth-mainnet', address: EOA }], evmRoutes({}));
  assert.equal(out.results[0].exposed, false); assert.equal(out.results[0].reason, 'NEVER_SIGNED'); assert.equal(out.results[0].recommendation, 'MONITOR');
});
test('EVM contract => exposed null, OWNER_ANALYSIS_NOT_SUPPORTED', async () => {
  const out = await run([{ network: 'eth-mainnet', address: EOA }], evmRoutes({ rpc: { eth_getCode: '0x6080604052', eth_getTransactionCount: '0x1' } }));
  assert.equal(out.results[0].exposed, null); assert.equal(out.results[0].accountType, 'contract'); assert.equal(out.results[0].reason, 'OWNER_ANALYSIS_NOT_SUPPORTED');
});
test('EVM EIP-7702 delegated EOA is still treated as an EOA', async () => {
  const out = await run([{ network: 'eth-mainnet', address: EOA }], evmRoutes({ rpc: { eth_getCode: '0xef0100' + 'ab'.repeat(20), eth_getTransactionCount: '0x2' } }));
  assert.equal(out.results[0].addressType, 'eoa'); assert.equal(out.results[0].reason, 'HAS_SIGNED_TX');
});

test('EVM EOA never sent here but sent on another chain => SIGNED_ON_OTHER_CHAIN', async () => {
  const out = await run([{ network: 'eth-mainnet', address: EOA }], evmRoutes({
    rpc: { eth_getTransactionCount: (params, url) => (url.includes('base') ? '0x3' : '0x0') },
  }));
  const r = out.results[0];
  assert.equal(r.exposed, true); assert.equal(r.reason, 'SIGNED_ON_OTHER_CHAIN');
  assert.deepEqual(r.exposedVia, ['base-mainnet']); assert.equal(r.recommendation, 'MIGRATE_TO_SMART_ACCOUNT');
});
test('Genesis address: never spent, key revealed in the genesis P2PK output => KEY_REUSE', async () => {
  const a = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';
  const out = await run([{ network: 'btc-mainnet', address: a }], { [`/address/${a}`]: st(3, 0) });
  const r = out.results[0];
  assert.equal(r.exposed, true); assert.equal(r.reason, 'KEY_REUSE');
  assert.equal(r.firstExposedAt, '2009-01-03T18:15:05.000Z'); assert.match(r.keyReuseVia, /genesis/);
});

// ---------- Request handling + constraints
test('validation: empty, unknown network, over limit', async () => {
  await assert.rejects(scan({ addresses: [] }), RequestError);
  await assert.rejects(scan({ addresses: [{ network: 'sol-mainnet', address: 'x' }] }), RequestError);
  await assert.rejects(scan({ addresses: Array(1001).fill({ network: 'btc-mainnet', address: P2PKH }) }), (e) => e.code === 'TOO_MANY_ADDRESSES');
});
test('invalid address => per-address error, rest of batch still returned', async () => {
  const out = await run([{ network: 'btc-mainnet', address: 'nope' }, { network: 'btc-mainnet', address: P2PKH }], { [`/address/${P2PKH}`]: st(1, 0) });
  assert.equal(out.results[0].error.code, 'INVALID_ADDRESS'); assert.equal(out.results[1].reason, 'NEVER_SPENT');
});
test('constraint: banned safety wording never appears in output', async () => {
  const out = await run([{ network: 'btc-mainnet', address: P2PKH }], { [`/address/${P2PKH}`]: st(1, 0) });
  assert.doesNotMatch(JSON.stringify(out), /quantum[- ]?(proof|safe)/i);
});
