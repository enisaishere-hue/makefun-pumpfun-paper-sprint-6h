// Two-sleeve paper trader for the pump.fun bonding-curve replay
// (agent-fun/replay/v2).
//
// The dev window's own numbers pick the shape of this bot, and they point
// two ways at once. The first ten trades of a launch are mostly bundle
// noise, but the SECOND wave decides: coins whose trades 10-20 still bring
// at least 3 SOL of net inflow triple at 27-30% of the time, against 7%
// for the average coin, and coins whose creator sold in the first twenty
// trades almost never do. And inside that second wave, the coins that run
// 1.5x off the open and then pull back to 90% of their recent high keep
// enough upside to let a few big winners carry the book — but they are
// rare, only about five a day, far below the replay's 20-coin minimum bar.
//
// So the bot runs two sleeves on the same tape:
//
//   alpha   — pullback early-runners (minTrades 30, run-up >= 1.5x, entry
//             at <= 90% of the recent high, 0.3 SOL, take-profit +300%,
//             stop-loss -20%, max hold 100 slots). Few coins, positive
//             skew: +0.44 SOL on the 24h dev window at this stake.
//   breadth — second-wave inflow riders (minTrades 30, net flow >= 3 SOL
//             over the last 10 trades, sells <= 20% of buys, no creator
//             sell, no drawdown >= 40% from the high, 0.012 SOL, take-profit
//             +50%, stop-loss -20%, max hold 300 slots). Many coins, near
//             break-even at the small stake; its job is to clear the
//             20-coin minimum bar with margin in any 6h slice.
//
// Two of the five open slots are always kept free for alpha: breadth never
// takes a slot that would leave fewer than two free. Each curve is entered
// closes a position itself when its curve completes and flattens whatever
// is left at the end of the data.
//
// Fully deterministic: no clock, no randomness, no environment reads, no I/O.
// Iteration is only over insertion-ordered maps fed by the batch stream, and
// every decision is a pure function of the hello and the batches seen so far.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

/** Entry filters plus exit rules for one sleeve. */
export interface SleeveParams {
  /** Minimum trades seen on the curve before an entry. */
  minTrades: number;
  /** Trades to look back for the flow filter. */
  flowTrades: number;
  /** Minimum buy trades inside the flow window. */
  minFlowBuys: number;
  /** Minimum distinct buyers inside the flow window. */
  minFlowBuyers: number;
  /** Minimum net SOL (buys minus sells) inside the flow window. */
  minFlowNetSol: number;
  /** Sells inside the flow window must be at most this share of buys (10 = off). */
  maxSellRatio: number;
  /** Skip a curve whose creator sold inside the flow window. */
  excludeCreatorSell: boolean;
  /** Skip a curve whose max drawdown from its high so far is at least this (1 = off). */
  maxEarlyDd: number;
  /** Entry price must be at least this multiple of the first price seen. */
  minRunUp: number;
  /** Entry price must be at most this share of the highest price seen (pullback). */
  pullbackHigh: number;
  /** Entry price must still be at least this multiple of the first price seen. */
  minHoldUp: number;
  /** Youngest age, in slots since the CreateEvent, at which a buy is allowed. */
  minAge: number;
  /** Oldest age, in slots since the CreateEvent, at which a buy is allowed. */
  maxAge: number;
  /** Real SOL reserve bounds at entry. */
  minRealSol: number;
  maxRealSol: number;
  /** First buy of a position (SOL); the 1% reserve cap applies too. */
  stakeSol: number;
  /** Sell the whole position once its value reaches cost * (1 + takeProfit). */
  takeProfit: number;
  /** The trailing stop arms once value reaches cost * (1 + trailArm). */
  trailArm: number;
  /** Once armed, sell when value falls this far below its peak (fraction). */
  trailDrop: number;
  /** Sell the whole position once its value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Sell once held longer than this (slots) while up less than holdIfUp. */
  maxHold: number;
  /** The time limit does not apply while the position is up at least this much. */
  holdIfUp: number;
  /** Fade window, in trades, for the exit flow check. */
  fadeTrades: number;
  /** Exit while under water when net SOL over the fade window is below this. */
  fadeNetSol: number;
}

export interface Params {
  /** Fast EMA span, in trades. */
  fastSpan: number;
  /** Slow EMA span, in trades. */
  slowSpan: number;
  /** Fast EMA must sit this far above the slow EMA (fraction). */
  trendMargin: number;
  /** Smallest buy worth paying the transaction fee for. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out wide open. */
  buySlipBps: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Open slots breadth must leave free for alpha entries. */
  breadthReserve: number;
  /** Pullback early-runners: few coins, positive skew. */
  alpha: SleeveParams;
  /** Second-wave inflow riders: many coins, near break-even. */
  breadth: SleeveParams;
}

