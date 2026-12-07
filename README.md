# Quantum Exposure

Is the public key behind a wallet already visible on-chain?

A future quantum computer could derive a private key from a public key. It cannot reverse a hash. Most blockchain addresses are a hash of the public key, so the key stays hidden until the address signs its first outgoing transaction. This project checks which side of that line an address is on, and how much value sits behind it.

**Live demo:** https://quantum-exposure-three.vercel.app

This is a prototype. It has a working API, a one-page checker, and a rule engine with unit tests. It reads public data sources per request, which is fine for a demo and not how a production version should work (see [docs/DESIGN.md](docs/DESIGN.md)).

Results say **exposed** or **not exposed at rest**. Nothing here is a guarantee that a wallet is safe from future attacks.

## What it supports

| Chain | Network id |
|---|---|
| Bitcoin | `btc-mainnet` |
| Ethereum | `eth-mainnet` |
| Base | `base-mainnet` |
| Arbitrum | `arb-mainnet` |
| Optimism | `opt-mainnet` |
| Polygon | `polygon-mainnet` |

Solana and other non-EVM chains are not supported. On Solana a wallet address is the public key, so every regular wallet is exposed by construction.

## How it decides

### Bitcoin: address type first, then spend history

| Address type | Exposed when | Reason code |
|---|---|---|
| Pay-to-public-key (P2PK) | It holds funds | `PUBKEY_IN_OUTPUT` |
| Bare multisig | It holds funds | `PUBKEY_IN_OUTPUT` |
| Taproot (`bc1p`) | It holds funds | `TAPROOT_OUTPUT_KEY` |
| Legacy (P2PKH), SegWit (P2WPKH) | It has spent before and still holds funds | `ADDRESS_REUSE` |
| Script hash (P2SH, P2WSH) | A spend revealed the script and funds remain | `ADDRESS_REUSE` |
| Legacy or SegWit, never spent | The same key was revealed by a spend from a sibling address format | `KEY_REUSE` |
| P2MR (`bc1z`, BIP-360) | Never at rest. Recognized, not active on mainnet | `NOT_EXPOSED_AT_REST` |
| Any type, zero balance | Never | `NO_FUNDS` |

A funded hash address that has never spent returns `NEVER_SPENT`.

P2PK and bare multisig have no address form. Pass the raw public key or the raw scriptPubKey as hex.

### EVM: transaction history

| Account | Result | Reason code |
|---|---|---|
| Wallet that has sent at least one transaction | Exposed | `HAS_SIGNED_TX` |
| Wallet that has never sent here, but has on another supported EVM chain | Exposed | `SIGNED_ON_OTHER_CHAIN` |
| Wallet that has never sent on any supported chain | Not exposed | `NEVER_SIGNED` |
| Contract | Not analyzed | `OWNER_ANALYSIS_NOT_SUPPORTED` |

One key controls a wallet on every EVM chain, so the checker looks at all five supported chains before calling a wallet not exposed. The site asks about all five at once and shows one answer.

EIP-7702 delegated wallets are treated as wallets, since the key still controls the account.

### Risk score, 0 to 100

Not exposed is 0. Exposed starts at 50, plus up to 30 for value (log scale, $1k to $100M) and up to 20 for dormancy (0 to 730 days since the last outgoing transaction). The portfolio score is the value-weighted average.

## API

```
POST /v1/quantum/exposure
```

```bash
curl -X POST https://quantum-exposure-three.vercel.app/v1/quantum/exposure \
  -H 'content-type: application/json' \
  -d '{"addresses":[
        {"network":"btc-mainnet","address":"1FeexV6bAHb8ybZjqQMjJrcCrHGW9sb6uF"},
        {"network":"eth-mainnet","address":"0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"}
      ]}'
```

The response has a portfolio `summary`, one entry per address in `results`, and `metadata` with the block height used for each network.

