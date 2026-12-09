// Dual-sleeve paper bot for agent-fun/replay/v2 (pump.fun bonding curves).
//
// Sleeve one is surge continuation: a coin that takes in at least 3 SOL of net buy flow
// inside 30 slots from at least twelve distinct non-creator wallets, with the real reserve
// up at least 8 SOL across that window, the price up 5-80% and at least 70% above its
// create price, still within 8% of the window peak, the flow accelerating, and an early
// bundle of clustered buyers in its first five slots, tends to keep running often enough
// to pay. The bot buys that confirmation near the peak, banks half the position at +100%,
// locks the rest at +80% over its remaining cost once the reserve has actually drained
// 25% from its held peak or short flow turns negative (a plain price dip after banking
// does not end a runner), trails the remainder 25% under its best value, and pyramids
// only into profitable positions (price 15.5% above the last buy, value at least 20%
// above cost), each add sized by the 1%-of-reserve order cap so stake grows with the
// curve. Sleeve two is flush absorption: a coin whose price fell at least 50% from a
// 200-slot peak with at least 10 SOL of peak reserve, then reclaimed 20% off its trough
// on fresh net buying, is bought for the second leg, with faster 5% pyramid steps, a
// +150% first take-profit, and its own trail. Losers are cut at -12%, on a creator sell,
// on staleness, or at a 2000-slot hold cap, and a coin is not re-entered for 1600 slots
// after an exit. Revision: a position still at or under cost+5% after 300 slots is
// time-stopped (stagnant capital is recycled instead of drifting), and the staleness
// window is 300 slots, which lifted block-resample robustness without giving up net.
//
// Determinism: a pure function of the batches fed in. No clock, no randomness, no I/O. Time
// is slots and event timestamps from the data itself. The hello caps bound every reply: at
// most max_open_positions committed positions, buys on one mint in one batch share the
// max_order_bps_of_real_reserve size cap, at most max_orders_per_batch orders per reply.
// Orders fill latency_slots (2) after their decision batch, so decisions use reserves that
// are 2 slots stale at fill time; buy slippage is moderate, sell slippage is wide because
// exits must land. A light probe sleeve paces round trips toward the 20-coin minimum bar
// only when the main triggers are projected to miss it.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  // --- surge entry ---
  minAge: number;
  minReserve: number;
  maxReserve: number;
  window: number;
  minNetFlow: number;
  minBuyers: number;
  /** Price rise across the window, bps window. */
  minUpBps: number;
  maxUpBps: number;
  /** Price must be within this many bps of the window peak price. */
  nearPeakBps: number;
  /** Require second-half flow >= first-half flow. */
  requireAccel: boolean;
  /** Accel check allows second-half flow this far (bps) below first-half. */
  accelTolBps: number;
  /** Oldest age (slots since create) for a surge entry. */
  maxAge: number;
  /** Real reserve growth across the window (lamports) at least this. */
  minRqGrowth: number;
  /** Largest single buyer share of window buy flow, bps, at most (organic breadth). */
  maxBuyerShareBps: number;
  /** Stake (lamports) when window net flow reaches strongFlow; base stake otherwise. */
  stakeStrong: number;
  strongFlow: number;
  /** Stake strong also when window reserve growth reaches this (0 = off). */
  strongRqGrowth: number;
  /** Second stake tier for very large reserve growth. */
  stakeStrong2: number;
  strongRqGrowth2: number;
  /** Skip surge entries where the creator's window buys exceed this share (bps) of buy flow. */
  maxDevShareBps: number;
  /** Re-enter coins that previously exited in profit at strong stake. */
  reentryStrong: boolean;
  /** Exit when real reserve falls this far (bps) under its peak while held. */
  drainExitBps: number;
  /** Launch mode: enter fresh coins whose early flow is whale-led and organic. */
  launchEnabled: boolean;
  launchMaxAge: number;
  launchMinRq: number;
  launchMinWhale: number;
  launchMinBuyers: number;
  launchStake: number;
  /** Mature mode: older coins already up from create, still flowing. */
  matureEnabled: boolean;
  matureMinAge: number;
  matureMinFlow: number;
  matureMinBuyers: number;
  matureMinRq: number;
  matureMaxRq: number;
  matureMinRunupBps: number;
  matureStake: number;
  matureMaxAdds: number;
  matureAddLamports: number;
  matureTp1Bps: number;
  matureTp1PartBps: number;
  matureSlAfterTp1Bps: number;
  matureTrailArmBps: number;
  matureTrailBps: number;
  matureMaxHold: number;
  matureAddStepBps: number;
  matureAddDelay: number;
  matureAddMinProfitBps: number;
  matureMaxStake: number;
  /** Suppress the trailing exit while real reserve is at least this (0 = off). */
  gradHoldRq: number;
  // --- pullback entry ---
  pullbackEnabled: boolean;
  pbWindow: number;
  pbMinPeakReserve: number;
  pbMinDipBps: number;
  pbMaxDipBps: number;
  // --- sizing / pyramid ---
  stake: number;
  minBuy: number;
  maxAdds: number;
  addStepBps: number;
  addDelay: number;
  addFlowWindow: number;
  /** An add needs net flow over addFlowWindow at least this (lamports). */
  addFlowMin: number;
  /** No adds while real reserve is above this (0 = off). */
  addMaxRq: number;
  maxStakePerCoin: number;
  buySlippageBps: number;
  /** Total stake per coin at most this share (bps) of the coin's current real reserve. */
  stakeShareBps: number;
  /** An add needs position value at least this far above cost (bps). */
  addMinProfitBps: number;
  /** A single sell aims to take at most this share (bps) of the real reserve; larger exits chunk. */
  sellShareBps: number;
  // --- exits ---
  tp1Bps: number;
  tp1PartBps: number;
  slBps: number;
  /** After tp1, exit when value falls to cost*(1 - slAfterTp1Bps/10000); negative locks profit. */
  slAfterTp1Bps: number;
  trailArmBps: number;
  trailBps: number;
  exitOnDevSell: boolean;
  /** Exit when net flow over exitFlowWindow slots falls to this (lamports, negative). */
  exitFlowMin: number;
  exitFlowWindow: number;
  /** Exit when a single non-creator sell of at least this lands while held (0 = off). */
  bigSellLamports: number;
  /** Big-sell exit only while position value is below cost*(1+this/10000). */
  bigSellMaxProfitBps: number;
  /** Second, slower surge trigger on a longer window. */
  surge2Enabled: boolean;
  surge2Window: number;
  surge2MinFlow: number;
  surge2MinBuyers: number;
  surge2MinRqGrowth: number;
  /** Surge entry price vs create price bounds (bps). */
  surgeMinRunupBps: number;
  surgeMaxRunupBps: number;
  /** Clean-launch mode: fresh coins with broad early buying and little creator share. */
  cleanEnabled: boolean;
  cleanMaxAge: number;
  cleanMinRq: number;
  cleanMinBuyers: number;
  cleanMinWhale: number;
  cleanMaxDevShareBps: number;
  cleanMinRunupBps: number;
  cleanStake: number;
  cleanTp1Bps: number;
  cleanTp1PartBps: number;
  cleanSlBps: number;
  cleanTrailArmBps: number;
  cleanTrailBps: number;
  cleanMaxHold: number;
  cleanMaxAdds: number;
  /** Flush-absorption mode: bundle pump flushed, organic buyers absorbing the dip. */
  flushEnabled: boolean;
  flushWindow: number;
  flushMinPeakRq: number;
  flushMinDipBps: number;
  flushMinReclaimBps: number;
  flushMinFlow: number;
  flushFlowWindow: number;
  flushMinBuyers: number;
  flushMinRq: number;
  flushStake: number;
  flushAddStepBps: number;
  flushAddMinProfitBps: number;
  flushAddDelay: number;
  flushTp1Bps: number;
  flushTp1PartBps: number;
  flushTrailBps: number;
  flushTrailArmBps: number;
  flushSlBps: number;
  flushStakeStrong: number;
  flushStrongFlow: number;
  /** CPPI-style stake scaling by realized PnL. */
  cppiEnabled: boolean;
  cppiGainBps: number;
  cppiMinBps: number;
  cppiMaxBps: number;
  /** Rank entry candidates by reserve growth instead of net flow. */
  sortByRqGrowth: boolean;
  // --- bundle-history (early clustered buys) ---
  /** Age window (slots) defining the early bundle buyer set. */
  bundleWindow: number;
  /** Bundle = at least this many distinct early non-creator buyers... */
  bundleMinBuyers: number;
  /** ...spending at least this much SOL (lamports) inside the bundle window. */
  bundleMinSol: number;
  /** Surge entries on bundled coins use the strong stake. */
  surgeBundleBoost: boolean;
  /** Surge entries only on bundled coins. */
  surgeRequireBundle: boolean;
  /** Flush: skip when the peak price is at least this far above the create price (bps, 0 = off). */
  flushMaxPeakMultBps: number;
  /** Flush: skip when the peak happened later than this age in slots (0 = off). */
  flushPeakMaxAge: number;
  /** Flush: skip when entry reserve exceeds this (lamports, 0 = off). */
  flushMaxRq: number;
  /** Flush: skip when early-bundle wallets made at least this share (bps) of peak-to-now sell SOL. */
  flushMaxFlushByEBps: number;
  /** Flush: require at least this many distinct non-bundle buyers since the trough (0 = off). */
  flushMinNewBuyers: number;
  /** Flush: require new-buyer buy SOL since the trough at least this (lamports, 0 = off). */
  flushMinNewBuySol: number;
  /** First pyramid add uses this smaller step (bps). */
  firstAddStepBps: number;
  /** Deep adds: once position profit reaches this (bps, 0 = off), adds use deepAddStepBps
   *  and the deep stake caps instead of the normal ones. */
  deepAddMinProfitBps: number;
  deepAddStepBps: number;
  /** Deep-add stake cap (lamports, 0 = maxStakePerCoin). */
  deepMaxStake: number;
  /** Deep-add stake share cap (bps of reserve, 0 = stakeShareBps). */
  deepStakeShareBps: number;
  /** Reserve-gated adds: when real reserve grew at least rqAddGrowthBps since the last buy
   *  and 10-slot net flow is at least rqAddFlowMin, the price step requirement becomes
   *  rqAddStepBps (-1 = off). */
  rqAddStepBps: number;
  rqAddGrowthBps: number;
  rqAddFlowMin: number;
  /** Trail width after tp1 (bps, 0 = trailBps). */
  postTp1TrailBps: number;
  /** The post-tp1 lock only fires when reserve is at least this far (bps) under its held
   *  peak or 30-slot net flow is negative (0 = lock always fires). */
  lockGateRqDropBps: number;
  /** Creator-sell exit only when the creator sell was at least this share (bps) of reserve
   *  or the position is at most devSellWeakProfitBps above cost (0 = any creator sell). */
  devSellMinRqBps: number;
  devSellWeakProfitBps: number;
  /** Second take-profit: sell tp2PartBps at value >= cost*(1+tp2Bps) after tp1 (0 = off). */
  tp2Bps: number;
  tp2PartBps: number;
  /** When free position slots are at most this, surge entries need strong flow (0 = off). */
  strongOnlySlotsLE: number;
  /** Re-enter a coin only when its previous exit was profitable (or took tp1). */
  reentryProfitOnly: boolean;
  /** Guardrail probes only on bundle-history coins. */
  probeBundleOnly: boolean;
  /** Non-strong surge entries stake this share (bps) of the base stake (10000 = full). */
  marginalStakeBps: number;
  /** Pause new surge entries while realized PnL sits at least this far (lamports) under
   *  its peak (0 = off). Flush entries continue. */
  ddPauseLamports: number;
  /** Time-stop: exit a non-probe position held at least this many slots whose value is at
   *  most cost*(1+timeStopMaxProfitBps) (0 = off). Cuts positions that never got going
   *  instead of letting them drift across regime boundaries. */
  timeStopSlots: number;
  timeStopMaxProfitBps: number;
  /** Time-stop applies only to surge-mode positions (flush reclaims run slower). */
  timeStopSurgeOnly: boolean;
  /** Flush-mode time-stop override: slots (0 = use timeStopSlots) and profit cap bps
   *  (-1 = use timeStopMaxProfitBps). Flush reclaims can be given a longer leash than
   *  marginal surge holds, or a tighter one, independently. */
  timeStopFlushSlots: number;
  timeStopFlushMaxProfitBps: number;
  /** Probe stake scale (bps) applied while the market regime is weak (aggregate flow
   *  below regimeFlowMin over regimeWindow). 10000 = unchanged. Probes bleed in
   *  low-flow segments; this trims their size there without touching surge stakes. */
  probeRegimeStakeBps: number;
  /** Reserve time-stop: exit when held at least this many slots and the real reserve is
   *  below the reserve at entry (0 = off). */
  rqTimeStopSlots: number;
  /** Negative-flow exit gating: the exitFlowMin exit only fires at or after this age and
   *  while value is at most cost*(1+negFlowMaxProfitBps) (defaults: always, any profit). */
  negFlowMinAge: number;
  negFlowMaxProfitBps: number;
  /** Market-regime sizing: when aggregate net flow across all coins over the last
   *  regimeWindow slots is below regimeFlowMin (lamports), non-probe stakes scale by
   *  regimeStakeBps (regimeWindow 0 = off). A market signal, not realized PnL. */
  regimeWindow: number;
  regimeFlowMin: number;
  regimeStakeBps: number;
  /** Stake cap for flush-mode positions. */
  flushMaxStake: number;
  staleSlots: number;
  maxHold: number;
  sellSlippageBps: number;
  // --- re-entry ---
  maxEntriesPerCoin: number;
  reentryCooldown: number;
  // --- guardrail probes ---
  tripTarget: number;
  windowSeconds: number;
  probeStake: number;
  probeTpBps: number;
  probeSlBps: number;
  probeMaxHold: number;
  probeMinReserve: number;
  probeMinFlow: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 30,
  minReserve: 2_000_000_000,
  maxReserve: 40_000_000_000,
  window: 30,
  minNetFlow: 3_000_000_000,
  minBuyers: 12,
  minUpBps: 500,
  maxUpBps: 8_000,
  nearPeakBps: 800,
  requireAccel: true,
  accelTolBps: 0,
  maxAge: 100000,
  minRqGrowth: 8_000_000_000,
  maxBuyerShareBps: 5_000,
  stakeStrong: 400_000_000,
  strongFlow: 5_000_000_000,
  strongRqGrowth: 0,
  stakeStrong2: 400_000_000,
  strongRqGrowth2: 0,
  maxDevShareBps: 10_000,
  reentryStrong: false,
  drainExitBps: 10000,
  launchEnabled: false,
  launchMaxAge: 12,
  launchMinRq: 2_000_000_000,
  launchMinWhale: 2_000_000_000,
  launchMinBuyers: 3,
  launchStake: 150_000_000,
  matureEnabled: false,
  matureMinAge: 500,
  matureMinFlow: 750_000_000,
  matureMinBuyers: 5,
  matureMinRq: 2_000_000_000,
  matureMaxRq: 30_000_000_000,
  matureMinRunupBps: 5_000,
  matureStake: 100_000_000,
  matureMaxAdds: 10,
  matureAddLamports: 1_000_000_000,
  matureTp1Bps: 2_000,
  matureTp1PartBps: 7_000,
  matureSlAfterTp1Bps: -1_000,
  matureTrailArmBps: 3_000,
  matureTrailBps: 1_500,
  matureMaxHold: 3_000,
  matureAddStepBps: 500,
  matureAddDelay: 5,
  matureAddMinProfitBps: 1_000,
  matureMaxStake: 1_500_000_000,
  gradHoldRq: 0,
  pullbackEnabled: false,
  pbWindow: 300,
  pbMinPeakReserve: 3_000_000_000,
  pbMinDipBps: 2_000,
  pbMaxDipBps: 4_500,
  stake: 50_000_000,
  minBuy: 10_000_000,
  maxAdds: 10,
  addStepBps: 1_550,
  addDelay: 4,
  addFlowWindow: 10,
  addFlowMin: 500_000_000,
  addMaxRq: 0,
  maxStakePerCoin: 2_200_000_000,
  buySlippageBps: 2_000,
  stakeShareBps: 800,
  addMinProfitBps: 2_000,
  sellShareBps: 9_000,
  tp1Bps: 10_000,
  tp1PartBps: 4_500,
  slBps: 1_200,
  slAfterTp1Bps: -8_000,
  trailArmBps: 3_000,
  trailBps: 4_000,
  exitOnDevSell: true,
  exitFlowMin: -1_000_000_000_000,
  exitFlowWindow: 10,
  bigSellLamports: 0,
  bigSellMaxProfitBps: 3_000,
  surge2Enabled: false,
  surge2Window: 60,
  surge2MinFlow: 5_000_000_000,
  surge2MinBuyers: 15,
  surge2MinRqGrowth: 12_000_000_000,
  surgeMinRunupBps: 7_000,
  surgeMaxRunupBps: 1_000_000,
  cleanEnabled: false,
  cleanMaxAge: 8,
  cleanMinRq: 3_000_000_000,
  cleanMinBuyers: 6,
  cleanMinWhale: 1_500_000_000,
  cleanMaxDevShareBps: 2_000,
  cleanMinRunupBps: 3_000,
  cleanStake: 100_000_000,
  cleanTp1Bps: 5_000,
  cleanTp1PartBps: 5_000,
  cleanSlBps: 1_500,
  cleanTrailArmBps: 3_000,
  cleanTrailBps: 2_500,
  cleanMaxHold: 1_500,
  cleanMaxAdds: 4,
  flushEnabled: true,
  flushWindow: 200,
  flushMinPeakRq: 10_000_000_000,
  flushMinDipBps: 5_000,
  flushMinReclaimBps: 2_000,
  flushMinFlow: 2_000_000_000,
  flushFlowWindow: 20,
  flushMinBuyers: 5,
  flushMinRq: 4_000_000_000,
  flushStake: 350_000_000,
  flushAddStepBps: 500,
  flushAddMinProfitBps: 500,
  flushAddDelay: 3,
  flushTp1Bps: 15_000,
  flushTp1PartBps: 5_000,
  flushTrailBps: 4_000,
  flushTrailArmBps: 3_000,
  flushSlBps: 1_200,
  flushStakeStrong: 250_000_000,
  flushStrongFlow: 5_000_000_000,
  cppiEnabled: false,
  cppiGainBps: 500,
  cppiMinBps: 7_000,
  cppiMaxBps: 16_000,
  sortByRqGrowth: false,
  bundleWindow: 5,
  bundleMinBuyers: 4,
  bundleMinSol: 500_000_000,
  surgeBundleBoost: false,
  surgeRequireBundle: true,
  flushMaxPeakMultBps: 0,
  flushPeakMaxAge: 0,
  flushMaxRq: 0,
  flushMaxFlushByEBps: 10_000,
  flushMinNewBuyers: 0,
  flushMinNewBuySol: 0,
  firstAddStepBps: 500,
  deepAddMinProfitBps: 0,
  deepAddStepBps: 800,
  deepMaxStake: 0,
  deepStakeShareBps: 0,
  rqAddStepBps: -1,
  rqAddGrowthBps: 1_000,
  rqAddFlowMin: 1_000_000_000,
  postTp1TrailBps: 2000,
  lockGateRqDropBps: 2_500,
  devSellMinRqBps: 0,
  devSellWeakProfitBps: 3_000,
  tp2Bps: 0,
  tp2PartBps: 5_000,
  strongOnlySlotsLE: 0,
  reentryProfitOnly: false,
  probeBundleOnly: false,
  marginalStakeBps: 10_000,
  ddPauseLamports: 0,
  timeStopSlots: 265,
  timeStopMaxProfitBps: 400,
  timeStopSurgeOnly: false,
  timeStopFlushSlots: 0,
  timeStopFlushMaxProfitBps: -1,
  probeRegimeStakeBps: 10_000,
  rqTimeStopSlots: 0,
  negFlowMinAge: 0,
  negFlowMaxProfitBps: 1_000_000,
  regimeWindow: 0,
  regimeFlowMin: 0,
  regimeStakeBps: 10_000,
  flushMaxStake: 5_000_000_000,
  staleSlots: 300,
  maxHold: 1_400,
  sellSlippageBps: 10_000,
  maxEntriesPerCoin: 2,
  reentryCooldown: 1_600,
  tripTarget: 45,
  windowSeconds: 21_600,
  probeStake: 10_000_000,
  probeTpBps: 400,
  probeSlBps: 400,
  probeMaxHold: 300,
  probeMinReserve: 5_000_000_000,
  probeMinFlow: 1_000_000_000,
};

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface PriceMark {
  slot: number;
  vq: bigint;
  vt: bigint;
  rq: bigint;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  trades: number;
  lastTradeSlot: number;
  recent: Tick[];
  prices: PriceMark[];
  feeBps: bigint;
  complete: boolean;
  done: boolean;
  buysSent: number;
  spentSent: bigint;
  lastBuySlot: number;
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuyRq: bigint;
  devSellSol: bigint;
  entries: number;
  lastExitSlot: number;
  devSellAt: number;
  /** Largest single non-creator buy seen so far (lamports). */
  maxWhaleBuy: bigint;
  createVq: bigint;
  createVt: bigint;
  entryMode: number;
  wonBefore: boolean;
  bigSellAt: number;
  /** Distinct non-creator buyers within launchMaxAge slots of create. */
  earlyBuyers: Set<Pubkey>;
  /** Distinct non-creator buyers within bundleWindow slots of create, and their buy SOL. */
  bundleBuyers: Set<Pubkey>;
  bundleBuySol: bigint;
  /** Own persistent impact on the curve: net quote added and tokens taken by our fills. */
  offQ: bigint;
  offT: bigint;
}

