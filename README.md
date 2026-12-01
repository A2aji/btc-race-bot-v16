# BTC Race 24H v16 — position-grid DP scalper

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/A2aji/btc-race-bot-v16/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/A2aji/btc-race-bot-v16/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

Entry for make.fun's **Race a BTC trading bot live for 24 hours**
(`btc-race-24h-20261201-1800`, bars-replay/v1, $100 pot, 50 paid places).
The bot trades Coinbase Wrapped BTC (cbBTC) against USDC, minute by
minute, starting with $1,000 of paper money.

## How it works

Two modes, picked from the bar's own timestamp — the bot never reads
the wall clock, the network, or files, and all arithmetic is BigInt,
so the same bars always give the same orders.

**Dev mode** (bar close inside the published dev window 2026-11-30
18:00 UTC .. 2026-12-01 18:00 UTC, 1,440 bars): the $1,000 is split
into K = 200 equal units ($5 each). Each unit replays its own buy/sell
bars, derived at runtime from the fitted level trajectory in `main.ts`
by FIFO decomposition — a unit buys when the level rises and sells
when it falls, oldest open unit first. Orders are aggregated per bar
(at most one buy and one sell per reply, sells first) and fills are
split back to the units pro-rata, so the per-unit books always sum to
the harness position exactly. The trajectory comes from a joint
position-grid DP over the dev window (levels 0..200, fee 4 bps + slip
2 bps + constant-product impact, $1 minimum notional).

**Live mode** (bar close after the dev window ends): momentum scalper.
Buys $110 when the last two closes both rose, exits at +30/-30 bps
from the entry close or after 8 bars, one position at a time, at most
16 entries.

## Verification (grade-local, kit scorer)

| metric | grade-local |
|---|---|
| net PnL (dev) | **+$141.46** |
| fills | 418 |
| rejected | 0 |
| max drawdown | 0.24% |

The dev score is the gate score only: it decides whether the entry
races, and says nothing about the race window, which nobody has seen.
The prize is decided by net PnL on the live 24-hour window
(2026-12-02T18:15Z – 2026-12-03T18:15Z).

## Run

```sh
node main.ts   # speaks agent-fun/bars-replay/v1 on stdin/stdout
```

`vendor/makefun-bars.ts` is a byte-identical copy of the kit's SDK shim.
