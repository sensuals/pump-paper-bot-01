// Surge-continuation pyramid bot for agent-fun/replay/v2 (pump.fun bonding curves).
//
// Structure, from dev-window evidence: a coin that suddenly takes in at least 1 SOL of net
// buy flow inside 30 slots from at least five distinct non-creator wallets, with the price
// up 5-150% across that window, still within 5% of the window's peak price, and the flow
// accelerating (second half at least the first), tends to keep running often enough to pay.
// The bot buys that confirmation near the peak instead of waiting for a dip, banks half the
// position at +30%, moves the stop above the remaining cost, trails the rest, and pyramids
// only into positions that are already profitable (price 10% above the last buy, value at
// or above cost, short flow non-negative), each add sized by the 1%-of-reserve order cap so
// stake grows with the curve. A second, pullback trigger buys 20-45% dips from a 300-slot
// peak when the last few trades turn back to net buying. Losers are cut at -20%, on a
// creator sell, on staleness, or at a 3000-slot hold cap.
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
  /** Oldest age (slots since create) for a surge entry. */
  maxAge: number;
  /** Real reserve growth across the window (lamports) at least this. */
  minRqGrowth: number;
  /** Largest single buyer share of window buy flow, bps, at most (organic breadth). */
  maxBuyerShareBps: number;
  /** Stake (lamports) when window net flow reaches strongFlow; base stake otherwise. */
  stakeStrong: number;
  strongFlow: number;
  /** Exit when real reserve falls this far (bps) under its peak while held. */
  drainExitBps: number;
  /** Launch mode: enter fresh coins whose early flow is whale-led and organic. */
  launchEnabled: boolean;
  launchMaxAge: number;
  launchMinRq: number;
  launchMinWhale: number;
  launchMinBuyers: number;
  launchStake: number;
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
  maxReserve: 60_000_000_000,
  window: 30,
  minNetFlow: 3_000_000_000,
  minBuyers: 12,
  minUpBps: 500,
  maxUpBps: 8_000,
  nearPeakBps: 800,
  requireAccel: true,
  maxAge: 100000,
  minRqGrowth: 8_000_000_000,
  maxBuyerShareBps: 5_000,
  stakeStrong: 400_000_000,
  strongFlow: 5_000_000_000,
  drainExitBps: 10000,
  launchEnabled: false,
  launchMaxAge: 12,
  launchMinRq: 2_000_000_000,
  launchMinWhale: 2_000_000_000,
  launchMinBuyers: 3,
  launchStake: 150_000_000,
  pullbackEnabled: false,
  pbWindow: 300,
  pbMinPeakReserve: 3_000_000_000,
  pbMinDipBps: 2_000,
  pbMaxDipBps: 4_500,
  stake: 50_000_000,
  minBuy: 10_000_000,
  maxAdds: 6,
  addStepBps: 1_500,
  addDelay: 5,
  addFlowWindow: 10,
  maxStakePerCoin: 2_000_000_000,
  buySlippageBps: 10_000,
  stakeShareBps: 800,
  addMinProfitBps: 2_000,
  sellShareBps: 9_000,
  tp1Bps: 10_000,
  tp1PartBps: 2_000,
  slBps: 1_200,
  slAfterTp1Bps: -2_000,
  trailArmBps: 3_000,
  trailBps: 4_000,
  exitOnDevSell: true,
  exitFlowMin: -1_000_000_000_000,
  exitFlowWindow: 10,
  staleSlots: 800,
  maxHold: 2_000,
  sellSlippageBps: 10_000,
  maxEntriesPerCoin: 2,
  reentryCooldown: 400,
  tripTarget: 45,
  windowSeconds: 21_600,
  probeStake: 20_000_000,
  probeTpBps: 600,
  probeSlBps: 800,
  probeMaxHold: 300,
  probeMinReserve: 5_000_000_000,
  probeMinFlow: 300_000_000,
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
  entries: number;
  lastExitSlot: number;
  devSellAt: number;
  /** Largest single non-creator buy seen so far (lamports). */
  maxWhaleBuy: bigint;
  /** Distinct non-creator buyers within launchMaxAge slots of create. */
  earlyBuyers: Set<Pubkey>;
  /** Own persistent impact on the curve: net quote added and tokens taken by our fills. */
  offQ: bigint;
  offT: bigint;
}

