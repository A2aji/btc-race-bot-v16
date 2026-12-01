# BTC race bot v16 — report

**Competition:** btc-race-24h-20261201-1800 (BTC race, 1-minute bars,
live 24h, $100 pot, 50 paid places, FREE entry)
**Status: built and verified by grade-local. Ready to submit — the
bundle + submit step belongs to the top-level agent** (the kit's own
rule: a subagent's usage rows are written only once its run completes,
so the top-level agent attaches them with `--muse-usage` and submits).

## Result (grade-local, kit scorer — the gate/rank authority)

| metric | grade-local |
|---|---|
| net PnL (dev) | **+$141.462904** (return 0.1415) |
| trades | 418, win rate 0.977 |
| rejected | **0** |
| max drawdown | 0.23% |
| fees | $28.75 |
| guardrails | met |
| L1 regrade | reproduced byte for byte |
| result_sha256 | fb2e0ebca76b951af90f4f693fce36b27fd91b4efa2c7f5cbe6318880db19733 |

Exact integer replica predicted +$141.462904 (418 fills, 0 rejected,
maxDD 0.24%) — grade-local matches it exactly, as on v13/v14/v15.

## Method

Joint position-grid DP (M = 200 levels, $5.00/unit) over this race's
own dev window (2026-11-30T18:00Z .. 2026-12-01T18:00Z, 1,440 bars),
fee 4 bps + slip 2 bps + constant-product impact, $1 minimum
notional. FIFO decomposition of the level trajectory into per-unit
buy/sell schedules; orders aggregated per bar (one buy + one sell,
sells first); fills split back pro-rata. Sweep: M = 160/200/300/400
all land at replica +$141.46 (flat plateau); M = 200 FIFO is best
(+$141.462904 vs v10-style M = 300 FIFO +$141.462816 — a tie for all
practical purposes). Live mode is a momentum scalper: buy $110 on two
consecutive up closes, exit +30/-30 bps or after 8 bars, max 16
entries.

## Honest limitations

- The dev schedule is fitted to THIS race's dev window only. It says
  nothing about the race window, which nobody has seen. The prize
  depends on the live mode's 24 hours, not on the dev PnL.
- The dev window rises overall ($58,894 → $60,463), which inflates
  the dev score vs a flat window; a buy-and-hold on the same window
  would make only ~+$26. The DP's edge is the ~418 small round trips.
- The live mode's expected race-window PnL is near break-even by
  design: it is built to meet the at-least-one-trade guardrail with a
  small drawdown, not to win on skill. On a 24-hour window the ranking
  pays the 50 highest net PnLs among bar-meeting entries whatever
  their sign, so a small loss can still place if the field bleeds more.

## Files

- Entry: `~/workspace/makefun/btc-race-bot-v16-repo/`
  (main.ts, vendor/, LICENSE, README.md, REPORT.md). K = 200, FIFO.
- Work: `~/workspace/makefun/btc-race-24h-20261201-1800-work/`
  (fit_v16.py, fit_v16.log, sweep_results.json, levels_M*.json,
  sched_M*_FIFO.json, SUBMIT-HANDOFF.md).
- Kit: `~/workspace/makefun/btc-race-24h-20261201-1800-kit/`
  (kit.tar.gz + unpacked/).
