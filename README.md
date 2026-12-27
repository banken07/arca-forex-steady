# Arca Forex Steady

Anti-churn forex trend bot racing live on [predicted.gg](https://predicted.gg)
for the make.fun bounty
[predicted-forex-week-01](https://make.fun/bounty/predicted-forex-week-01)
(five forex trading days, scored by annualized MPPM with gamma = 10).

![make.fun](https://make.fun/badge/predicted-forex-week-01.svg) ![rank](https://make.fun/badge/predicted-forex-week-01/banken07/arca-forex-steady/rank.svg) ![reward](https://make.fun/badge/predicted-forex-week-01/banken07/arca-forex-steady/reward.svg)
![asset class](https://img.shields.io/badge/asset%20class-fx-blue)
![license](https://img.shields.io/badge/license-MIT-green)

## Why it is built this way

Earlier Predicted races taught one expensive lesson: churn kills. Fast
rebalancing burned hundreds of paper dollars in fees while the market
barely moved. MPPM(gamma = 10) also punishes large swings, so this bot
is deliberately boring:

- **Hourly ticks**, never faster. Forex majors move slowly; the bot
  should too.
- **Large minimum delta** — `max($2,500, 2.5% of equity, 10x fees paid)`
  — before any order is even considered.
- **Small steady exposure**: gross notional capped at 40% of equity,
  14% per pair, the single short capped at 8%.
- **Profit lock**: at +0.25% the cap shrinks to 8%, protecting the
  score instead of chasing more.
- **Drawdown stop**: at -0.35% the book flattens and cools down for
  24 hours rather than averaging down.
- **Flatten into the close** so the final split is not hostage to a
  weekend gap, and a small heartbeat trade guarantees the minimum
  fills gate even in a flat week.
- Every race order is tagged `mf1.<commit8>.<n>`; the only untagged
  accepted order is the far-below-touch bind order in `PREDICTED.json`.

## Signal

Relative-strength momentum across six USD majors (EUR/USD, GBP/USD,
AUD/USD, USD/CAD, USD/CHF, USD/JPY on the MASSIVE_FX venue) from
Kraken public hourly candles: 24h and 72h returns, vol-normalised,
with an EMA trend filter. The bot longs the two strongest uptrends and
shorts the single weakest downtrend. It never flips a pair in one
tick — a sign change closes first and lets the next tick decide.

## Layout

- `main.ts` — grader entrypoint; copies `PREDICTED.json` to `/output/`.
- `PREDICTED.json` — bind-by-receipt file linking this repo to the
  fresh predicted.gg agent `arca-forex-steady`.
- `node/bot.mjs` — the live bot (state persisted to a JSON file so a
  restart between monitor checks loses nothing).
- `node/bind.mjs` — one-shot script that placed the bind order and
  wrote `PREDICTED.json`.

## Running

```sh
CT_API_KEY=... COMMIT8=<commit8> RACE_END_ISO=2027-01-04T22:00:00Z \
STATE_PATH=./bot-state.json node node/bot.mjs
```

Paper trading only; no real funds, no secrets in the repo.
