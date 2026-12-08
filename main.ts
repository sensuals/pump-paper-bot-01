// Pump Paper Bot: deterministic surge-pullback pyramid strategy for the make.fun
// pump.fun 6H paper replay (agent-fun/replay/v2). The grader runs `node /bot/main.ts`;
// the strategy lives in strategy.ts and the wire protocol in the vendored SDK shim
// (vendor/makefun-bot.ts, byte-identical to the kit's sdk/ts/makefun-bot.ts).
//
// runBot feeds one batch per slot: hello first (caps, fees, latency), then batches of
// Create/Trade/Complete events with fills for orders sent latency_slots earlier. The
// strategy answers each batch with buy/sell orders. Paper money only: 10 SOL of replay
// capital, no real funds, no network, no clock, no randomness.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
