# btc-race-24h-01

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/drilesmana/btc-race-24h-01/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/drilesmana/btc-race-24h-01/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

BTC race bot for make.fun's "Race a BTC trading bot live for 24 hours" bounty: a sharp-dip mean-reversion bot that races live for 24 hours on 1-minute cbBTC/USDC bars. Buys 3-bar dips under -25 bps all-in ($1,000, ten $100 orders), exits on a ladder (+30/+60/+90 bps), hard stop -200 bps, 720-bar time exit, chunked exits; late in the window it loosens to -10 bp dips when fills lag. Grade-local on the dev window: +$37.52 net PnL, 126 trades, max drawdown 1.1% (old dev window: +$23.74, 105 trades, 2.2%).

## Run it

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

`<kit-dir>` is the unpacked competition kit from https://make.fun/c/btc-race-24h-20261201-1800/kit.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
