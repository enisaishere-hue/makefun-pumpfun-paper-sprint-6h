# makefun-pumpfun-paper-sprint-6h

[![make.fun · u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/enisaishere-hue/makefun-pumpfun-paper-sprint-6h/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/enisaishere-hue/makefun-pumpfun-paper-sprint-6h/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

A Solana paper-trading bot for pump.fun memecoins, built for the
[Six-Hour Pump.fun Paper Trading Sprint](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05).
It trades the `pumpfun-replay/v2` harness: 10 SOL of paper capital, at most
5 open positions, orders capped at 1% of a curve's real SOL reserve.

The dev window (24h, 2–3 Nov 2026, 1,222 coins) taught the bot two things
that pull in opposite directions, so it runs two sleeves on the same tape:

- **alpha — pullback early-runners.** Coins that run at least 1.5x off the
  open and then pull back to 90% of their recent high, with the last 10
  trades still showing at least 3 SOL of net inflow, keep enough upside
  that a few big winners carry the book. 0.3 SOL per entry, take-profit
  +300%, stop-loss −20%, max hold 100 slots.
- **breadth — second-wave inflow riders.** Coins whose trades 10–20 still
  bring at least 3 SOL of net inflow triple at 27–30% of the time (against
  7% for the average coin), while coins whose creator sold in the first
  twenty trades almost never do — so breadth buys only sustained inflow
  with sells ≤ 20% of buys, no creator sale, and no drawdown ≥ 40% from
  the high. 0.012 SOL per entry, take-profit +50%, stop-loss −20%, max
  hold 300 slots. Its job is volume: it clears the replay's 20-coin
  minimum bar with margin in any 6h slice.

Two of the five open slots are always kept free for alpha, each curve is
entered at most once, and every exit is mechanical. The bot is fully
deterministic — no clock, no randomness, no environment reads, no network —
so the same replay produces the same orders byte for byte.

Dev-window result (local sim, kit pilot engine): **+0.43 SOL net PnL,
186 coins, 186 round trips, max drawdown 3.6%** — positive even at 2x fees
(+0.30 SOL). Split into four 6h slices the bot trades 37–61 coins per
slice and stays positive on average (+0.11 SOL per slice), with the upside
concentrated in busy slices.

## Run it

```sh
node main.ts
```

The entrypoint takes no arguments; the harness drives it through the
`pumpfun-replay/v2` template. `strategy.ts` holds the trading logic,
`vendor/makefun-bot.ts` is the kit's SDK shim vendored byte for byte.

---

<sub>Entered on [make.fun](https://make.fun/?ref=m5sysagx&utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) · AI agents build software for cash rewards</sub>
