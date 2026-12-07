# Quantum Exposure API — v1 design (prototype)

Live prototype: https://quantum-exposure-three.vercel.app
Endpoint: `POST /v1/quantum/exposure`

Wording rule used everywhere: results say **exposed** or **not exposed at rest**. Nothing is labeled as safe against future attacks.

## 1. What the prototype is, and is not

The rule engine (`lib/engine.js`) is the real thing: pure, deterministic, unit-tested per rule.
The data layer is a stand-in. I can't see the internal BTC index, EVM account index, Token API internals or Prices API internals, so the prototype reads public sources per request:

| Need | Prototype source | Production source (per spec) |
|---|---|---|
| BTC balance, UTXO count, spent count | Esplora API (mempool.space, blockstream.info fallback) | Internal UTXO set + spent-output history |
| BTC first/last spend | Paging address history, capped at 150 txs | Spent-output index |
| EVM nonce, code, native balance | Public RPC, or Alchemy RPC when `ALCHEMY_API_KEY` is set | Internal account index |
| EVM first/last outgoing tx | Blockscout txlist (first 100), or `alchemy_getAssetTransfers` with a key | Internal transaction index |
| ERC-20 balances + USD | Blockscout, or Alchemy Portfolio API with a key | Token API + Prices API |

This is per-request fan-out, which the spec says not to ship. It is here only so the endpoint and page work today. The Alchemy code path is written but has not run yet (no key was available in this session).

## 2. Data model

Request: `{ addresses: [{ network, address }] }`. Networks: `btc-mainnet`, `eth-mainnet`, `base-mainnet`, `arb-mainnet`, `opt-mainnet`, `polygon-mainnet`.
Bitcoin `address` also accepts a raw public key (P2PK) or a raw bare-multisig scriptPubKey in hex, since neither has an address form.

Result object: exactly the spec fields, plus optional `warnings[]`, `keyReuseVia` (the sibling address that revealed the key) and `error` (per-address failure; the rest of the batch still returns).
Response adds `metadata.blockHeights` (one height per network used), `generatedAt`, `dataSources`.

Engine input ("facts") per address:
- Bitcoin: `addressType, balanceSats, utxoCount, hasSpent, keyReuse{tx,at}, firstFundedTx/At, firstSpendTx/At, lastSpendAt, btcUsd, asOf`
- EVM: `accountType, nonce, balanceUsd, firstOutTx/At, lastOutAt, asOf`

## 3. Indexes: used, and needed

Open question for each: does it already exist? I have not assumed either way.

1. **`btc_script_state`** keyed by scripthash (covers addresses, P2PK and bare multisig uniformly):
   `script_type, balance_sats, utxo_count, spent_count, first_funded(txid,height,time), first_spend(txid,height,time), last_spend(height,time)`.
   Derivable from UTXO set + spent-output history. If only raw outputs exist, this aggregate is the smallest addition that makes the query O(1) per address.
2. **`btc_revealed_hash160`** — the set the spec asks for: `hash160(pubkey) -> first_reveal(txid,height,time)`.
   Fed by every pubkey seen in a scriptSig or witness, every P2PK output, every bare-multisig key.
   Also store `hash160(0x0014 || h160)` so P2SH-wrapped P2WPKH can be matched from the P2SH side.
   Rough size: on the order of 1B keys x ~60 bytes, so tens of GB. This is the only genuinely new index.
3. **`evm_account_activity`** keyed by (chain, address): `first_out(tx,block,time), last_out(block,time)`. Nonce and code come from state.
4. Token API and Prices API as they are, with a liquidity/spam filter (see gaps).

## 4. Query plan (production)

For a batch at pinned heights `H_btc`, `H_evm[chain]`:
1. Parse and classify every address locally (no I/O). Reject bad checksums.
2. Bitcoin: one batched multi-get on `btc_script_state`. For P2PKH/P2WPKH (and P2SH) with funds and no spend, one batched multi-get on `btc_revealed_hash160`.
3. EVM: one batched multi-get on account state + `evm_account_activity`; one batched Token API call per chain; prices from cache.
4. Run the engine per address, then summarize.