```json
{
  "summary": { "totalValueUsd": 0, "exposedValueUsd": 0, "exposedPct": 0, "riskScore": 0 },
  "results": [
    {
      "network": "btc-mainnet",
      "address": "1FeexV6bAHb8ybZjqQMjJrcCrHGW9sb6uF",
      "addressType": "p2pkh",
      "exposed": false,
      "reason": "NEVER_SPENT",
      "firstExposedTx": null,
      "firstExposedAt": null,
      "balanceUsd": 0,
      "exposedUtxos": 0,
      "riskScore": 0,
      "recommendation": "MONITOR"
    }
  ],
  "metadata": { "blockHeights": { "btc-mainnet": 0 } }
}
```

`recommendation` is one of `NONE`, `MONITOR`, `SWEEP_TO_FRESH_ADDRESS` (Bitcoin: a fresh key at a `bc1q` address, not Taproot) or `MIGRATE_TO_SMART_ACCOUNT` (EVM).

A result may also carry `warnings` when the public data source could not answer part of the question, for example when an address has too much history to find its first spend.

The prototype accepts 25 addresses per request and about 20 requests a minute per IP (best effort). The design target is 1,000, with an async jobs endpoint for larger sets; the jobs endpoints exist but return 501.

## Run it

Requires Node 22. There are no dependencies.

```bash
npm test          # 49 unit tests, no network needed
npx vercel dev    # serves the page and the API locally
```

Deploy with `npx vercel`.

### Data sources

| Need | Default (no key) | With `ALCHEMY_API_KEY` set |
|---|---|---|
| Bitcoin balances and history | mempool.space, blockstream.info | same |
| EVM nonce, code, balance | public RPC | Alchemy RPC |
| EVM first and last outgoing transaction | Blockscout | `alchemy_getAssetTransfers` |
| ERC-20 balances in USD | Blockscout | Alchemy Portfolio API |

The Alchemy path is written but has not been run yet. Treat it as untested.

## Layout

```
lib/engine.js         the rules, risk score and summary. Pure, no I/O
lib/btc-address.js    Bitcoin address parsing for every format
lib/btc-provider.js   Bitcoin chain data
lib/evm-provider.js   EVM chain data
lib/scan.js           request validation and orchestration
lib/ratelimit.js      best-effort per-IP limiter
api/exposure.js       the endpoint
public/               the one-page checker
test/                 unit tests for every rule
fixtures/mainnet.json real mainnet addresses with expected results
docs/DESIGN.md        data model, indexes, query plan, cost and latency estimates
```

## Tested

Last run against the live site on 2026-12-07: all six networks returned correct verdicts for wallets that have sent, wallets that have not, a contract, and each Bitcoin address type in the fixtures.

## License

MIT. See [LICENSE](LICENSE).

## Known gaps

- **Key reuse is only partly detected.** The checker looks at sibling legacy, SegWit and wrapped-SegWit addresses. It misses keys revealed in P2PK outputs or inside scripts, with one exception: the genesis block key is hardcoded in `lib/scan.js`, so `1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa` is answered correctly. Every other early-Bitcoin key with the same pattern is still missed. Fixing this properly needs an index of every revealed key.
- **Cross-chain covers five chains only.** A wallet that has only ever sent on an EVM chain outside the five supported ones still shows as not exposed.
- **Dollar values are rough.** On the default data source, ERC-20 balances often fail to load, so the value is the native balance only. When they do load, illiquid tokens can inflate it.
- **"Exposed since" is often missing** on busy addresses and on some EVM chains, because the public sources cannot find the first outgoing transaction cheaply.
- **Results are not fully pinned to a block height.** EVM state reads are; Bitcoin history, token balances and prices are not.
- **No verified mainnet fixture** yet for bare multisig or key reuse. Both rules are unit-tested against a mocked chain.
- Not covered at all: off-chain signatures that reveal a key (permits, signed messages), smart-account signer analysis, exposure in the mempool during a spend, and doing the sweep or migration for you.
