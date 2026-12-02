# PerpSentinel — Build Log

Hackathon: Perps & Prediction Markets (Solana Foundation) · main track $50,000
Deadline: **8 Dec 2026, 16:00 ET = 9 Dec 04:00 WIB** · Repo:
https://github.com/zynthlabsio/perp-sentinel

## 2026-12-02 — Scout + build start

- **Scout: GO.** Official page verified live (see SCOUT.md): $50K pool
  (1st $9,900 → 6th $7,100), eligibility = individuals & teams, no
  students-only wording, no region/KYC/fee/in-person gates; submission =
  register + Submit Project with ≥1 of GitHub / live demo / video; judging =
  "could this be a real product that people will actually use?"
- **Concept chosen:** PerpSentinel — autonomous liquidation-guardian agent
  for Drift perps on devnet (watch → measure → warn → protective action →
  on-chain-anchored decision log). Spec in CONCEPT.md.
- **Repo created with About branding at creation:** description, homepage =
  hackathon page, topics (solana, perpetuals, drift, risk-management,
  trading-agent, hackathon).
- Scaffold: ESM Node project, `@drift-labs/sdk` + `@solana/web3.js`;
  layout src/{monitor,risk,guardian,chain,web}, scripts/, docs/;
  .gitignore anchored (`/data/`, `/dist/`, keypairs, .env).
- **Slice 1 LIVE ✅** — `node scripts/smoke-drift.mjs` returns real Drift
  devnet SOL-PERP data end-to-end (2 Dec): oracle $89.52, mark TWAP $80.44,
  OI 84,563.52 SOL, slot 520114939. (Devnet oracle prices are synthetic —
  expected.) Two environment lessons, both now baked into the code:
  1. **Websocket subscriptions die through this VM's egress proxy** (TLS
     interception) → polling account subscription via BulkAccountLoader.
  2. **SDK 2.163.0-beta.13 cannot decode the devnet program's accounts**
     (IDL ahead of the deployment; Union decode crash) → pinned to stable
     **2.156.0**, which subscribes cleanly. Also: subscribing to every
     market is unnecessary — SOL-PERP (0) + USDC spot (0) is the slice.
  Known cosmetic fix queued for Day 2: the funding-rate conversion in the
  smoke output (raw field decodes; the % scaling needs the right precision
  constant — devnet funding is synthetic regardless).
- First commit pushed: `de6f293` on main.

## 2026-12-02 (later) — Funding, risk engine, watcher, anchoring

Pulled the 3–4 Dec milestones forward. Code commit `75916a1`.

**Funding (step 1 of the 3 Dec milestone) — done except the Drift deposit:**
- Devnet SOL: work wallet `5WV7yyG8WM3vKshksXGZDkvPncDQSqWFnToKM1zcQKAA`
  holds 7.26 SOL (no airdrop needed; the public RPC airdrop faucet is
  closed on this cluster — 410 Gone — noted for future runs).
