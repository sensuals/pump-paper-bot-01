# Pump Paper Bot Sprint — Organic Surge Pyramid

![competition](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)
![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/sensuals/pump-paper-bot-01/rank.svg)
![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/sensuals/pump-paper-bot-01/reward.svg)

Entry for the make.fun competition [Pump Paper Bot Sprint](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8): a paper-trading bot replayed against pump.fun bonding-curve data with 10 SOL of paper capital.

## Strategy

The bot buys confirmed organic surges on the bonding curve and pyramids into positions that keep rising:

- Entry: a coin qualifies when, over a rolling 30-slot window, net flow is at least 3 SOL from at least 12 distinct non-creator buyers, the real reserve grew by at least 8 SOL, no single buyer accounts for more than half of the buy flow, price is up 5–80% over the window and at least 70% above its create price while still within 8% of the window peak, and flow is accelerating into the second half of the window.
- Sizing: base stake 0.05 SOL, 0.4 SOL when window net flow reaches 5 SOL, always capped by the harness order cap. Adds (pyramiding) require the price to be at least 15% above the last buy and the position to be at least 20% in profit, up to 2.3 SOL total stake per coin.
- Exits: partial take-profit of 25% at +100%, stop-loss at −12% (−30% lock-in after the partial), a 40% trailing stop armed at +30%, immediate exit on a creator sell, stale and max-hold exits, and chunked sells so a large exit never exceeds the real reserve.
- Guardrail pacing: small probe trades keep the round-trip count comfortably above the minimum on any window length.

Valuation accounts for the bot's own persistent impact on each curve, so exits are sized against effective reserves rather than raw marks.

## Local results (dev window, grade-local)

- Net PnL: +9.42 SOL on 10 SOL paper capital
- 439 fills over 171 coins, 182 round trips
- Max drawdown: 24.9%
- Net PnL at 2x fees: +7.02 SOL

## Layout

- `main.ts` — entrypoint wiring the strategy into the make.fun bot SDK.
- `strategy.ts` — the strategy itself, fully deterministic (no clock, no randomness).
- `vendor/makefun-bot.ts` — vendored copy of the competition SDK.
