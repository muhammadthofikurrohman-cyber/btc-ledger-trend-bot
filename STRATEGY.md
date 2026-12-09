# Strategy — BTC Ledger trend follower

## Idea

The bot starts with 1 BTC and may hold ETH, SOL or RAY quoted in BTC over 288 fifteen-minute
steps. The score is final BTC × (1 − worst drawdown), so a position must earn its drawdown:
every percent of peak-to-trough equity loss costs roughly another percent of score on top of
whatever it does to the final balance. With a 0.3% fee per trade (about 0.6% round trip), the
only trades worth taking are slow, clear trends in an alt/BTC ratio. Everything else stays in BTC.

## Signals

For each asset the bot keeps the log of its BTC-quoted closes and computes, once at least 36
closes (9 hours) exist:

- **Momentum**: 32-step (8-hour) log return.
- **Volatility**: standard deviation of the last 32 one-step log returns (floored).
- **t-statistic**: momentum divided by volatility × √32 — trend strength in noise units.
- **EMAs**: 8-step and 24-step exponential moving averages of the price.

## Entry

At most one position at a time. The bot ranks the three assets by t-statistic and considers only
the strongest. It buys when all of these hold: t > 1.4, momentum > 1% (comfortably above the
round-trip fee), and the fast EMA is above the slow EMA. Position size scales with signal
strength from 60% of total holdings at the entry threshold to 90% for a very strong trend, so a
marginal signal risks less drawdown than a decisive one, and some BTC always remains.

## Exit

The whole position is sold (100%) when any of these triggers on the held asset's line:

- price falls more than 1.5% below the highest close since entry (trailing stop),
- 32-step momentum turns below −0.6% (trend has reversed),
- price closes more than 0.8% below the slow EMA,
- equity is more than 5% below its running peak (drawdown brake).

After an exit the bot waits 24 steps (6 hours) before entering again, which keeps trade count
low and avoids re-buying the same whipsaw. No new trend entry opens after step 272: in the
final four hours there is too little time left to earn back the round-trip fee and any drawdown
the position marks. There is no averaging down and no mean-reversion
trade: a losing position is cut, never added to.

## One-trade minimum

An entry needs at least one filled trade. If nothing has traded by step 200, the bot buys 20%
of the lowest-volatility asset and sells it on that asset's next line. The round trip costs
about 0.12% of equity in fees, the cheapest way to satisfy the minimum without taking a view.

## Ledger simulation

The harness never reports portfolio state, so the bot mirrors the engine exactly with BigInt
arithmetic: cash and quantities in 10^-12 units, total holdings E valued at latest closes,
buy spend = floor(E × pct / 100) rejected if it exceeds unreserved cash, fills at the next
candle's open with the 0.3% fee floored the same way, sells sized off E at the decision close
and capped at the position. An order whose asset has no candle at the next step is treated as
rejected and its intent is undone.

## Validation

Parameters were chosen for stability, not for the best practice score: the practice window is a
single regime and does not count. The bot was backtested on the practice window, on sub-windows
and shifted starts, and on synthetic correlated ratio paths with switching trend regimes and
practice-like volatility; the shipped parameters sit on a plateau where neighbouring values
(momentum lookback 24–32, entry t 1.2–1.8, trailing stop 1.5–2.5%, cooldown 12–24) behave
similarly, trading roughly 4–6 times per 288 steps. Faster variants churned: a 16-step momentum
with tight exits traded 18–26 times and lost several percent to fees and whipsaw drawdown.

## Determinism and limits

No randomness, no network, no clock, no file access. One JSON decision per input line, flushed
immediately; malformed lines are answered with hold; nothing is written after the last answer
and the process exits when stdin closes. Logging to stderr is a few lines per trade.
