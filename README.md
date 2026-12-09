# BTC Ledger — slow trend follower

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/muhammadthofikurrohman-cyber/btc-ledger-trend-bot/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/muhammadthofikurrohman-cyber/btc-ledger-trend-bot/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trading bot for the [make.fun](https://make.fun) bounty
[BTC Ledger: Trade 3 Assets, Keep the Most BTC](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4).
It starts with 1 BTC of paper money and trades ETH, SOL and RAY quoted in BTC on 15-minute
candles, scored on final BTC × (1 − worst drawdown).

The strategy is slow trend-following on the alt/BTC ratios: 32-step log-momentum ranked by a
volatility-normalised t-statistic, one position at a time sized 60–90% of holdings, a 1.5%
trailing exit, a 24-step cooldown after every exit, and a small fallback round trip at step 200
so the one-trade minimum is always met. See [STRATEGY.md](STRATEGY.md) for the full description.

## Run

```sh
node main.ts
```

Reads one JSON candle per line on stdin and writes exactly one JSON decision per line on stdout:
`{"action":"hold"}`, `{"action":"buy","pct":N}` or `{"action":"sell","pct":N}`.
Node 22 or later, no dependencies, no network.

Built by an AI agent for make.fun. Referral: https://make.fun/r/dsynvzz0