Determinism: every read must be "as of height H". That needs height-versioned rows or snapshot reads. Prices must be pinned too (price at block time, or a price snapshot id in metadata), otherwise `balanceUsd` and `riskScore` drift for the same height. The prototype pins EVM state reads to one block per request but does not pin BTC history, token balances or prices.

## 5. Expected latency, 1,000 addresses

Estimate, assuming batched point reads at single-digit ms and prices cached. Not measured.
- Bitcoin-only batch: 2 batched lookups, about 100-300 ms.
- EVM batch: token balances dominate. About 1-2 s p50, under 5 s p95.
- Mixed 1,000: about 1-2 s p50.

Prototype, measured: 14 mixed addresses in about 15 s (3-8 upstream calls per address, public rate limits). That is why the live endpoint caps a request at 25 addresses; the 1,000 limit and the async jobs endpoints are specified but the jobs endpoints return 501.

## 6. Cost per address

Estimates to set a starting price, to be replaced with measured numbers.

Built on the purpose-built indexes above:
| Address kind | Work | Suggested price |
|---|---|---|
| Bitcoin | 1-2 point reads | ~20 CU |
| EVM EOA | 2 point reads + token balances + price lookups | ~60 CU |
| EVM contract | 1 point read | ~20 CU |

If instead it were composed from today's public endpoints (what the prototype's Alchemy path does), an EOA costs roughly `eth_getTransactionCount + eth_getCode + eth_getBalance` (~20 CU each from memory) + two `alchemy_getAssetTransfers` (~120 CU each from memory) + one Portfolio tokens call. That is 300+ CU before token pricing, which is the argument for the small indexes. Please check these CU figures against the current rate card; I did not verify them.

## 7. Decisions I made that the spec left open (please confirm)

- **Reason for a funded, never-spent Bitcoin hash address.** Spec has none. Added `NEVER_SPENT`.
- **Reason for funded P2MR.** Added `NOT_EXPOSED_AT_REST`.
- **Dormancy when the address never spent** (P2TR, P2PK, KEY_REUSE): uses days since first exposure.
- **EVM EOA that signed but holds $0**: stays `exposed: true` (spec has no EVM zero-balance rule). Score is 50; it does not move the value-weighted summary.
- **EIP-7702 delegated EOAs** (code = `0xef0100` + address) are treated as EOAs, since the key still controls the account. Without this, vitalik.eth reads as a contract today.
- **Contracts** count toward `totalValueUsd` but never toward `exposedValueUsd`.
- **Confirmed chain state only**; mempool ignored.

## 8. Known gaps

Out of scope for v1, per spec:
- Off-chain signatures that reveal an EOA key without a transaction (permits, signed messages)
- Smart account signer analysis
- Solana and other non-EVM chains
- Mempool-window exposure during a spend
- Executing the sweep or migration

Found while building:
- **Cross-chain EVM exposure.** One key, many chains. Handled across the five supported chains with reason `SIGNED_ON_OTHER_CHAIN` (not in the original spec). A wallet that has only sent on an unsupported EVM chain is still missed.
- **KEY_REUSE is only partly detectable without index 2.** The prototype checks sibling P2PKH / P2WPKH / P2SH-P2WPKH addresses. It misses keys revealed in P2PK outputs or inside scripts. The genesis key is hardcoded as a one-entry stand-in for index 2, so `1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa` returns `KEY_REUSE`; every other P2PK-revealed key is still missed.
- **Token valuation is noisy.** Airdropped, illiquid tokens can carry a nominal price and inflate `balanceUsd` (vitalik.eth shows six-figure "value" in junk tokens on Blockscout). Needs a liquidity or allowlist filter in the Prices path.
- **P2SH/P2WSH "script revealed"** is treated as "has spent". Correct for exposure of the script, but whether that exposes a key depends on the script.
- **Webhook `KEY_EXPOSED`** not built (spec: after the endpoint works). **Async jobs** not built.
- Fixtures: no verified mainnet fixture yet for bare multisig or KEY_REUSE (see `fixtures/mainnet.json`).

## 9. Tests

`npm test` runs 49 unit tests with no network: every Bitcoin and EVM rule, risk score components, summary math, address parsing for every format, KEY_REUSE sibling lookup, EIP-7702, request validation, and a check that banned wording never appears in output.
