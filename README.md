# PerpSentinel

**An autonomous liquidation guardian for Solana perps.**

PerpSentinel watches your leveraged [Drift](https://www.drift.trade) positions
around the clock, measures exactly how close liquidation is, and — in guardian
mode — acts to protect the position before the market takes it.

Built by **Zynth Labs** for the Solana Foundation's
[Perps & Prediction Markets Hackathon](https://hackathons.solana.com/hackathons/perps-and-prediction-markets)
(December 2026). Everything in this repo was built during the hackathon
window, from an empty repository.

## The problem

Leveraged perps traders get liquidated while they sleep. Liquidation is not a
gentle margin call: keepers close the position at a penalty, at the worst
possible price. Charts don't stand guard. An agent can.

## What it does

1. **Watch** — reads a Drift account's perp positions on Solana devnet in
   real time: size, entry, mark/oracle price, unrealized PnL, margin.
2. **Measure** — a transparent, deterministic risk engine computes health
   factor, liquidation price, and distance-to-liquidation per position and
   for the account.
3. **Warn** — risk bands (SAFE / WATCH / DANGER / CRITICAL) on a live public
   dashboard.
4. **Act** — in guardian mode, a position that crosses DANGER triggers a
   pre-authorized protective playbook on devnet: a reduce-only partial close
   sized to restore the target health band, or a margin top-up from reserve.
   The agent can only ever *reduce* risk — it can never open or increase a
   position.
5. **Prove** — every decision is written to a log whose SHA-256 digest is
   anchored in a Solana memo transaction, so the agent's track record is
   publicly verifiable and cannot be rewritten after the fact.

## Live dashboard

**https://zynthlabsio.github.io/perp-sentinel/** — the current guarded
position, its risk band, the guardian's interventions, and the full
hash-chained decision log with every digest linked to its Solana devnet
memo anchor. The page is static; its data snapshot
(`docs/dashboard-data.json`) is generated from the decision log by
`node scripts/export-dashboard.mjs`.

## Status

Under active construction (2–8 Dec 2026). See the build log in the
project workspace for milestones.

**Simulation mode (honest disclosure).** The Drift devnet program was
redeployed on 2026-04-22 and its current build rejects every market
load: deposits and order placements fail chain-wide with
`SpotMarketNotFound` / `PerpMarketNotFound` — for all users, verified
against independent third-party transactions. PerpSentinel's real
deposit/position scripts are canonical and ready, and the read path
(monitor → risk engine) runs live against the real account. Until the
deployment is repaired, the guardian danger scenario runs in a clearly
labelled simulation mode (`npm run watch:sim`): a local simulated
Drift-like account feeds the *same* risk engine, guardian playbook,
hash-chained decision log and Solana memo anchoring. Simulated cycles
are labelled `SIMULATED POSITION — Drift devnet deployment unavailable`
in code, log entries and dashboard text; the memo anchors are real
devnet transactions, verifiable with `node scripts/verify-log.mjs`.

## Safety

Devnet only. Guardian actions are hard-capped by config, a kill switch halts
the loop, and no mainnet funds are ever touched.