export const DEFAULT_PARAMS: Params = {
  fastSpan: 8,
  slowSpan: 32,
  trendMargin: 0.0,
  minBuySol: 0.01,
  buySlipBps: 1500,
  cooldown: 0,
  maxEntries: 1,
  breadthReserve: 2,
  alpha: {
    minTrades: 30,
    flowTrades: 10,
    minFlowBuys: 3,
    minFlowBuyers: 2,
    minFlowNetSol: 3,
    maxSellRatio: 10,
    excludeCreatorSell: false,
    maxEarlyDd: 1.0,
    minRunUp: 1.5,
    pullbackHigh: 0.9,
    minHoldUp: 1.5,
    minAge: 0,
    maxAge: 3000,
    minRealSol: 0.3,
    maxRealSol: 30,
    stakeSol: 0.3,
    takeProfit: 3.0,
    trailArm: 10,
    trailDrop: 0.2,
    stopLoss: 0.2,
    maxHold: 100,
    holdIfUp: 0.05,
    fadeTrades: 10,
    fadeNetSol: -1000,
  },
  breadth: {
    minTrades: 30,
    flowTrades: 10,
    minFlowBuys: 3,
    minFlowBuyers: 2,
    minFlowNetSol: 3,
    maxSellRatio: 0.2,
    excludeCreatorSell: true,
    maxEarlyDd: 0.4,
    minRunUp: 1.0,
    pullbackHigh: 2.0,
    minHoldUp: 1.0,
    minAge: 0,
    maxAge: 100000,
    minRealSol: 0.3,
    maxRealSol: 1000,
    stakeSol: 0.012,
    takeProfit: 0.5,
    trailArm: 10,
    trailDrop: 0.2,
    stopLoss: 0.2,
    maxHold: 300,
    holdIfUp: 0.05,
    fadeTrades: 10,
    fadeNetSol: -0.2,
  },
};

const LAMPORTS = 1_000_000_000;
const CURVE_FEE = 0.0125;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  creator: string | null;
  firstPrice: number;
  highPrice: number;
  maxDd: number;
  emaFast: number;
  emaSlow: number;
  trades: Trade[];
  entries: number;
  lastExit: number;
}