- Devnet USDC: **10,000 USDC minted** to the wallet via the on-chain
  mock-USDC faucet program `V4v1mQiAdLz4qwckEb45WqHYceYizoib39cDBHSWfaB`
  (SDK `TokenFaucet`; program id verified by deriving its
  mint-authority PDA and matching the mint's on-chain authority).
  Mint tx: `59nFx4zZGiGTHfC9TNjGV6Hm7C4VjrPpQfhhoBna5RbkN3Vfhy33X9kbziizDMVwXr82XigLiTTBoA77ZRtB7JrN`.
- Drift user account (sub-account 0, PDA
  `BJoBd1iTtv4n5qaLixsxfizY6fnHXnMzME5Dg8gok328`) **initialized**:
  tx `kF2rcnY2wypTr2GGGAboCiUtYr9Y1fcfuMCyqXNqnz6P5t1LXcQknspdGq5NrCebjGy1obr8KGSiGgUrbgCtr5t` (finalized).
- **Drift deposit: BLOCKED by the Drift devnet deployment itself** —
  see the blocker report below. The 5,000 USDC stays in the wallet.

**🔴 BLOCKER — Drift devnet program cannot load any market (chain-wide).**
Every deposit and order placement against the devnet Drift program
fails with `SpotMarketNotFound` / `PerpMarketNotFound`, for us and for
independent third parties. Evidence:
- The program was redeployed on **2026-04-22** (ProgramData last-deploy
  slot 457,280,167) — the post-exploit patch build. **Zero transactions
  have touched spot market 0 since that redeploy**; recent program
  traffic is account-management only (initializeUser, updateUserDelegate).
- An independent account's post-redeploy deposit tx
  `3tXRTLLG9h5HRi92zz1WXHSREik6TbUycWWfxLcA5C5CD9XYsPTCTiLUu3hKdSM9hW7zMRLzDgKgGt14yr4kRfEf`
  fails with the identical `SpotMarketNotFound` (user.rs:694), and its
  placePerpOrder txs fail with `PerpMarketNotFound` (orders.rs:158).
- Our deposit instruction is structurally identical to a pre-redeploy
  successful deposit (same named accounts, same remaining accounts
  [oracle, spot market], same arg layout). ~17 remaining-account layout
  variants, a fresh sub-account init+deposit combo, and the contemporary
  SDK line (2.163.0-beta.10 — its instruction construction is byte-for-
  byte equivalent) all fail the same way. Market accounts, user account,
  discriminators, struct sizes (SpotMarket::SIZE 776 = on-chain length)
  and field offsets (market_index @684) all verify against the current
  program source (v2.162.0/master loaders are identical), so the fault
  sits inside the deployed patch build's market-map loading, not in
  anything a client can change.
- Consequence: the first test position (milestone below) cannot be
  opened on Drift devnet today. `scripts/open-position.mjs` implements
  the canonical placeAndTake flow and will work unchanged if the
  deployment is repaired; its readback path (monitor → risk engine) is
  verified live against the real account. Re-attempt deposit + position
  daily (cheap) in case the deployment is fixed.
- Side note: a diagnostic throwaway wallet was funded with 0.5 devnet
  SOL (tx `4N8V68yLWrK5hgPEPt17GePMoLnHYK1vv984aH9FEwXZY1Z4GjK4SSM9V5WfyTTJhXT6yWBTkGZ2uJjvsuRJB6ax`)
  before its key file was lost in a sandbox /tmp reset. Devnet play
  money only; no real funds involved anywhere in this build.

**Risk engine (4 Dec milestone) — DONE ✅ (commit `75916a1`):**
`src/risk/engine.mjs` computes health factor (equity / maintenance
margin requirement, from the SDK's own margin math), liquidation price
(closed-form single-market solve), distance-to-liquidation %, and bands
SAFE/WATCH/DANGER/CRITICAL (thresholds in `src/config.mjs`, worse of the
health and distance dimensions wins). 13/13 unit checks pass against
hand-computed cases (`node scripts/test-risk.mjs`).

**Decision log + memo anchoring (4 Dec milestone) — DONE ✅:**
`src/risk/decisionlog.mjs` appends hash-chained JSONL entries
(digest = sha256(prevDigest ‖ canonical entry)); `src/chain/anchor.mjs`
writes `perpsentinel:<cycleId>:<digest>` into a devnet memo tx with
HTTP-polling confirmation. The watcher (`scripts/watch.mjs`) ran 3 live
cycles against the real account on 2 Dec; all three digests anchored
and verified on-chain (memo text matches the log digest byte-for-byte;
hash chain re-validated offline):
- cycle `20261202-100157`, digest `782bcbe2…a1c8d`, anchor tx
  `Cyj3Q53L6LEsuVeDuyLL6UqDiKHGtAM7Dkn8aoQEHohvia6TGGeNh9asbBHVcVR7cGXwh1ok2fiJxmasfccoM2x`
- cycle `20261202-100207`, digest `d2c98100…bd3e`, anchor tx
  `21JTS3YKSXEgAkzY3ZqCe2s3vUdqWHrANUJVV3jmFrdgcNHHa3AN2cx74ZVfmuutvUvdL9cTzSQm2qatjtwvDjZt`
- cycle `20261202-100215`, digest `48d40753…6f5c`, anchor tx
  `4MoJwtwd3cZmkbsWyUPP9wufXJrXdcwCEneT9gkS9y76gamo1zBXeJgzTnyER4U3f5bLJX6SDPTok27Yi6VieGV4`
The account is flat (no positions — deposit blocked), so the cycles
record band SAFE / health null / 0 positions: the honest live state.

## 2026-12-02 (evening) — Deposit retry #2 + parent decision: simulation mode

- **Real-path retry (this session):** `node scripts/fund-devnet.mjs`
  re-run — SOL (7.26) and faucet USDC (10,000 in wallet) already in
  place, Drift user exists; the deposit attempt failed again with the
  identical chain-wide error (`depositBlocked: drift-devnet-deployment:
  SpotMarketNotFound`). Drift spot USDC still 0; the 10,000 USDC stays
  in the wallet. The deployment is still broken; the canonical scripts
  stay ready and the retry repeats each work session.
- **Parent decision on the open question below: do BOTH (a) and (b).**
  Keep the real stack ready + retry daily, AND build a clearly-labelled
  local simulation mode now so the 5 Dec guardian milestone and the
  demo scenario run end-to-end regardless of the upstream deployment.
  Simulation entries in the decision log must carry the label
  "SIMULATED POSITION — Drift devnet deployment unavailable, see
  BUILD-LOG" in code, logs and UI text; memo anchoring stays real
  (real devnet txs anchoring the sim cycles' digests).

## 2026-12-02 (evening) — Simulation mode built; guardian scenario runs end-to-end ✅

Commit `d127454`. New code, all feeding the EXISTING risk engine,
decision log and memo anchoring unchanged:

- **`src/sim/simulated-account.mjs`** — a local Drift-like account
  (spot USDC collateral, wallet reserve, one SOL-PERP position, scripted
  price) whose `snapshot()` returns exactly the real monitor's shape.
  Every snapshot carries `mode: "SIMULATION"` + the SIM label.
- **`src/guardian/playbook.mjs`** — the protective playbook: at band ≥
  DANGER it sizes the smallest sufficient action by projecting
  candidates through the real risk engine — reinforce first (top-up
  from reserve, capped at $400/action), then de-risk (reduce-only
  partial close, capped at 50%/action) — targeting solid WATCH
  (HF ≥ 1.8 and distance ≥ 16%). It can only reduce risk. If the caps
  can't reach the target it takes the capped action anyway and the next
  cycle re-triggers.
- **`scripts/watch-sim.mjs`** — scenario driver; **`scripts/test-sim.mjs`**
  — 25/25 hand-computed checks pass (sim margin math reproduces the
  engine's liquidation price exactly: at the liq price HF = 1.000;
  reduce preserves equity; playbook sizing respects caps).
- **`scripts/verify-log.mjs`** — recomputes the decision-log hash chain
  and checks every anchored memo on devnet.

**Scenario run (2 Dec, live):** 5,000 USDC collateral + 5,000 reserve,
long 150 SOL-PERP @ $90, price path 90 → 86 → 81 → 76 → 71 → 67 → 57 →
62 → 68 → 74. Bands: SAFE ×3 → WATCH ×2 → **DANGER @ $67** (HF 3.08,
distance 10.97%) → guardian: top-up $400 (cap) + reduce-only close
3.95% (5.93 SOL, realized −$136.27) → back to WATCH (distance restored
to the 16% target, equity $1,950) → price gaps to **CRITICAL @ $57**
(HF 1.24, distance 1.26%, equity $509) → guardian: top-up $400 +
reduce-only close 45.19% (65.11 SOL, realized −$2,148.55) → WATCH
(HF 4.04, distance 16%), position survives with 78.97 SOL still open →
WATCH @ $62 → SAFE @ $68/$74. Without the guardian, the $57 print sits
1.26% from liquidation; with it, the account ends the scenario at
HF 7.71, distance 35.3%.

**Anchoring evidence:** all 10 sim cycle digests anchored in real
devnet memo txs; `node scripts/verify-log.mjs` re-validates the whole
record — hash chain 13/13 (3 real + 10 sim entries, one continuous
chain), memo anchors 10/10 byte-for-byte. Anchor txs:
- `20261202-100714` → `5sXU6r8hi17VEyLEXRyoTQbiiJ7VMtLoxeeMiRzgN2HchHcifGxAfy43nzcLmdjSjJrsqLPsqhAjb4JM4uHfJsLf`
- `20261202-100721` → `4EtqkDjSJ8cqwRvmhejmH78JD3zLuN7jYGhfQ2ri48FpXjqiDTuvdt7ocumtxmfrVc4Tq1cQw7AfVE1KjUjDGbKF`
- `20261202-100725` → `3oQggKtUFa4UQiyNZps7UsSTZY1z4eH9eWknz1R2A5RphRdBumEdBwJWsFGqf5BeoBUPPR8YTx1brNELGocktrMH`
- `20261202-100728` → `2yGxK2aC1Wv8VGtVMSCNAZMtA3b21SJErS1o4aMWi3MtPd364WBJScWA26KbMG2b9HLgQ9xxziKXwBZf9HFpGW9U`
- `20261202-100732` → `66f9EenoC6pM3fH4AppSvLnTGc7z2rCyVSne569o8MScivTC7i9GM6Zj8TkPwJyc8r1D63YHssq46WEHJi9Xbdv4`
- `20261202-100736` (DANGER, guardian acted) → `jd1ofNpJb6LY9sN1fKZ5qkDdEpSKUVhmpQBK1PvC6DNRdAsyocSwZAY51NBQxNND6Aw3JW3MvSLSog71muWZe7c`
- `20261202-100741` (CRITICAL, guardian acted) → `k5uP1abg9f18dhcsaqhZ4xmYxUPR1cyn7BVuxZ2mKZBv7aaRCVgeRm1SeJksbrD8wm4BP8gz54rhHXScDHPSKpG`
- `20261202-100744` → `5LvSoT39DHHJzvkTgzRNvAH4os1GkcFFmfVdFrFjTeHXgBz7uV9Rr5aeFFs3fLxCkTLNSCcQJq3eMR9pN71KjePo`
- `20261202-100748` → `4Wpt3ZtGd4up73bhYGiBowvPbqEe6CV8w9vtd9w63YXUCNHoqrHAxus87zP2z2734FTwLonVBAVGXDFmcMsKPim4`
- `20261202-100752` → `5XRLf8vUh8nK5EG3NJ8zffxesgmnV7Rr3khjcJyqyvX65PpPpiUc4mCTVrZr22rBUx7w8L31dU6twiJgQd4y7LVt`

The 5 Dec guardian milestone is therefore DONE in simulation mode
(honestly labelled everywhere); it lights up on the real venue
unchanged if/when the Drift deployment is repaired — the daily deposit
retry continues each work session.

## 2026-12-02 (late evening) — Deposit retry #3 + dashboard milestone DONE ✅

- **Real-path retry #3 (this session):** `node scripts/fund-devnet.mjs`
  re-run — wallet state intact (7.26 devnet SOL, 10,000 faucet USDC,
  Drift user initialized), deposit failed again with the identical
  chain-wide `SpotMarketNotFound` (`depositBlocked:
  drift-devnet-deployment`). Dashboard therefore ships with the
  labelled simulation data as its primary source, per plan; the real
  path still takes over unchanged if the deployment is repaired.
- **Dashboard (6 Dec milestone, pulled forward) — DONE ✅:**
  - `scripts/export-dashboard.mjs` (commit `044391c`) reads
    `data/decision-log.jsonl` + `data/anchor-index.jsonl`, re-validates
    the hash chain (13/13, `chainValid: true`), and emits the static
    snapshot `docs/dashboard-data.json` (current state + full timeline;
    the 3 live cycles' anchors, recorded in this log before the anchor
    index existed, are merged in as verified constants).
  - `docs/index.html` (commit `cab023f`) — a single self-contained
    static page (no external dependencies): SIMULATED POSITION banner
    with the full disclosure, current band/equity/health-factor cards,
    position card (LONG 78.97 SOL, entry $90, liq. price $47.88,
    distance 35.30%), guardian-interventions summary (2 interventions,
    $800 top-ups, −$2,284.82 realized by design), and the full 13-cycle
    timeline with band chips and every digest linked to its Solana
    devnet Explorer anchor tx.
  - **Published:** GitHub Pages enabled on `main` `/docs`
    (build_type legacy, HTTPS enforced). **Live URL:
    https://zynthlabsio.github.io/perp-sentinel/**
  - **Verified live:** Pages build status `built`; page and
    `dashboard-data.json` both HTTP 200; served JSON identical to the
    committed snapshot; the page's own render script executed against
    the live data in a DOM harness — 12/12 checks pass (band badge,
    position/equity/health/liq-price/distance values, both guardian
    actions with components, 13/13 Explorer anchor links, disclosure
    text present).
  - README now links the live dashboard (commit `d3755cf`).

## 2026-12-02 (night) — Deposit retry #4 + 7 Dec milestone DONE: README final + demo video ✅

- **Real-path retry #4 (this session):** `node scripts/fund-devnet.mjs`
  re-run — wallet state intact (7.26 devnet SOL, 10,000 faucet USDC,
  Drift user initialized), deposit failed again with the identical
  chain-wide `SpotMarketNotFound` (`depositBlocked:
  drift-devnet-deployment`; run log `fund-retry-4.log` in the project
  workspace). The deployment is still broken; the retry continues each
  work session.
- **README final (commit `9d16e48`):** submission-grade rewrite of the
  repo README — the problem, the five-stage loop, the live dashboard,
  the demonstrated guardian scenario (full table), the guardian rules
  and caps, an architecture map, the risk-band table, a
  verify-it-yourself section (13/13 hash chain + anchors, three
  Explorer links), a run-it table for every script, and the honest
  Status section. This BUILD-LOG.md is now also committed in the repo
  as the public build record and linked from the README.
- **Demo video DONE ✅:** built with the TailScout pipeline (headless
  Chromium stills + ffmpeg zoompan/fades, Helio TTS narration, burned-in
  captions) in `~/workspace/perps-hackathon/demo/` (`SCRIPT.md` there
  holds the full narration + shot list; rebuild with
  `python3 build_video.py`, `TMPDIR=~/workspace/tmp`).
  - **Delivered at `~/workspace/perps-hackathon/perp-sentinel-demo.mp4`**
    (working copy `demo/perp-sentinel-demo.mp4`). Specs: **2:39.5
    (159.5 s), 1920×1080, 30 fps, H.264 + AAC, 30,267,567 bytes** —
    under the 3-minute cap.
  - 12 scenes: title → problem → **real dashboard screenshots** (SIM
    banner + state/position cards; decision-log timeline incl. both
    "Guardian acted" rows) → flow + band chips → scenario price-path
    chart ($90→$57→$74) → DANGER card → CRITICAL timeline stage →
    outcome card → anchor-tx record card → honest-status card → close
    card with repo + dashboard URLs.
  - Narration: 370 words, 5 TTS segments (Helio), 43 caption cues
    (`demo/captions.srt` kept alongside for a captioned upload).
  - The anchor card's values were re-verified live against
    `api.devnet.solana.com` during production: CRITICAL-cycle anchor
    `k5uP1abg…DHPSKpG`, slot 528,629,461, 2026-12-02T10:07:42Z, status
    Ok, memo `perpsentinel:20261202-100741:debb5800…f03396` — matches
    the decision-log digest byte-for-byte.
  - **Not uploaded anywhere** — YouTube upload and the
    hackathons.solana.com submission are the parent's 8 Dec steps.

## Milestones

- [x] 2 Dec — scout, concept, repo, scaffold
- [x] 2 Dec — slice 1: Drift devnet read path live (smoke: SOL-PERP oracle /
      mark / funding flowing) ✅
- [~] 3 Dec — devnet account funded: SOL ✅, faucet USDC ✅ (10,000 in
      wallet), Drift user initialized ✅; **deposit + first test position
      BLOCKED by the broken Drift devnet deployment (see above)** —
      scripts are canonical and ready; retry daily
- [x] 4 Dec — risk engine (health, liquidation price, distance, bands) +
      decision log + Solana memo anchoring ✅ (done 2 Dec)
- [x] 5 Dec — guardian actions end-to-end (danger scenario → protective
      action → health restored) ✅ done 2 Dec in simulation mode
      (Drift devnet deployment broken chain-wide; sim is honestly
      labelled, anchoring is real — see the evening entry above);
      real-venue run stays ready and retries daily
- [x] 6 Dec — public dashboard on GitHub Pages ✅ done 2 Dec:
      https://zynthlabsio.github.io/perp-sentinel/ (verified live,
      see the late-evening entry above)
- [x] 7 Dec — polish, README final, demo script, record ≤3 min video ✅
      done 2 Dec: README submission-grade (commit `9d16e48`); video
      2:39.5 at ~/workspace/perps-hackathon/perp-sentinel-demo.mp4
      (see the night entry above)
- [ ] 8 Dec — final verification; submit on hackathons.solana.com with buffer

## Risks / open questions

- **Drift devnet deployment is broken for deposits/orders (confirmed
  2 Dec, chain-wide — see the blocker report above).** Parent decision
  (2 Dec evening): BOTH — keep retrying daily AND build the
  clearly-labelled simulation mode. Done: the guardian milestone and
  the demo scenario now run end-to-end in sim mode with real on-chain
  anchoring (see the evening entry above); the real path takes over
  unchanged if the deployment is repaired.
- Drift devnet USDC collateral: the faucet mint works (10,000 USDC in
  the wallet); only the Drift deposit step is blocked (above).
- Drift SDK websocket subscription through this VM's egress proxy: the
  TailScout build hit the same class of issue (websocket confirmations
  failed via the proxy; HTTP polling worked). If subscribe() stalls, switch
  the monitor to polling account fetches — the risk engine doesn't care how
  fresh data arrives, only that it does.
- Registration on hackathons.solana.com (Submit Project) is a browser step
  for the parent agent near the deadline; repo + video are the deliverables
  this build lane owns.
