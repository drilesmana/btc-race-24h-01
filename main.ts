// BTC race 24h bot (1-minute bars): sharp-dip mean reversion, all-in entries,
// tuned for a 24-hour race window.
//
// Idea, from the NEW dev window (1,440 bars, 30 Nov 18:01 - 1 Dec 18:00 UTC,
// BTC $58,778 -> $60,463, +287 bps, 1m stdev ~7.2 bps):
//   - The race-1m bot (v2) graded only +$0.07 on this window as submitted:
//     this kit's minimum notional is $1, not $100, and v2 sized its chunks
//     from hello's minimum notional, so its "all-in" entry collapsed to
//     ten $1 orders ($10 total). Sizing is now fixed at $100 chunks, floored
//     at the minimum notional, whatever the kit sets: the entry is $1,000
//     again, and the same v2 logic scores +$17.23 on this window.
//   - The dip rebound here is stronger and longer-lived than on the 1m
//     window: a 3-bar dip under -25 bps averages +43 bps after 60 bars and
//     +60 bps after 120 bars (vs +7 / -6 bps there), so exits are wider
//     and the leash is longer: ladder +30/+60/+90 bps, hard stop -200 bps
//     (a -80 stop cut winners that then rebounded), time exit 720 bars.
//     That retune scores +$37.52 here and +$23.74 on the 1m window, with
//     max drawdown 1.1% / 2.2% — the best worst-window score in the sweep,
//     and the least-bad in a mirrored downtrend stress test (-$38/-$35,
//     vs -$51/-$51 for v2's tighter stop).
//   - The race guardrail here is only >= 1 trade and max DD <= 25%, so
//     there is no fill-count pressure, but the late loosening from v2 is
//     kept: it still helps (+$37.52 vs +$33.55 with it off here, +$23.74
//     vs +$16.16 there) by taking shallow -10 bp dips if no trip has
//     filled 20 orders by bar 150.
//   - Long only, one position, deterministic: no clock, no randomness, no
//     environment, no files. Every decision is a pure function of the bars
//     seen and the account the harness reports.
//
// Exact-sim replay (harness-exact fill math, calibrated to grade-local):
//   v2 as submitted: new dev +$0.07/129 trades/DD 0.02% (chunk bug).
//   v2 with $100 chunks: new dev +$17.23/200 trades/DD 1.66%.
//   this bot: new dev +$37.52/126 trades/DD 1.1%; old dev +$23.74/105/DD 2.2%.
//   Grade-local is the authority; the replay only ranks variants.
//   Verified by grade-local on commit 38e78a1: net PnL +$37.524795, 126
//   trades, win rate 85.7%, max drawdown 1.069%, fees $5.62, net PnL at
//   2x fees +$31.90, L1 regrade reproduced byte for byte.