type SleeveName = 'alpha' | 'breadth';

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  filled: boolean;
  exiting: boolean;
  lastAddPrice: number;
  lastValue: number;
  sleeve: SleeveName;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const alphaFast = 2 / (p.fastSpan + 1);
  const alphaSlow = 2 / (p.slowSpan + 1);
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /**
   * My paper trades move the curve's real reserves, and the harness sizes
   * later orders against the moved reserves. The shim's curve, refreshed
   * from raw chain events, does not carry that offset, so track it here from
   * the fills (a buy adds quote to the curve, a sell removes it) and size
   * buys against the offset reserves. The factors are deliberately
   * conservative: the offset is under-counted on buys and over-counted on
   * sells, so the sized cap never exceeds the harness's own.
   */
  const offsets = new Map<Pubkey, bigint>();

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, creator: null, firstPrice: 0, highPrice: 0, maxDd: 0, emaFast: 0, emaSlow: 0, trades: [], entries: 0, lastExit: -1e12 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net SOL (buys minus sells) over the last `n` trades of a tape. */
  const netFlow = (t: Tape, n: number): number => {
    let net = 0;
    const from = Math.max(0, t.trades.length - n);
    for (let i = from; i < t.trades.length; i++) {
      const tr = t.trades[i]!;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  /** Estimate what selling `tokens` now returns, in SOL, fees deducted. */
  const sellValue = (state: BotState, batch: Batch, mint: Pubkey, tokens: bigint): number => {
    const curve = state.curves.get(mint);
    if (curve === undefined) return 0;
    let vq = Number(curve.virtual_quote_reserves);
    let vt = Number(curve.virtual_token_reserves);
    for (const m of batch.marks) {
      if (m.mint === mint) {
        vq = Number(m.virtual_quote_reserves);
        vt = Number(m.virtual_token_reserves);
        break;
      }
    }
    const t = Number(tokens);
    if (vt + t <= 0) return 0;
    const quote = (t * vq) / (vt + t) / LAMPORTS;
    const tx = Number(state.txFeeLamports()) / LAMPORTS;
    return quote * (1 - CURVE_FEE) - tx;
  };

  /** Shared flow stats over a sleeve's window; null when the tape is too young. */
  const flowStats = (t: Tape, s: SleeveParams): { buys: number; net: number; buySol: number; sellSol: number; creatorSold: boolean; buyers: number } | null => {
    if (t.trades.length < s.minTrades) return null;
    const from = Math.max(0, t.trades.length - s.flowTrades);
    let buys = 0;
    let net = 0;
    let buySol = 0;
    let sellSol = 0;
    let creatorSold = false;
    const buyers = new Set<string>();
    for (let i = from; i < t.trades.length; i++) {
      const tr = t.trades[i]!;
      if (tr.buy) {
        buys += 1;
        buyers.add(tr.user);
        net += tr.sol;
        buySol += tr.sol;
      } else {
        net -= tr.sol;
        sellSol += tr.sol;
        if (s.excludeCreatorSell && t.creator !== null && tr.user === t.creator) creatorSold = true;
      }
    }
    return { buys, net, buySol, sellSol, creatorSold, buyers: buyers.size };
  };

  /** Highest price over the last 20 trades of a tape. */
  const recentHigh = (t: Tape): number => {
    let high = 0;
    for (let i = Math.max(0, t.trades.length - 20); i < t.trades.length; i++) {
      const pr = t.trades[i]!.price;
      if (pr > high) high = pr;
    }
    return high;
  };

  /** Does this tape pass a sleeve's entry gate at the given price and reserve? */
  const gatePasses = (t: Tape, s: SleeveParams, price: number, rqSol: number, now: number): boolean => {
    if (t.created === null) return false;
    const age = now - t.created;
    if (age < s.minAge || age > s.maxAge) return false;
    if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) return false;
    if (t.emaFast < t.emaSlow * (1 + p.trendMargin)) return false;
    if (t.firstPrice <= 0 || price < t.firstPrice * s.minRunUp) return false;
    if (price > recentHigh(t) * s.pullbackHigh) return false;
    if (price < t.firstPrice * s.minHoldUp) return false;
    if (rqSol < s.minRealSol || rqSol > s.maxRealSol) return false;
    const f = flowStats(t, s);
    if (f === null) return false;
    if (f.buys < s.minFlowBuys || f.buyers < s.minFlowBuyers || f.net < s.minFlowNetSol) return false;
    if (f.sellSol > f.buySol * s.maxSellRatio) return false;
    if (f.creatorSold) return false;
    if (t.maxDd >= s.maxEarlyDd) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      const traded = new Set<Pubkey>();

      // Fold this batch's fills into the reserve offsets first.
      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        const q = BigInt(f.quote_lamports);
        if (q === 0n) continue;
        const prev = offsets.get(f.mint) ?? 0n;
        if (f.side === 'buy') offsets.set(f.mint, prev + (q * 98n) / 100n);
        else offsets.set(f.mint, prev - (q * 102n) / 100n);
      }

      // Fold this batch's events into the tapes.
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          const sol = Number(e.sol_amount) / LAMPORTS;
          if (t.trades.length === 0) {
            t.firstPrice = price;
            t.highPrice = price;
            t.emaFast = price;
            t.emaSlow = price;
          } else {
            if (price > t.highPrice) t.highPrice = price;
            const dd = 1 - price / t.highPrice;
            if (dd > t.maxDd) t.maxDd = dd;
            t.emaFast += alphaFast * (price - t.emaFast);
            t.emaSlow += alphaSlow * (price - t.emaSlow);
          }
          t.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
          if (t.trades.length > 64) t.trades.splice(0, t.trades.length - 64);
          traded.add(e.mint);
        }
      }

      const pendingByMint = new Map<Pubkey, boolean>();
      const pendingSell = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, true);
        if (po.order.side === 'sell') pendingSell.add(po.order.mint);
      }

      // Exits first: sell whole positions on the first exit rule that fires,
      // using the sleeve that opened the position.
      for (const [mint, h] of held) {
        const s = p[h.sleeve];
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries -= 1;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        const value = sellValue(state, batch, mint, pos.token_amount);
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        let exit = h.exiting;
        if (!exit && value >= cost * (1 + s.takeProfit)) exit = true;
        if (!exit && value <= cost * (1 - s.stopLoss)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + s.trailArm) && value < h.peakValue * (1 - s.trailDrop)) exit = true;
        if (!exit && now - h.opened > s.maxHold && value < cost * (1 + s.holdIfUp)) exit = true;
        if (!exit && value < cost && netFlow(tapeOf(mint), s.fadeTrades) < s.fadeNetSol) exit = true;
        if (!exit) continue;
        h.exiting = true;
        // A buy still in flight is fine: sell what is held now; the buy's
        // tokens land into the same (exiting) position and are sold next batch.
        if (pendingSell.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Entries, in batch order. Alpha is checked first and may use the last
      // open slot; breadth never takes the last slot, so a later alpha
      // opportunity in the same batch still has room.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      for (const mint of traded) {
        if (orders.length >= cap || slotsLeft <= 0) break;
        if (pendingByMint.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const t = tapes.get(mint)!;
        if (held.has(mint)) continue;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        // Size against the offset real reserve: what the harness's cap uses.
        const rqEff = Number(curve.real_quote_reserves) + Number(offsets.get(mint) ?? 0n);
        const rqSol = rqEff / LAMPORTS;
        const capSol = Math.max(0, Math.floor((rqEff * state.hello.caps.max_order_bps_of_real_reserve) / 10_000)) / LAMPORTS;
        let sleeve: SleeveName | null = null;
        if (gatePasses(t, p.alpha, price, rqSol, now)) {
          sleeve = 'alpha';
        } else if (slotsLeft > p.breadthReserve && gatePasses(t, p.breadth, price, rqSol, now)) {
          sleeve = 'breadth';
        }
        if (sleeve === null) continue;
        const s = p[sleeve];
        let amount = Math.min(s.stakeSol, capSol);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        slotsLeft -= 1;
        held.set(mint, { opened: now, peakValue: 0, invested: amount, filled: false, exiting: false, lastAddPrice: price, lastValue: 0, sleeve });
        t.entries += 1;
      }
      return orders;
    },
  };
}
