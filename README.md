# PerpSentinel

**An autonomous liquidation guardian for Solana perpetuals.**

PerpSentinel watches a leveraged [Drift](https://www.drift.trade) account
around the clock, measures exactly how close liquidation is, and — in
guardian mode — acts to protect the position before the market takes it.
Every decision it makes is written to a hash-chained log whose digest is
anchored in a Solana transaction, so its track record is public and cannot
be rewritten after the fact.

**Live dashboard:** https://zynthlabsio.github.io/perp-sentinel/
**Hackathon:** Solana Foundation —
[Perps & Prediction Markets](https://hackathons.solana.com/hackathons/perps-and-prediction-markets)
(December 2026)
**Full build record:** [BUILD-LOG.md](./BUILD-LOG.md)

Built by **Zynth Labs**. Everything in this repository was built from an
empty repo during the hackathon window.

## The problem

Leveraged perps traders get liquidated while they sleep. Liquidation is
not a gentle margin call: keepers close the position at a penalty, at the
worst possible price, and the loss is final. Price charts don't stand
guard, and a dashboard that only displays risk still needs a human awake
to act on it. An agent can watch continuously, measure precisely, and —
within strict pre-authorized limits — act.

## What it does

1. **Watch** — polls a Drift account on Solana devnet: perp positions,
   spot collateral, oracle/mark prices, unrealized PnL, margin.
2. **Measure** — a transparent, deterministic risk engine computes the
   health factor, the liquidation price, and the distance-to-liquidation
   for the account. No model, no black box: the same inputs always give
   the same numbers.
3. **Warn** — every cycle is classified into a risk band
   (SAFE / WATCH / DANGER / CRITICAL) and published to a live dashboard.
4. **Act** — in guardian mode, a cycle at DANGER or worse triggers a
   pre-authorized protective playbook: a margin top-up from reserve
   and/or a reduce-only partial close, sized to restore a solid WATCH.
   The guardian can only ever *reduce* risk — by construction it cannot
   open, enlarge, or flip a position.
5. **Prove** — each cycle is appended to a hash-chained decision log and
   its SHA-256 digest is anchored in a Solana devnet memo transaction.
   Anyone can recompute the chain and check the anchors on-chain.

## Live dashboard

**https://zynthlabsio.github.io/perp-sentinel/** shows the guarded
account's current state (band, equity, health factor), the position card
(side, size, entry, liquidation price, distance-to-liquidation), a
summary of the guardian's interventions, and the full decision-log
timeline — every cycle's digest linked to its Solana devnet Explorer
anchor transaction. The page is static; its snapshot
(`docs/dashboard-data.json`) is generated from the decision log by
`node scripts/export-dashboard.mjs`, which re-validates the hash chain
before publishing.

## The guardian, demonstrated

One full scenario run (2 Dec 2026, simulation mode — see
[Status](#status--read-this) for why, and for what is and isn't real):
a 150 SOL long opened at $90 against 5,000 USDC collateral plus a
5,000 USDC top-up reserve (≈2.7× leverage), ridden through a scripted
crash and recovery.

| Price | Band | Health factor | Distance to liq. | Guardian action |
|------:|------|--------------:|-----------------:|-----------------|
| $90–$81 | SAFE | 7.41 → 6.01 | 33.7% → 26.4% | — |
| $76–$71 | WATCH | 5.09 → 4.04 | 21.5% → 16.0% | — |
| $67 | **DANGER** | 3.08 | 10.97% | Top-up $400 + reduce-only close 3.95% (5.93 SOL) → WATCH |
| $57 | **CRITICAL** | 1.24 | **1.26%** | Top-up $400 + reduce-only close 45.19% (65.11 SOL) → WATCH |
| $62–$74 | WATCH → SAFE | 5.33 → 7.71 | 22.8% → 35.3% | — |

At the $57 print the account held $509 of equity and sat 1.26% from
liquidation. The guardian's second intervention — sized by projecting
candidate actions through the risk engine until both dimensions cleared
the target (health factor ≥ 1.8, distance ≥ 16%) — kept the position
alive: it ended the scenario still open (78.97 SOL), at health factor
7.71 and 35.3% distance. Across the run the guardian intervened twice,
topped up $800, and deliberately realized −$2,284.82 of losses to buy
survival. All ten cycles of this run are in the decision log and
anchored on devnet (see [Verify it yourself](#verify-it-yourself)).

Guardian rules, enforced in code (`src/config.mjs`,
`src/guardian/playbook.mjs`):

- Trigger: band DANGER or worse. Target: solid WATCH, not the band edge.
- Reinforce first (top-up, capped at **$400 per action**), then de-risk
  (reduce-only close, capped at **50% of the position per action**).
- If the caps can't reach the target, the capped action is taken anyway
  and the next cycle re-triggers.
- A kill switch (`PERPSENTINEL_KILL_SWITCH=1`) halts the loop, and the
  guardian only runs when explicitly enabled
  (`PERPSENTINEL_GUARDIAN=1`).

## Architecture

| Module | Role |
|---|---|
| `src/monitor/drift.mjs` | Drift devnet account polling (BulkAccountLoader — deliberate: websocket subscriptions are unreliable through some networks, and the risk engine only cares that data arrives) |
| `src/monitor/wallet.mjs` | Work-wallet loading and balances |
| `src/risk/engine.mjs` | Health factor (from the Drift SDK's own margin math), liquidation price (closed-form single-market solve), distance-to-liquidation %, band classification |
| `src/guardian/playbook.mjs` | Protective-action sizing: projects candidate top-ups/closes through the risk engine and picks the smallest sufficient action within the caps |
| `src/risk/decisionlog.mjs` | Hash-chained JSONL decision log — digest = `sha256(prevDigest ‖ canonical entry)` |
| `src/chain/anchor.mjs` | Writes `perpsentinel:<cycleId>:<digest>` into a devnet memo transaction; HTTP-polling confirmation |
| `src/sim/simulated-account.mjs` | The labelled simulated account (simulation mode); its `snapshot()` returns exactly the real monitor's shape, so engine, playbook, log and anchoring consume it unchanged |
| `scripts/` | Entry points: smoke test, funding, position opening, watchers (live + sim), tests, log verification, dashboard export |
| `docs/` | The static dashboard (GitHub Pages) and its generated data snapshot |

Risk bands — a cycle takes the **worse** of its two dimensions:

| Band | Health factor | Distance to liquidation |
|---|---|---|
| SAFE | ≥ 2.0 | ≥ 25% |
| WATCH | ≥ 1.5 | ≥ 12% |
| DANGER | ≥ 1.2 | ≥ 6% |
| CRITICAL | below DANGER on either dimension | |

## Verify it yourself

```bash
node scripts/verify-log.mjs
```

This recomputes the decision-log hash chain and checks every anchored
memo against Solana devnet. Current record: **13/13 entries chained,
13/13 anchors verified byte-for-byte** (3 live-account cycles + 10
simulation cycles, one continuous chain). Or open an anchor directly:

- First live cycle —
  [`Cyj3Q53L…ccoM2x`](https://explorer.solana.com/tx/Cyj3Q53L6LEsuVeDuyLL6UqDiKHGtAM7Dkn8aoQEHohvia6TGGeNh9asbBHVcVR7cGXwh1ok2fiJxmasfccoM2x?cluster=devnet)
- Guardian intervention at DANGER —
  [`jd1ofNpJ…muWZe7c`](https://explorer.solana.com/tx/jd1ofNpJb6LY9sN1fKZ5qkDdEpSKUVhmpQBK1PvC6DNRdAsyocSwZAY51NBQxNND6Aw3JW3MvSLSog71muWZe7c?cluster=devnet)
- Guardian intervention at CRITICAL —
  [`k5uP1abg…DHPSKpG`](https://explorer.solana.com/tx/k5uP1abg9f18dhcsaqhZ4xmYxUPR1cyn7BVuxZ2mKZBv7aaRCVgeRm1SeJksbrD8wm4BP8gz54rhHXScDHPSKpG?cluster=devnet)

## Run it

Prerequisites: Node 20+, `npm install`, and a Solana devnet keypair
file. The keypair path defaults to the Zynth Labs devnet work wallet;
override with `PERPSENTINEL_KEYPAIR_PATH`. The keypair stays local — it
is never printed, logged, or committed.

| Command | What it does |
|---|---|
| `npm run smoke:drift` | Read live SOL-PERP market data (oracle, mark TWAP, open interest) from Drift devnet |
| `npm run fund` | Mint devnet faucet USDC, initialize the Drift user account, attempt the collateral deposit (currently blocked upstream — see Status) |
| `npm run open-position` | Open the small canonical test position (placeAndTake); ready the moment deposits work again |
| `npm run watch` | Live watcher against the real Drift account; add `PERPSENTINEL_GUARDIAN=1` to enable guardian actions |
| `npm run watch:sim` | The labelled simulation scenario, end-to-end: engine → playbook → log → devnet anchors |
| `npm run test:risk` | Risk-engine unit checks — 13/13 against hand-computed cases |
| `npm run test:sim` | Simulation + playbook checks — 25/25 (the sim's margin math reproduces the engine's liquidation price exactly) |
| `npm run verify:log` | Recompute the hash chain and verify every memo anchor on devnet |
| `node scripts/export-dashboard.mjs` | Regenerate the dashboard's data snapshot from the decision log |

## Status — read this

**The Drift devnet deployment is currently broken, chain-wide, and that
shapes what can be demonstrated on the real venue.** The devnet Drift
program was redeployed on 2026-04-22 (a post-exploit patch build). Since
that redeploy, *no* deposit or order placement has succeeded for *any*
user: every market load fails with `SpotMarketNotFound` /
`PerpMarketNotFound`, and zero transactions have touched spot market 0
since. This is not a client problem — an independent account's
post-redeploy deposit fails with the identical error, our deposit
instruction is structurally identical to a pre-redeploy successful one,
~17 account-layout variants and two SDK lines fail the same way, and
the market/user account layouts verify byte-for-byte against the
current program source. The full evidence trail is in
[BUILD-LOG.md](./BUILD-LOG.md).

What that means for this submission, stated plainly:

- **Real today:** the Drift devnet read path (market data and the real
  account), the risk engine, the guardian playbook, the hash-chained
  decision log, the Solana memo anchoring (real devnet transactions),
  and the dashboard.
- **Simulated, and labelled as such everywhere:** the position feed for
  the guardian scenario. A local simulated account
  (`src/sim/simulated-account.mjs`) produces snapshots in exactly the
  real monitor's shape; everything downstream of the snapshot — engine,
  playbook, log, anchoring — is the production code, unmodified. Every
  simulated cycle carries the label `SIMULATED POSITION — Drift devnet
  deployment unavailable` in code, log entries, and dashboard text.
- **Ready, not faked:** the funding, deposit, and position scripts are
  canonical and complete. The deposit is re-attempted every work
  session (most recently 2 Dec 2026 — still `SpotMarketNotFound`; the
  5,000 USDC earmarked for collateral sits in the work wallet). The
  moment the deployment is repaired, `npm run watch` runs the identical
  guardian loop against the real account with no code changes.

## Safety

Devnet only — the config asserts the cluster and refuses mainnet RPCs.
Guardian actions are hard-capped, reduce-only by construction, gated
behind an explicit enable flag and a kill switch. No mainnet funds are
ever touched, and no private keys appear in this repository or its logs.