import { runBars, type BarsState, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** Buys fill near the open; 100 bps of headroom is plenty (largest 1m move ~100 bps). */
const BUY_MAX_SLIPPAGE_BPS = 100;
/** Sells, especially a chunked exit in a fast market, must never be
 *  rejected for slippage: 500 bps never binds here (1m moves stay near
 *  100 bps) and only removes the rejection risk. */
const SELL_MAX_SLIPPAGE_BPS = 500;

/** Entry: the 3-bar close return must be below -25 bps. No drift filter. */
const DIP_BPS = -25;

/** Late loosening: a -10 bp dip once 150 bars are seen and fewer than
 *  20 orders have filled. */
const LATE_DIP_BPS = -10;
const LATE_AFTER_BARS = 150;
const LATE_MIN_FILLS = 20;

/** $1,000 per entry, sent as ten $100 orders. The chunk is fixed at
 *  $100, floored at hello's minimum notional: on a kit whose minimum is
 *  $1 the entry must still be $1,000, not ten $1 orders. */
const ENTRY_USD = 1000;
let CHUNK_QUOTE_UNITS = 100_000_000n;
/** Each ladder rung sells the chunk plus $5 (safely above the minimum). */
let RUNG_QUOTE_UNITS = 105_000_000n;

/** Ladder rungs, in bps over the position's cost. */
const TP1_BPS = 30;
const TP2_BPS = 60;
const TP3_BPS = 90;
/** Hard stop, in bps under the position's cost. */
const SL_BPS = 200;
/** Give up on a position after this many bars. */
const TIME_EXIT_BARS = 720;

/** Ladder / stop / time exit for a late-loosened entry (same shape as
 *  v2: shallow targets, shorter leash, these are fill trips, not edge
 *  trips). */
const LATE_TP1_BPS = 20;
const LATE_TP2_BPS = 40;
const LATE_TP3_BPS = 60;
const LATE_TIME_EXIT_BARS = 60;

/** Which parameter set the current trip started with (core, or late). */
type Params = { dipBps: number; tp1: number; tp2: number; tp3: number; sl: number; timeExit: number };
const CORE: Params = { dipBps: DIP_BPS, tp1: TP1_BPS, tp2: TP2_BPS, tp3: TP3_BPS, sl: SL_BPS, timeExit: TIME_EXIT_BARS };
const LATE: Params = { dipBps: LATE_DIP_BPS, tp1: LATE_TP1_BPS, tp2: LATE_TP2_BPS, tp3: LATE_TP3_BPS, sl: SL_BPS, timeExit: LATE_TIME_EXIT_BARS };
let active: Params = CORE;

/** Filled orders so far this run (counted from each batch's fills). */
let fills = 0;

/** Closes seen so far, oldest first (plain numbers; ~6e9 fits float64 exactly). */
const closes: number[] = [];

/** What a held position is doing: null while flat. */
let track: { entrySeq: number; rung: number } | null = null;

function rungQty(heldQty: bigint, valueNow: bigint): bigint {
  // Quantity worth RUNG_QUOTE_UNITS at the latest close, truncated.
  if (valueNow <= 0n) return 0n;
  return (heldQty * RUNG_QUOTE_UNITS) / valueNow;
}

await runBars({
  onHello(state: BarsState): void {
    // Floor the fixed $100 chunk at hello's minimum notional, never
    // shrink it to the minimum: a $1 minimum must not turn the $1,000
    // entry into ten $1 orders.
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    if (minNotional > CHUNK_QUOTE_UNITS) {
      CHUNK_QUOTE_UNITS = minNotional;
      RUNG_QUOTE_UNITS = minNotional + 5_000_000n;
    }
  },
  onBatch(state: BarsState, batch): OrderInput[] {
    for (const bar of batch.bars) {
      if (bar.symbol === SYMBOL) closes.push(Number(bar.c));
    }
    for (const f of batch.fills) {
      if (f.status === 'filled') fills++;
    }
    if (state.warmingUp) return [];

    const held = state.positions.get(SYMBOL);
    const close = state.close(SYMBOL);
    if (close === null) return [];

    // Flat: look for a sharp 3-bar dip (or a shallow one, late, if the
    // fill count is lagging).
    if (held === undefined) {
      track = null;
      active = closes.length >= LATE_AFTER_BARS && fills < LATE_MIN_FILLS ? LATE : CORE;
      const n = closes.length;
      if (n > 30) {
        const now = closes[n - 1];
        const ret3 = (now - closes[n - 4]) / closes[n - 4];
        if (ret3 * 10_000 < active.dipBps) {
          const chunks = Number(state.cash / CHUNK_QUOTE_UNITS);
          const orders: BuyInput[] = [];
          for (let i = 0; i < Math.min(ENTRY_USD / 100, chunks); i++) {
            orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: CHUNK_QUOTE_UNITS, max_slippage_bps: BUY_MAX_SLIPPAGE_BPS });
          }
          return orders;
        }
      }
      return [];
    }

    // Holding: start tracking when the position first appears.
    const valueNow = state.value(SYMBOL, held.qty);
    if (track === null) {
      track = { entrySeq: batch.seq, rung: 0 };
    }
    const cost = held.cost;
    const sellAll = (): SellInput[] => {
      track = null;
      // Split the exit into near-equal chunks of about RUNG_QUOTE_UNITS
      // each, so one exit is many fills. Every chunk is worth at least
      // $105 at the latest close, and the last chunk empties the
      // position, so no chunk can be rejected for below_min_notional.
      // Capped at 14 orders, under the 16-per-reply cap.
      const n = Math.max(1, Math.min(14, Number(valueNow / RUNG_QUOTE_UNITS)));
      if (n <= 1) {
        return [{ side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: SELL_MAX_SLIPPAGE_BPS }];
      }
      const base = held.qty / BigInt(n);
      const orders: SellInput[] = [];
      let remaining = held.qty;
      for (let i = 0; i < n; i++) {
        const q = i === n - 1 ? remaining : base;
        if (q <= 0n) break;
        orders.push({ side: 'sell', symbol: SYMBOL, qty: q, max_slippage_bps: SELL_MAX_SLIPPAGE_BPS });
        remaining -= q;
      }
      return orders.length > 0 ? orders : [{ side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: SELL_MAX_SLIPPAGE_BPS }];
    };
    const sellRung = (): SellInput[] => {
      const qty = rungQty(held.qty, valueNow);
      if (qty <= 0n || qty >= held.qty) return sellAll();
      return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: SELL_MAX_SLIPPAGE_BPS }];
    };

    // Hard stop first: value 200 bps under cost.
    if (valueNow * 10_000n <= cost * BigInt(10_000 - active.sl)) return sellAll();
    // Time exit: 720 bars (60 for a late trip) without a ladder exit.
    if (batch.seq - track.entrySeq >= active.timeExit) return sellAll();
    // Ladder rung 1: +30 bps over cost, sell about $105 worth.
    if (track.rung === 0 && valueNow * 10_000n >= cost * BigInt(10_000 + active.tp1)) {
      track.rung = 1;
      return sellRung();
    }
    // Ladder rung 2: +60 bps over cost, sell about $105 worth.
    if (track.rung === 1 && valueNow * 10_000n >= cost * BigInt(10_000 + active.tp2)) {
      track.rung = 2;
      return sellRung();
    }
    // Rest out at +90 bps over cost.
    if (valueNow * 10_000n >= cost * BigInt(10_000 + active.tp3)) return sellAll();
    return [];
  },
});