interface Held {
  mode: number;
  openedSlot: number;
  best: bigint;
  tookTp1: boolean;
  tookTp2: boolean;
  probe: boolean;
  peakRq: bigint;
  /** Real reserve at the first buy fill (0 = unknown yet). */
  entryRq: bigint;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** Sell proceeds for `tokens` against reserves (vq, vt) after curve fees at feeBps. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint, feeBps: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * feeBps + BPS - 1n) / BPS;
}

/** price(vq,vt) >= price(vq0,vt0) * (10000+bps)/10000, bps may be negative. */
function priceAtLeastBps(vq: bigint, vt: bigint, vq0: bigint, vt0: bigint, bps: number): boolean {
  return vq * vt0 * BPS >= vq0 * vt * (BPS + BigInt(bps));
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>();
  const roundTripped = new Set<Pubkey>();
  const basis = new Map<Pubkey, { tokens: bigint; cost: bigint }>();
  let realized = 0n;
  let peakRealized = 0n;
  let firstTs = -1;
  let lastTs = -1;
  /** Per-batch aggregate net trade flow across every coin (market regime signal). */
  const aggFlow: { slot: number; net: bigint }[] = [];

  function aggFlowWindow(slot: number, w: number): bigint {
    let net = 0n;
    for (const a of aggFlow) if (a.slot > slot - w) net += a.net;
    return net;
  }

  function coinOf(mint: Pubkey, slot: number): Coin {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint, createSlot: slot, creator: '', trades: 0, lastTradeSlot: slot,
        recent: [], prices: [], feeBps: 125n, complete: false, done: false,
        buysSent: 0, spentSent: 0n, lastBuySlot: -1_000_000, lastBuyVq: 0n, lastBuyVt: 0n, lastBuyRq: 0n, devSellSol: 0n,
        entries: 0, lastExitSlot: -1_000_000, devSellAt: -1_000_000, maxWhaleBuy: 0n, createVq: 0n, createVt: 0n, entryMode: 0, wonBefore: false, bigSellAt: -1_000_000, earlyBuyers: new Set(), bundleBuyers: new Set(), bundleBuySol: 0n, offQ: 0n, offT: 0n,
      };
      coins.set(mint, c);
    }
    return c;
  }

  function windowFlow(c: Coin, slot: number, w: number): { net: bigint; buyers: number; first: bigint; second: bigint; maxShareBps: number; devShareBps: number } {
    let net = 0n;
    let first = 0n;
    let second = 0n;
    let buyTotal = 0n;
    const buyers = new Set<Pubkey>();
    const perBuyer = new Map<Pubkey, bigint>();
    const mid = slot - Math.floor(w / 2);
    for (const t of c.recent) {
      if (t.slot <= slot - w) continue;
      const v = t.isBuy ? t.sol : -t.sol;
      net += v;
      if (t.slot <= mid) first += v;
      else second += v;
      if (t.isBuy && t.user !== c.creator) {
        buyers.add(t.user);
        buyTotal += t.sol;
        perBuyer.set(t.user, (perBuyer.get(t.user) ?? 0n) + t.sol);
      }
    }
    let maxShareBps = 0;
    if (buyTotal > 0n) {
      for (const v of perBuyer.values()) {
        const share = Number((v * BPS) / buyTotal);
        if (share > maxShareBps) maxShareBps = share;
      }
    }
    let devBuy = 0n;
    let allBuy = 0n;
    for (const t of c.recent) {
      if (t.slot <= slot - w || !t.isBuy) continue;
      allBuy += t.sol;
      if (t.user === c.creator) devBuy += t.sol;
    }
    const devShareBps = allBuy > 0n ? Number((devBuy * BPS) / allBuy) : 0;
    return { net, buyers: buyers.size, first, second, maxShareBps, devShareBps };
  }

  function surgeQualifies(c: Coin, slot: number, vq: bigint, vt: bigint, reserve: bigint, w = P.window, minFlow = P.minNetFlow, minBuyers = P.minBuyers, minRqGrowth = P.minRqGrowth): boolean {
    if (slot - c.createSlot < P.minAge) return false;
    if (slot - c.createSlot > P.maxAge) return false;
    if (reserve < BigInt(P.minReserve) || reserve > BigInt(P.maxReserve)) return false;
    const f = windowFlow(c, slot, w);
    if (f.net < BigInt(minFlow)) return false;
    if (f.buyers < minBuyers) return false;
    // Window price marks: first mark in window and the peak mark in window.
    let firstMark: PriceMark | null = null;
    let peakMark: PriceMark | null = null;
    for (const m of c.prices) {
      if (m.slot <= slot - w) continue;
      if (firstMark === null) firstMark = m;
      if (peakMark === null || m.vq * peakMark.vt > peakMark.vq * m.vt) peakMark = m;
    }
    if (firstMark === null || peakMark === null) return false;
    if (reserve - firstMark.rq < BigInt(minRqGrowth)) return false;
    if (f.maxShareBps > P.maxBuyerShareBps) return false;
    if (f.devShareBps > P.maxDevShareBps) return false;
    if (c.createVq > 0n) {
      if (!priceAtLeastBps(vq, vt, c.createVq, c.createVt, P.surgeMinRunupBps)) return false;
      if (priceAtLeastBps(vq, vt, c.createVq, c.createVt, P.surgeMaxRunupBps)) return false;
    }
    if (!priceAtLeastBps(vq, vt, firstMark.vq, firstMark.vt, P.minUpBps)) return false;
    if (priceAtLeastBps(vq, vt, firstMark.vq, firstMark.vt, P.maxUpBps)) return false;
    if (!priceAtLeastBps(vq, vt, peakMark.vq, peakMark.vt, -P.nearPeakBps)) return false;
    if (P.requireAccel && f.second * BPS < (f.first > 0n ? f.first : 0n) * (BPS - BigInt(P.accelTolBps))) return false;
    return true;
  }

  /** Early clustered buying: enough distinct wallets spending enough SOL in the first slots. */
  function isBundled(c: Coin): boolean {
    return c.bundleBuyers.size >= P.bundleMinBuyers && c.bundleBuySol >= BigInt(P.bundleMinSol);
  }

  function pullbackQualifies(c: Coin, slot: number, vq: bigint, vt: bigint): boolean {
    if (!P.pullbackEnabled) return false;
    let peak: PriceMark | null = null;
    let count = 0;
    for (const m of c.prices) {
      if (m.slot <= slot - P.pbWindow) continue;
      count += 1;
      if (peak === null || m.vq * peak.vt > peak.vq * m.vt) peak = m;
    }
    if (peak === null || count < 10) return false;
    if (peak.slot === slot) return false;
    if (peak.rq < BigInt(P.pbMinPeakReserve)) return false;
    // Dip from peak inside [pbMinDipBps, pbMaxDipBps].
    if (priceAtLeastBps(vq, vt, peak.vq, peak.vt, -P.pbMinDipBps + 1)) return false;
    if (!priceAtLeastBps(vq, vt, peak.vq, peak.vt, -P.pbMaxDipBps)) return false;
    // Last few trades turning back to net buying, current trade a buy.
    const last = c.recent.slice(-6);
    if (last.length === 0) return false;
    let buys = 0;
    let net = 0n;
    for (const t of last) {
      if (t.isBuy) buys += 1;
      net += t.isBuy ? t.sol : -t.sol;
    }
    if (!last[last.length - 1]!.isBuy) return false;
    if (buys < 3 || net < 0n) return false;
    return true;
  }

  /** Reserves including our own persistent impact (the SDK curves carry raw chain reserves). */
  function effReserves(c: Coin, vq: bigint, vt: bigint): { vq: bigint; vt: bigint } {
    let evq = vq + c.offQ;
    let evt = vt - c.offT;
    if (evq < 1n) evq = 1n;
    if (evt < 1n) evt = 1n;
    return { vq: evq, vt: evt };
  }

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    const tx = state.txFeeLamports();
    const orders: OrderInput[] = [];
    let orderRoom = state.hello.caps.max_orders_per_batch;
    let free = state.freeCashLamports();
    let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
    const spentThisBatch = new Map<Pubkey, bigint>();

    const touched = new Set<Pubkey>();
    let batchNetFlow = 0n;
    for (const e of batch.events) {
      touched.add(e.mint);
      if (e.event === 'CreateEvent') {
        const c = coinOf(e.mint, e.slot);
        c.createSlot = e.slot;
        c.creator = e.creator;
        const ts = Number(e.timestamp);
        if (firstTs < 0) firstTs = ts;
        lastTs = ts;
      } else if (e.event === 'TradeEvent') {
        const c = coinOf(e.mint, e.slot);
        const sol = BigInt(e.quote_amount);
        batchNetFlow += e.is_buy ? sol : -sol;
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.feeBps = BigInt(e.fee_basis_points) + BigInt(e.creator_fee_basis_points);
        if (!e.is_buy && e.user === c.creator) { c.devSellAt = e.slot; c.devSellSol = sol; }
        if (e.is_buy && e.user !== c.creator) {
          if (sol > c.maxWhaleBuy) c.maxWhaleBuy = sol;
          if (e.slot - c.createSlot <= P.launchMaxAge) c.earlyBuyers.add(e.user);
          if (e.slot - c.createSlot <= P.bundleWindow) {
            c.bundleBuyers.add(e.user);
            c.bundleBuySol += sol;
          }
        }
        if (!e.is_buy && e.user !== c.creator && P.bigSellLamports > 0 && sol >= BigInt(P.bigSellLamports)) c.bigSellAt = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        if (c.recent.length > 600) c.recent.splice(0, c.recent.length - 600);
        if (c.createVq === 0n) {
          c.createVq = BigInt(e.virtual_quote_reserves);
          c.createVt = BigInt(e.virtual_token_reserves);
        }
        c.prices.push({
          slot: e.slot,
          vq: BigInt(e.virtual_quote_reserves),
          vt: BigInt(e.virtual_token_reserves),
          rq: BigInt(e.real_quote_reserves),
        });
        if (c.prices.length > 600) c.prices.splice(0, c.prices.length - 600);
        const ts = Number(e.timestamp);
        if (firstTs < 0) firstTs = ts;
        lastTs = ts;
      } else {
        coinOf(e.mint, e.slot).complete = true;
      }
    }
    aggFlow.push({ slot, net: batchNetFlow });
    if (aggFlow.length > 2000) aggFlow.splice(0, aggFlow.length - 2000);
    const regimeWeak = P.regimeWindow > 0 && aggFlowWindow(slot, P.regimeWindow) < BigInt(P.regimeFlowMin);
    for (const f of batch.fills) {
      if (f.status === 'filled' && !f.client_id.startsWith('_')) {
        const b = basis.get(f.mint) ?? { tokens: 0n, cost: 0n };
        if (f.side === 'buy') {
          b.tokens += BigInt(f.token_amount);
          b.cost += BigInt(f.quote_lamports) + BigInt(f.fee_lamports);
        } else if (b.tokens > 0n) {
          const sold = BigInt(f.token_amount);
          const costPart = (b.cost * sold) / b.tokens;
          realized += BigInt(f.quote_lamports) - BigInt(f.fee_lamports) - costPart;
          b.tokens -= sold;
          b.cost -= costPart;
          if (b.tokens <= 0n) { b.tokens = 0n; b.cost = 0n; }
        }
        basis.set(f.mint, b);
        const c = coinOf(f.mint, f.slot);
        if (f.side === 'buy') {
          c.offQ += BigInt(f.quote_lamports) - BigInt(f.fee_lamports);
          c.offT += BigInt(f.token_amount);
        } else {
          c.offQ -= BigInt(f.quote_lamports) + BigInt(f.fee_lamports);
          c.offT -= BigInt(f.token_amount);
        }
      }
      if (f.side === 'sell') {
        selling.delete(f.mint);
        if (f.status === 'filled' && !state.positions.has(f.mint)) {
          roundTripped.add(f.mint);
          held.delete(f.mint);
          const c = coins.get(f.mint);
          if (c !== undefined) {
            c.lastExitSlot = slot;
            c.buysSent = 0;
            c.spentSent = 0n;
            if (c.entries >= P.maxEntriesPerCoin) c.done = true;
          }
        }
      }
      if (f.side === 'buy' && f.status !== 'filled' && !state.positions.has(f.mint)) {
        const h = held.get(f.mint);
        if (h !== undefined && h.probe) held.delete(f.mint);
      }
      if (f.side === 'buy' && f.status === 'filled' && !held.has(f.mint)) {
        held.set(f.mint, { mode: coins.get(f.mint)?.entryMode ?? 0, openedSlot: f.slot, best: 0n, tookTp1: false, tookTp2: false, probe: false, peakRq: 0n, entryRq: 0n });
      }
    }

    if (realized > peakRealized) peakRealized = realized;
    const ddPaused = P.ddPauseLamports > 0 && realized <= peakRealized - BigInt(P.ddPauseLamports);
    const elapsed = firstTs >= 0 && lastTs >= firstTs ? lastTs - firstTs : 0;
    const paceTarget = Math.floor((P.tripTarget * elapsed) / Math.max(1, P.windowSeconds));
    const behindPace = roundTripped.size + 8 < paceTarget;

    const tryBuy = (c: Coin, target: bigint, probe: boolean): boolean => {
      if (orderRoom <= 0 || slotsFree <= 0) return false;
      const cap = state.maxBuyLamports(c.mint);
      const already = spentThisBatch.get(c.mint) ?? 0n;
      const room = cap - already;
      if (room <= 0n) return false;
      let scaled = target;
      if (P.cppiEnabled && !probe) {
        let mult = 10_000 + Number((realized * BigInt(P.cppiGainBps)) / 1_000_000_000n);
        if (mult < P.cppiMinBps) mult = P.cppiMinBps;
        if (mult > P.cppiMaxBps) mult = P.cppiMaxBps;
        scaled = (target * BigInt(mult)) / BPS;
      }
      if (regimeWeak && !probe) scaled = (scaled * BigInt(P.regimeStakeBps)) / BPS;
      const amount = scaled < room ? scaled : room;
      if (amount < BigInt(P.minBuy)) return false;
      if (free < amount + tx) return false;
      orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
      spentThisBatch.set(c.mint, already + amount);
      free -= amount + tx;
      orderRoom -= 1;
      if (!state.positions.has(c.mint) && !held.has(c.mint)) slotsFree -= 1;
      if (c.buysSent === 0) c.entries += 1;
      c.buysSent += 1;
      c.spentSent += amount;
      c.lastBuySlot = slot;
      const curve = state.curves.get(c.mint);
      if (curve !== undefined) {
        c.lastBuyVq = curve.virtual_quote_reserves;
        c.lastBuyVt = curve.virtual_token_reserves;
        c.lastBuyRq = curve.real_quote_reserves;
      }
      if (probe && !held.has(c.mint)) held.set(c.mint, { mode: 0, openedSlot: slot, best: 0n, tookTp1: false, tookTp2: false, probe: true, peakRq: 0n, entryRq: 0n });
      return true;
    };

    const trySell = (mint: Pubkey, tokens: bigint): boolean => {
      if (orderRoom <= 0 || tokens <= 0n) return false;
      // A sell whose quote exceeds the real reserve is rejected outright, so chunk large
      // exits: sell at most the tokens whose quote fits sellShareBps of the reserve, and
      // let the exit logic re-fire next batch for the rest.
      const curve = state.curves.get(mint);
      let amount = tokens;
      if (curve !== undefined) {
        const cc = coins.get(mint);
        const effS = cc !== undefined ? effReserves(cc, curve.virtual_quote_reserves, curve.virtual_token_reserves) : { vq: curve.virtual_quote_reserves, vt: curve.virtual_token_reserves };
        const vq = effS.vq;
        const vt = effS.vt;
        const rq = curve.real_quote_reserves + (cc?.offQ ?? 0n);
        const qMax = (rq * BigInt(P.sellShareBps)) / BPS;
        if (vq > qMax && qMax > 0n) {
          const tMax = (qMax * vt) / (vq - qMax);
          if (tMax > 0n && tMax < amount) amount = tMax;
        }
      }
      if (amount <= 0n) return false;
      orders.push({ side: 'sell', mint, token_amount: amount, max_slippage_bps: P.sellSlippageBps });
      orderRoom -= 1;
      selling.add(mint);
      return true;
    };

    // --- exits ---
    for (const [mint, pos] of state.positions) {
      if (selling.has(mint)) continue;
      const c = coins.get(mint);
      const curve = state.curves.get(mint);
      if (c === undefined || curve === undefined || curve.complete) continue;
      const h = held.get(mint) ?? { mode: c.entryMode, openedSlot: slot, best: 0n, tookTp1: false, tookTp2: false, probe: false, peakRq: 0n, entryRq: 0n };
      held.set(mint, h);
      if (h.entryRq === 0n) h.entryRq = curve.real_quote_reserves;
      if (curve.real_quote_reserves > h.peakRq) h.peakRq = curve.real_quote_reserves;
      const eff = effReserves(c, curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const value = sellValue(pos.token_amount, eff.vq, eff.vt, c.feeBps) - tx;
      if (value > h.best) h.best = value;
      const cost = pos.cost_lamports;
      const age = slot - h.openedSlot;
      let exitAll = false;
      let sellTokens = 0n;
      if (h.probe) {
        if (value * BPS >= cost * (BPS + BigInt(P.probeTpBps))) exitAll = true;
        else if (value * BPS <= cost * (BPS - BigInt(P.probeSlBps))) exitAll = true;
        else if (age >= P.probeMaxHold) exitAll = true;
      } else {
        const m = h.mode === 1;
        const cl = h.mode === 2;
        const fl = h.mode === 3;
        const tp1 = fl ? P.flushTp1Bps : cl ? P.cleanTp1Bps : m ? P.matureTp1Bps : P.tp1Bps;
        const tp1Part = fl ? P.flushTp1PartBps : cl ? P.cleanTp1PartBps : m ? P.matureTp1PartBps : P.tp1PartBps;
        const slAfter = cl ? P.slAfterTp1Bps : m ? P.matureSlAfterTp1Bps : P.slAfterTp1Bps;
        const tArm = fl ? P.flushTrailArmBps : cl ? P.cleanTrailArmBps : m ? P.matureTrailArmBps : P.trailArmBps;
        const tBps = h.tookTp1 && P.postTp1TrailBps > 0 && !fl && !cl && !m ? P.postTp1TrailBps : fl ? P.flushTrailBps : cl ? P.cleanTrailBps : m ? P.matureTrailBps : P.trailBps;
        const mHold = cl ? P.cleanMaxHold : m ? P.matureMaxHold : P.maxHold;
        if (!h.tookTp1 && value * BPS >= cost * (BPS + BigInt(tp1))) {
          sellTokens = (pos.token_amount * BigInt(tp1Part)) / BPS;
          h.tookTp1 = true;
          h.best = 0n;
        } else if (h.tookTp1 && !h.tookTp2 && P.tp2Bps > 0 && !fl && !cl && !m && value * BPS >= cost * (BPS + BigInt(P.tp2Bps))) {
          sellTokens = (pos.token_amount * BigInt(P.tp2PartBps)) / BPS;
          h.tookTp2 = true;
          h.best = 0n;
        } else {
          let slNow = h.tookTp1 ? slAfter : fl ? P.flushSlBps : cl ? P.cleanSlBps : P.slBps;
          if (h.tookTp1 && P.lockGateRqDropBps > 0 && !fl && !cl && !m) {
            const rqDropped = h.peakRq > 0n && curve.real_quote_reserves * BPS <= h.peakRq * (BPS - BigInt(P.lockGateRqDropBps));
            const flowNeg = windowFlow(c, slot, 30).net < 0n;
            if (!rqDropped && !flowNeg) slNow = P.slBps;
          }
          const devSellBig = P.devSellMinRqBps <= 0 || c.devSellSol * BPS >= curve.real_quote_reserves * BigInt(P.devSellMinRqBps) || value * BPS <= cost * (BPS + BigInt(P.devSellWeakProfitBps));
          const gradHold = P.gradHoldRq > 0 && curve.real_quote_reserves >= BigInt(P.gradHoldRq);
          if (value * BPS <= cost * (BPS - BigInt(slNow))) exitAll = true;
          else if (!gradHold && h.best * BPS >= cost * (BPS + BigInt(tArm)) && value * BPS <= h.best * (BPS - BigInt(tBps))) exitAll = true;
          else if (P.exitOnDevSell && c.devSellAt >= h.openedSlot && devSellBig) exitAll = true;
          else if (P.bigSellLamports > 0 && c.bigSellAt >= h.openedSlot && value * BPS <= cost * (BPS + BigInt(P.bigSellMaxProfitBps))) exitAll = true;
          else if (age >= P.negFlowMinAge && value * BPS <= cost * (BPS + BigInt(P.negFlowMaxProfitBps)) && windowFlow(c, slot, P.exitFlowWindow).net <= BigInt(P.exitFlowMin)) exitAll = true;
          else if (P.timeStopSlots > 0 && (!P.timeStopSurgeOnly || h.mode === 0) && age >= (fl && P.timeStopFlushSlots > 0 ? P.timeStopFlushSlots : P.timeStopSlots) && value * BPS <= cost * (BPS + BigInt(fl && P.timeStopFlushMaxProfitBps >= 0 ? P.timeStopFlushMaxProfitBps : P.timeStopMaxProfitBps))) exitAll = true;
          else if (P.rqTimeStopSlots > 0 && age >= P.rqTimeStopSlots && h.entryRq > 0n && curve.real_quote_reserves < h.entryRq) exitAll = true;
          else if (h.peakRq > 0n && curve.real_quote_reserves * BPS <= h.peakRq * (BPS - BigInt(P.drainExitBps))) exitAll = true;
          else if (slot - c.lastTradeSlot >= P.staleSlots) exitAll = true;
          else if (age >= mHold) exitAll = true;
        }
      }
      if (exitAll) {
        if (value > cost || h.tookTp1) c.wonBefore = true;
        if (trySell(mint, pos.token_amount)) slotsFree += 1;
      } else if (sellTokens > 0n) {
        trySell(mint, sellTokens);
      }
    }

    // --- pyramid adds: only into profitable positions still rising ---
    for (const [mint, pos] of state.positions) {
      if (orderRoom <= 0) break;
      const c = coins.get(mint);
      const curve = state.curves.get(mint);
      const h = held.get(mint);
      if (c === undefined || curve === undefined || curve.complete || h === undefined || h.probe) continue;
      if (selling.has(mint)) continue;
      if (h.mode === 1) {
        if (c.buysSent > P.matureMaxAdds) continue;
        if (slot - c.lastBuySlot < P.matureAddDelay) continue;
        if (c.spentSent >= BigInt(P.matureMaxStake)) continue;
        if (c.lastBuyVq === 0n) continue;
        const mvq = curve.virtual_quote_reserves;
        const mvt = curve.virtual_token_reserves;
        if (!priceAtLeastBps(mvq, mvt, c.lastBuyVq, c.lastBuyVt, P.matureAddStepBps)) continue;
        const effM = effReserves(c, mvq, mvt);
        const mvalue = sellValue(pos.token_amount, effM.vq, effM.vt, c.feeBps) - tx;
        if (mvalue * BPS < pos.cost_lamports * (BPS + BigInt(P.matureAddMinProfitBps))) continue;
        const mcap = state.maxBuyLamports(mint);
        const room = BigInt(P.matureMaxStake) - c.spentSent;
        const tgt = mcap < BigInt(P.matureAddLamports) ? mcap : BigInt(P.matureAddLamports);
        tryBuy(c, tgt < room ? tgt : room, false);
        continue;
      }
      if (c.buysSent > (h.mode === 2 ? P.cleanMaxAdds : P.maxAdds)) continue;
      if (slot - c.lastBuySlot < (h.mode === 3 ? P.flushAddDelay : P.addDelay)) continue;
      if (c.spentSent >= BigInt(h.mode === 3 ? P.flushMaxStake : P.maxStakePerCoin)) continue;
      if (c.lastBuyVq === 0n) continue;
      const vq = curve.virtual_quote_reserves;
      const vt = curve.virtual_token_reserves;
      const effA = effReserves(c, vq, vt);
      const value = sellValue(pos.token_amount, effA.vq, effA.vt, c.feeBps) - tx;
      const deep = h.mode !== 3 && P.deepAddMinProfitBps > 0 && value * BPS >= pos.cost_lamports * (BPS + BigInt(P.deepAddMinProfitBps));
      let stepBps = h.mode === 3 ? P.flushAddStepBps : deep ? P.deepAddStepBps : c.buysSent === 1 ? P.firstAddStepBps : P.addStepBps;
      if (h.mode !== 3 && P.rqAddStepBps >= 0 && c.lastBuyRq > 0n && curve.real_quote_reserves * BPS >= c.lastBuyRq * (BPS + BigInt(P.rqAddGrowthBps)) && windowFlow(c, slot, 10).net >= BigInt(P.rqAddFlowMin)) {
        stepBps = P.rqAddStepBps;
      }
      if (!priceAtLeastBps(vq, vt, c.lastBuyVq, c.lastBuyVt, stepBps)) continue;
      if (value * BPS < pos.cost_lamports * (BPS + BigInt(h.mode === 3 ? P.flushAddMinProfitBps : P.addMinProfitBps))) continue;
      if (P.addMaxRq > 0 && curve.real_quote_reserves > BigInt(P.addMaxRq)) continue;
      const f = windowFlow(c, slot, P.addFlowWindow);
      if (f.net < BigInt(P.addFlowMin)) continue;
      const shareBps = deep && P.deepStakeShareBps > 0 ? P.deepStakeShareBps : P.stakeShareBps;
      const shareCap = (curve.real_quote_reserves * BigInt(shareBps)) / BPS;
      if (c.spentSent >= shareCap) continue;
      const capStake = h.mode === 3 ? BigInt(P.flushMaxStake) : deep && P.deepMaxStake > 0 ? BigInt(P.deepMaxStake) : BigInt(P.maxStakePerCoin);
      const roomStake = (capStake < shareCap ? capStake : shareCap) - c.spentSent;
      const cap = state.maxBuyLamports(mint);
      const target = cap < roomStake ? cap : roomStake;
      tryBuy(c, target, false);
    }

    // --- entries ---
    const candidates: { c: Coin; flow: bigint; launch: boolean; mature?: boolean; clean?: boolean; flush?: boolean; rqGrowth?: bigint }[] = [];
    for (const mint of touched) {
      const c = coins.get(mint);
      if (c === undefined || c.done || c.complete) continue;
      if (state.positions.has(mint) || held.has(mint)) continue;
      if (slot - c.lastExitSlot < P.reentryCooldown) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const vq = curve.virtual_quote_reserves;
      const vt = curve.virtual_token_reserves;
      const surgeOk = (surgeQualifies(c, slot, vq, vt, curve.real_quote_reserves) || (P.surge2Enabled && surgeQualifies(c, slot, vq, vt, curve.real_quote_reserves, P.surge2Window, P.surge2MinFlow, P.surge2MinBuyers, P.surge2MinRqGrowth))) && (!P.surgeRequireBundle || isBundled(c));
      if (surgeOk || pullbackQualifies(c, slot, vq, vt)) {
        let firstRq: bigint | null = null;
        for (const m of c.prices) {
          if (m.slot <= slot - P.window) continue;
          firstRq = m.rq;
          break;
        }
        candidates.push({ c, flow: windowFlow(c, slot, P.window).net, launch: false, rqGrowth: firstRq === null ? 0n : curve.real_quote_reserves - firstRq });
      }
    }
    if (P.launchEnabled) {
      const already = new Set(candidates.map((x) => x.c.mint));
      for (const mint of touched) {
        if (already.has(mint)) continue;
        const c = coins.get(mint);
        if (c === undefined || c.done || c.complete) continue;
        if (state.positions.has(mint) || held.has(mint)) continue;
        if (c.entries > 0) continue;
        const age = slot - c.createSlot;
        if (age < 0 || age > P.launchMaxAge) continue;
        if (c.devSellAt >= c.createSlot) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (curve.real_quote_reserves < BigInt(P.launchMinRq)) continue;
        if (c.maxWhaleBuy < BigInt(P.launchMinWhale)) continue;
        if (c.earlyBuyers.size < P.launchMinBuyers) continue;
        candidates.push({ c, flow: c.maxWhaleBuy, launch: true });
      }
    }
    if (P.flushEnabled) {
      const alreadyF = new Set(candidates.map((x) => x.c.mint));
      for (const mint of touched) {
        if (alreadyF.has(mint)) continue;
        const c = coins.get(mint);
        if (c === undefined || c.done || c.complete) continue;
        if (state.positions.has(mint) || held.has(mint)) continue;
        if (slot - c.lastExitSlot < P.reentryCooldown) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (curve.real_quote_reserves < BigInt(P.flushMinRq)) continue;
        let peak: PriceMark | null = null;
        for (const m of c.prices) {
          if (m.slot <= slot - P.flushWindow) continue;
          if (peak === null || m.vq * peak.vt > peak.vq * m.vt) peak = m;
        }
        if (peak === null || peak.rq < BigInt(P.flushMinPeakRq)) continue;
        if (peak.slot >= slot - 2) continue;
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (priceAtLeastBps(vq, vt, peak.vq, peak.vt, -P.flushMinDipBps + 1)) continue;
        let trough: PriceMark | null = null;
        for (const m of c.prices) {
          if (m.slot <= peak.slot) continue;
          if (trough === null || m.vq * trough.vt < trough.vq * m.vt) trough = m;
        }
        if (trough === null) continue;
        if (!priceAtLeastBps(vq, vt, trough.vq, trough.vt, P.flushMinReclaimBps)) continue;
        // Bundle-history filters: an early peak that ran too far, a flush dominated by the
        // early bundle wallets themselves, or a reclaim with no genuinely new buyers are
        // the weak reclaim shapes; each filter is off unless its parameter is set.
        if (P.flushMaxPeakMultBps > 0 && c.createVq > 0n && priceAtLeastBps(peak.vq, peak.vt, c.createVq, c.createVt, P.flushMaxPeakMultBps)) continue;
        if (P.flushPeakMaxAge > 0 && peak.slot - c.createSlot > P.flushPeakMaxAge) continue;
        if (P.flushMaxRq > 0 && curve.real_quote_reserves > BigInt(P.flushMaxRq)) continue;
        if (P.flushMaxFlushByEBps < 10_000 || P.flushMinNewBuyers > 0 || P.flushMinNewBuySol > 0) {
          let sellE = 0n;
          let sellAll = 0n;
          const newBuyers = new Set<Pubkey>();
          let newBuySol = 0n;
          for (const t of c.recent) {
            if (!t.isBuy && t.slot > peak.slot) {
              sellAll += t.sol;
              if (c.bundleBuyers.has(t.user)) sellE += t.sol;
            }
            if (t.isBuy && t.slot > trough.slot && t.user !== c.creator && !c.bundleBuyers.has(t.user)) {
              newBuyers.add(t.user);
              newBuySol += t.sol;
            }
          }
          if (P.flushMaxFlushByEBps < 10_000 && sellAll > 0n && sellE * BPS >= sellAll * BigInt(P.flushMaxFlushByEBps)) continue;
          if (newBuyers.size < P.flushMinNewBuyers) continue;
          if (newBuySol < BigInt(P.flushMinNewBuySol)) continue;
        }
        const f = windowFlow(c, slot, P.flushFlowWindow);
        if (f.net < BigInt(P.flushMinFlow) || f.buyers < P.flushMinBuyers) continue;
        candidates.push({ c, flow: f.net, launch: false, mature: false, clean: false, flush: true });
      }
    }
    if (P.cleanEnabled) {
      const alreadyC = new Set(candidates.map((x) => x.c.mint));
      for (const mint of touched) {
        if (alreadyC.has(mint)) continue;
        const c = coins.get(mint);
        if (c === undefined || c.done || c.complete) continue;
        if (state.positions.has(mint) || held.has(mint)) continue;
        if (c.entries > 0) continue;
        const age = slot - c.createSlot;
        if (age < 1 || age > P.cleanMaxAge) continue;
        if (c.devSellAt >= c.createSlot) continue;
        if (c.createVq === 0n) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (curve.real_quote_reserves < BigInt(P.cleanMinRq)) continue;
        if (c.maxWhaleBuy < BigInt(P.cleanMinWhale)) continue;
        if (c.earlyBuyers.size < P.cleanMinBuyers) continue;
        if (!priceAtLeastBps(curve.virtual_quote_reserves, curve.virtual_token_reserves, c.createVq, c.createVt, P.cleanMinRunupBps)) continue;
        const f = windowFlow(c, slot, P.cleanMaxAge + 2);
        if (f.devShareBps > P.cleanMaxDevShareBps) continue;
        candidates.push({ c, flow: c.maxWhaleBuy, launch: false, mature: false, clean: true });
      }
    }
    if (P.matureEnabled && slotsFree >= 3) {
      const alreadyM = new Set(candidates.map((x) => x.c.mint));
      for (const mint of touched) {
        if (alreadyM.has(mint)) continue;
        const c = coins.get(mint);
        if (c === undefined || c.done || c.complete) continue;
        if (state.positions.has(mint) || held.has(mint)) continue;
        if (slot - c.lastExitSlot < P.reentryCooldown) continue;
        if (slot - c.createSlot < P.matureMinAge) continue;
        if (c.createVq === 0n) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const rq = curve.real_quote_reserves;
        if (rq < BigInt(P.matureMinRq) || rq > BigInt(P.matureMaxRq)) continue;
        if (!priceAtLeastBps(curve.virtual_quote_reserves, curve.virtual_token_reserves, c.createVq, c.createVt, P.matureMinRunupBps)) continue;
        const f = windowFlow(c, slot, P.window);
        if (f.net < BigInt(P.matureMinFlow) || f.buyers < P.matureMinBuyers) continue;
        candidates.push({ c, flow: f.net, launch: false, mature: true });
      }
    }
    candidates.sort((a, b) => {
      const ka = P.sortByRqGrowth ? (a.rqGrowth ?? a.flow) : a.flow;
      const kb = P.sortByRqGrowth ? (b.rqGrowth ?? b.flow) : b.flow;
      return ka > kb ? -1 : ka < kb ? 1 : a.c.mint < b.c.mint ? -1 : 1;
    });
    for (const { c, flow, launch, mature, clean, flush, rqGrowth } of candidates) {
      if (slotsFree <= 0 || orderRoom <= 0) break;
      if (P.reentryProfitOnly && c.entries > 0 && !c.wonBefore) continue;
      if (P.strongOnlySlotsLE > 0 && slotsFree <= P.strongOnlySlotsLE && !flush && !clean && !mature && !launch && flow < BigInt(P.strongFlow)) continue;
      if (ddPaused && !flush && !clean && !mature && !launch) continue;
      if (flush) c.entryMode = 3;
      else if (clean) c.entryMode = 2;
      else if (mature) c.entryMode = 1;
      else if (c.buysSent === 0) c.entryMode = 0;
      const strong = flow >= BigInt(P.strongFlow) || (P.strongRqGrowth > 0 && (rqGrowth ?? 0n) >= BigInt(P.strongRqGrowth)) || (P.reentryStrong && c.wonBefore) || (P.surgeBundleBoost && !flush && !clean && !mature && isBundled(c));
      const strong2 = P.strongRqGrowth2 > 0 && (rqGrowth ?? 0n) >= BigInt(P.strongRqGrowth2);
      tryBuy(c, launch ? BigInt(P.launchStake) : clean ? BigInt(P.cleanStake) : flush ? (flow >= BigInt(P.flushStrongFlow) ? BigInt(P.flushStakeStrong) : BigInt(P.flushStake)) : mature ? BigInt(P.matureStake) : strong2 ? BigInt(P.stakeStrong2) : strong ? BigInt(P.stakeStrong) : (BigInt(P.stake) * BigInt(P.marginalStakeBps)) / BPS, false);
    }

    // --- guardrail probes ---
    if (behindPace && slotsFree > 0 && orderRoom > 0) {
      const probes: { c: Coin; flow: bigint }[] = [];
      for (const mint of touched) {
        const c = coins.get(mint);
        if (c === undefined || c.done || c.complete || roundTripped.has(mint)) continue;
        if (state.positions.has(mint) || held.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (curve.real_quote_reserves < BigInt(P.probeMinReserve)) continue;
        if (P.probeBundleOnly && !isBundled(c)) continue;
        const f = windowFlow(c, slot, P.window);
        if (f.net < BigInt(P.probeMinFlow)) continue;
        probes.push({ c, flow: f.net });
      }
      probes.sort((a, b) => (a.flow > b.flow ? -1 : a.flow < b.flow ? 1 : a.c.mint < b.c.mint ? -1 : 1));
      for (const { c } of probes) {
        if (slotsFree <= 0 || orderRoom <= 0) break;
        tryBuy(c, regimeWeak ? (BigInt(P.probeStake) * BigInt(P.probeRegimeStakeBps)) / BPS : BigInt(P.probeStake), true);
      }
    }

    return orders;
  }

  return { onBatch };
}