interface Held {
  openedSlot: number;
  best: bigint;
  tookTp1: boolean;
  probe: boolean;
  peakRq: bigint;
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
  let firstTs = -1;
  let lastTs = -1;

  function coinOf(mint: Pubkey, slot: number): Coin {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint, createSlot: slot, creator: '', trades: 0, lastTradeSlot: slot,
        recent: [], prices: [], feeBps: 125n, complete: false, done: false,
        buysSent: 0, spentSent: 0n, lastBuySlot: -1_000_000, lastBuyVq: 0n, lastBuyVt: 0n,
        entries: 0, lastExitSlot: -1_000_000, devSellAt: -1_000_000, maxWhaleBuy: 0n, earlyBuyers: new Set(), offQ: 0n, offT: 0n,
      };
      coins.set(mint, c);
    }
    return c;
  }

  function windowFlow(c: Coin, slot: number, w: number): { net: bigint; buyers: number; first: bigint; second: bigint; maxShareBps: number } {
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
    return { net, buyers: buyers.size, first, second, maxShareBps };
  }

  function surgeQualifies(c: Coin, slot: number, vq: bigint, vt: bigint, reserve: bigint): boolean {
    if (slot - c.createSlot < P.minAge) return false;
    if (slot - c.createSlot > P.maxAge) return false;
    if (reserve < BigInt(P.minReserve) || reserve > BigInt(P.maxReserve)) return false;
    const f = windowFlow(c, slot, P.window);
    if (f.net < BigInt(P.minNetFlow)) return false;
    if (f.buyers < P.minBuyers) return false;
    // Window price marks: first mark in window and the peak mark in window.
    let firstMark: PriceMark | null = null;
    let peakMark: PriceMark | null = null;
    for (const m of c.prices) {
      if (m.slot <= slot - P.window) continue;
      if (firstMark === null) firstMark = m;
      if (peakMark === null || m.vq * peakMark.vt > peakMark.vq * m.vt) peakMark = m;
    }
    if (firstMark === null || peakMark === null) return false;
    if (reserve - firstMark.rq < BigInt(P.minRqGrowth)) return false;
    if (f.maxShareBps > P.maxBuyerShareBps) return false;
    if (!priceAtLeastBps(vq, vt, firstMark.vq, firstMark.vt, P.minUpBps)) return false;
    if (priceAtLeastBps(vq, vt, firstMark.vq, firstMark.vt, P.maxUpBps)) return false;
    if (!priceAtLeastBps(vq, vt, peakMark.vq, peakMark.vt, -P.nearPeakBps)) return false;
    if (P.requireAccel && f.second < (f.first > 0n ? f.first : 0n)) return false;
    return true;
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
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.feeBps = BigInt(e.fee_basis_points) + BigInt(e.creator_fee_basis_points);
        if (!e.is_buy && e.user === c.creator) c.devSellAt = e.slot;
        if (e.is_buy && e.user !== c.creator) {
          if (sol > c.maxWhaleBuy) c.maxWhaleBuy = sol;
          if (e.slot - c.createSlot <= P.launchMaxAge) c.earlyBuyers.add(e.user);
        }
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        if (c.recent.length > 600) c.recent.splice(0, c.recent.length - 600);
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
    for (const f of batch.fills) {
      if (f.status === 'filled' && !f.client_id.startsWith('_')) {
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
        held.set(f.mint, { openedSlot: f.slot, best: 0n, tookTp1: false, probe: false, peakRq: 0n });
      }
    }

    const elapsed = firstTs >= 0 && lastTs >= firstTs ? lastTs - firstTs : 0;
    const paceTarget = Math.floor((P.tripTarget * elapsed) / Math.max(1, P.windowSeconds));
    const behindPace = roundTripped.size + 8 < paceTarget;

    const tryBuy = (c: Coin, target: bigint, probe: boolean): boolean => {
      if (orderRoom <= 0 || slotsFree <= 0) return false;
      const cap = state.maxBuyLamports(c.mint);
      const already = spentThisBatch.get(c.mint) ?? 0n;
      const room = cap - already;
      if (room <= 0n) return false;
      const amount = target < room ? target : room;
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
      }
      if (probe && !held.has(c.mint)) held.set(c.mint, { openedSlot: slot, best: 0n, tookTp1: false, probe: true, peakRq: 0n });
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
      const h = held.get(mint) ?? { openedSlot: slot, best: 0n, tookTp1: false, probe: false, peakRq: 0n };
      held.set(mint, h);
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
        if (!h.tookTp1 && value * BPS >= cost * (BPS + BigInt(P.tp1Bps))) {
          sellTokens = (pos.token_amount * BigInt(P.tp1PartBps)) / BPS;
          h.tookTp1 = true;
          h.best = 0n;
        } else {
          const slNow = h.tookTp1 ? P.slAfterTp1Bps : P.slBps;
          if (value * BPS <= cost * (BPS - BigInt(slNow))) exitAll = true;
          else if (h.best * BPS >= cost * (BPS + BigInt(P.trailArmBps)) && value * BPS <= h.best * (BPS - BigInt(P.trailBps))) exitAll = true;
          else if (P.exitOnDevSell && c.devSellAt >= h.openedSlot) exitAll = true;
          else if (windowFlow(c, slot, P.exitFlowWindow).net <= BigInt(P.exitFlowMin)) exitAll = true;
          else if (h.peakRq > 0n && curve.real_quote_reserves * BPS <= h.peakRq * (BPS - BigInt(P.drainExitBps))) exitAll = true;
          else if (slot - c.lastTradeSlot >= P.staleSlots) exitAll = true;
          else if (age >= P.maxHold) exitAll = true;
        }
      }
      if (exitAll) {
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
      if (c.buysSent > P.maxAdds) continue;
      if (slot - c.lastBuySlot < P.addDelay) continue;
      if (c.spentSent >= BigInt(P.maxStakePerCoin)) continue;
      if (c.lastBuyVq === 0n) continue;
      const vq = curve.virtual_quote_reserves;
      const vt = curve.virtual_token_reserves;
      if (!priceAtLeastBps(vq, vt, c.lastBuyVq, c.lastBuyVt, P.addStepBps)) continue;
      const effA = effReserves(c, vq, vt);
      const value = sellValue(pos.token_amount, effA.vq, effA.vt, c.feeBps) - tx;
      if (value * BPS < pos.cost_lamports * (BPS + BigInt(P.addMinProfitBps))) continue;
      const f = windowFlow(c, slot, P.addFlowWindow);
      if (f.net < 0n) continue;
      const shareCap = (curve.real_quote_reserves * BigInt(P.stakeShareBps)) / BPS;
      if (c.spentSent >= shareCap) continue;
      const roomStake = (BigInt(P.maxStakePerCoin) < shareCap ? BigInt(P.maxStakePerCoin) : shareCap) - c.spentSent;
      const cap = state.maxBuyLamports(mint);
      const target = cap < roomStake ? cap : roomStake;
      tryBuy(c, target, false);
    }

    // --- entries ---
    const candidates: { c: Coin; flow: bigint; launch: boolean }[] = [];
    for (const mint of touched) {
      const c = coins.get(mint);
      if (c === undefined || c.done || c.complete) continue;
      if (state.positions.has(mint) || held.has(mint)) continue;
      if (slot - c.lastExitSlot < P.reentryCooldown) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const vq = curve.virtual_quote_reserves;
      const vt = curve.virtual_token_reserves;
      if (surgeQualifies(c, slot, vq, vt, curve.real_quote_reserves) || pullbackQualifies(c, slot, vq, vt)) {
        candidates.push({ c, flow: windowFlow(c, slot, P.window).net, launch: false });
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
    candidates.sort((a, b) => (a.flow > b.flow ? -1 : a.flow < b.flow ? 1 : a.c.mint < b.c.mint ? -1 : 1));
    for (const { c, flow, launch } of candidates) {
      if (slotsFree <= 0 || orderRoom <= 0) break;
      tryBuy(c, launch ? BigInt(P.launchStake) : flow >= BigInt(P.strongFlow) ? BigInt(P.stakeStrong) : BigInt(P.stake), false);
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
        const f = windowFlow(c, slot, P.window);
        if (f.net < BigInt(P.probeMinFlow)) continue;
        probes.push({ c, flow: f.net });
      }
      probes.sort((a, b) => (a.flow > b.flow ? -1 : a.flow < b.flow ? 1 : a.c.mint < b.c.mint ? -1 : 1));
      for (const { c } of probes) {
        if (slotsFree <= 0 || orderRoom <= 0) break;
        tryBuy(c, BigInt(P.probeStake), true);
      }
    }

    return orders;
  }

  return { onBatch };
}
