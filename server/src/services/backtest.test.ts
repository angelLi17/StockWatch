import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { conditionProblem, runBacktest, type Strategy } from "./backtest.js";
import { bollinger, ema, highest, lowest, macd, percentChange, rsi, sma, wma } from "./indicators.js";
import type { DailyBar } from "./prices.js";

// Bars where open = close = the given price, one per calendar day from 2025-01-01.
function makeBars(prices: number[], opens?: number[]): DailyBar[] {
  return prices.map((close, i) => ({
    date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
    open: opens?.[i] ?? close,
    high: close,
    low: close,
    close,
    volume: 0,
  }));
}

const all = { from: "2000-01-01", to: "2100-01-01", initialCash: 1000, costPct: 0 };
const priceAbove = (value: number) => ({ left: { kind: "price" as const }, op: "above" as const, right: { kind: "value" as const, value } });
const priceBelow = (value: number) => ({ left: { kind: "price" as const }, op: "below" as const, right: { kind: "value" as const, value } });

describe("indicators", () => {
  it("sma averages the last n closes", () => {
    assert.deepEqual(sma([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]);
  });

  it("ema starts from the sma and weights recent days more", () => {
    const out = ema([1, 2, 3, 10], 3);
    assert.deepEqual(out.slice(0, 3), [null, null, 2]);
    assert.equal(out[3], 10 * 0.5 + 2 * 0.5);
  });

  it("rsi is 100 when the price only rises and 0 when it only falls", () => {
    assert.equal(rsi([1, 2, 3, 4, 5], 3)[4], 100);
    assert.equal(rsi([5, 4, 3, 2, 1], 3)[4], 0);
    assert.equal(rsi([1, 2, 3], 3)[2], null);
  });

  it("percentChange compares with n days ago", () => {
    assert.deepEqual(percentChange([100, 110, 99], 1).map((v) => v && Math.round(v)), [null, 10, -10]);
  });

  it("wma weights recent days more", () => {
    // (1*1 + 2*2 + 3*3) / 6
    assert.deepEqual(wma([1, 2, 3], 3), [null, null, 14 / 6]);
  });

  it("macd line is fast EMA minus slow EMA, histogram is macd minus signal", () => {
    const closes = Array.from({ length: 60 }, (_, i) => 100 + i + (i % 3));
    const line = macd(closes, 12, 26, 9, "macd");
    const signal = macd(closes, 12, 26, 9, "signal");
    const hist = macd(closes, 12, 26, 9, "histogram");
    const f = ema(closes, 12)[40]!;
    const s = ema(closes, 26)[40]!;
    assert.ok(Math.abs(line[40]! - (f - s)) < 1e-9);
    assert.equal(line[24], null); // slow EMA needs 26 days
    assert.equal(signal[32], null); // first MACD at day 25, signal needs 9 of them
    assert.notEqual(signal[33], null);
    assert.ok(Math.abs(hist[50]! - (line[50]! - signal[50]!)) < 1e-9);
  });

  it("bollinger bands are the average plus/minus standard deviations", () => {
    const upper = bollinger([2, 4, 4, 4, 5, 5, 7, 9], 8, 2, "upper");
    const lower = bollinger([2, 4, 4, 4, 5, 5, 7, 9], 8, 2, "lower");
    assert.equal(upper[7], 5 + 2 * 2); // mean 5, sd 2
    assert.equal(lower[7], 1);
  });

  it("highest/lowest look at the days before today", () => {
    assert.deepEqual(highest([1, 5, 3, 9], 2), [null, null, 5, 5]);
    assert.deepEqual(lowest([1, 5, 3, 9], 2), [null, null, 1, 3]);
  });
});

describe("condition units", () => {
  it("allows same-unit comparisons and fixed numbers", () => {
    assert.equal(conditionProblem({ left: { kind: "price" }, op: "below", right: { kind: "sma", period: 50 } }), null);
    assert.equal(conditionProblem({ left: { kind: "change", period: 5 }, op: "below", right: { kind: "value", value: -5 } }), null);
    assert.equal(conditionProblem({ left: { kind: "volume" }, op: "above", right: { kind: "avgVolume", period: 20 } }), null);
  });

  it("rejects mixing units, and number-vs-number", () => {
    assert.notEqual(conditionProblem({ left: { kind: "price" }, op: "below", right: { kind: "change", period: 5 } }), null);
    assert.notEqual(conditionProblem({ left: { kind: "rsi", period: 14 }, op: "above", right: { kind: "volume" } }), null);
    assert.notEqual(conditionProblem({ left: { kind: "value", value: 1 }, op: "above", right: { kind: "value", value: 2 } }), null);
  });
});

describe("runBacktest", () => {
  it("trades at the next day's open, not the day the signal fires", () => {
    // Signal fires at day 1's close (price 12 > 11); the buy fills at day 2's open (13).
    const bars = makeBars([10, 12, 14, 16], [10, 12, 13, 16]);
    const strategy: Strategy = { entry: { match: "all", conditions: [priceAbove(11)] }, exit: { match: "all", conditions: [] } };
    const result = runBacktest(bars, strategy, all);
    assert.equal(result.trades.length, 1);
    assert.equal(result.trades[0]!.entryDate, bars[2]!.date);
    assert.equal(result.trades[0]!.entryPrice, 13);
    assert.equal(result.trades[0]!.reason, "open");
    // 1000 / 13 shares, valued at 16.
    assert.equal(result.stats.finalValue, Math.round((1000 / 13) * 16 * 100) / 100);
  });

  it("sells on the exit rule and records a finished trade", () => {
    const bars = makeBars([10, 12, 15, 8, 7, 7]);
    const strategy: Strategy = {
      entry: { match: "all", conditions: [priceAbove(11)] },
      exit: { match: "all", conditions: [priceBelow(9)] },
    };
    const { trades, stats } = runBacktest(bars, strategy, all);
    assert.equal(trades.length, 1);
    assert.deepEqual([trades[0]!.entryPrice, trades[0]!.exitPrice, trades[0]!.reason], [15, 7, "rule"]);
    assert.equal(stats.winRatePct, 0);
    assert.equal(stats.totalReturnPct, Math.round((7 / 15 - 1) * 10000) / 100);
  });

  it("stop loss sells even without an exit rule (gap down fills at the open)", () => {
    const bars = makeBars([10, 12, 12, 10, 9, 9]);
    const strategy: Strategy = {
      entry: { match: "all", conditions: [priceAbove(11)] },
      exit: { match: "all", conditions: [] },
      stopLossPct: 10,
    };
    const { trades } = runBacktest(bars, strategy, all);
    // Bought at 12, stop at 10.80. The next bar opens at 10, below the stop, so it fills at 10.
    assert.equal(trades[0]!.reason, "stopLoss");
    assert.equal(trades[0]!.exitDate, bars[3]!.date);
    assert.equal(trades[0]!.exitPrice, 10);
  });

  // Bars with explicit open / high / low / close.
  const ohlc = (rows: [number, number, number, number][]): DailyBar[] =>
    rows.map(([open, high, low, close], i) => ({ ...makeBars([close])[0]!, date: makeBars(Array(i + 1).fill(0))[i]!.date, open, high, low, close }));
  const buyDay1 = { entry: { match: "all" as const, conditions: [priceAbove(0)] }, exit: { match: "all" as const, conditions: [] } };

  it("stop loss triggers on the day's low and fills at the stop price", () => {
    // Signal day 0 → buy at day 1's open (100). Day 2 dips to 88 intraday but closes at 97.
    const bars = ohlc([[100, 100, 100, 100], [100, 101, 99, 100], [99, 99, 88, 97], [97, 97, 97, 97]]);
    const { trades } = runBacktest(bars, { ...buyDay1, stopLossPct: 10 }, all);
    assert.deepEqual([trades[0]!.reason, trades[0]!.exitDate, trades[0]!.exitPrice], ["stopLoss", bars[2]!.date, 90]);
  });

  it("take profit triggers on the day's high and fills at the target price", () => {
    const bars = ohlc([[100, 100, 100, 100], [100, 101, 99, 100], [101, 107, 100, 102], [102, 102, 102, 102]]);
    const { trades } = runBacktest(bars, { ...buyDay1, takeProfitPct: 5 }, all);
    assert.deepEqual([trades[0]!.reason, trades[0]!.exitPrice], ["takeProfit", 105]);
  });

  it("a gap up past the target fills at the open", () => {
    const bars = ohlc([[100, 100, 100, 100], [100, 101, 99, 100], [110, 112, 109, 111], [111, 111, 111, 111]]);
    const { trades } = runBacktest(bars, { ...buyDay1, takeProfitPct: 5 }, all);
    assert.equal(trades[0]!.exitPrice, 110);
  });

  it("when the stop and the target are both reached on one day, the stop counts", () => {
    const bars = ohlc([[100, 100, 100, 100], [100, 101, 99, 100], [100, 120, 80, 100], [100, 100, 100, 100]]);
    const { trades } = runBacktest(bars, { ...buyDay1, stopLossPct: 10, takeProfitPct: 10 }, all);
    assert.deepEqual([trades[0]!.reason, trades[0]!.exitPrice], ["stopLoss", 90]);
  });

  it("the stop can trigger on the same day the position was bought", () => {
    const bars = ohlc([[100, 100, 100, 100], [100, 101, 85, 95], [95, 95, 95, 95]]);
    const { trades } = runBacktest(bars, { ...buyDay1, stopLossPct: 10 }, all);
    assert.deepEqual([trades[0]!.entryDate, trades[0]!.exitDate, trades[0]!.exitPrice], [bars[1]!.date, bars[1]!.date, 90]);
  });

  it("crossesAbove fires only on the day of the cross", () => {
    const bars = makeBars([10, 10, 12, 13, 14]);
    const strategy: Strategy = {
      entry: { match: "all", conditions: [{ left: { kind: "price" }, op: "crossesAbove", right: { kind: "value", value: 11 } }] },
      exit: { match: "any", conditions: [{ left: { kind: "price" }, op: "above", right: { kind: "value", value: 13.5 } }] },
    };
    const { trades } = runBacktest(bars, strategy, all);
    // Cross at day 2 → buy day 3. Exit fires day 4 (the last day), so it can't fill: still open.
    assert.equal(trades.length, 1);
    assert.equal(trades[0]!.entryPrice, 13);
    assert.equal(trades[0]!.reason, "open");
  });

  it("'any' needs one condition and 'all' needs every condition", () => {
    const bars = makeBars([10, 20, 20, 20]);
    const both = [priceAbove(15), priceAbove(25)];
    const any = runBacktest(bars, { entry: { match: "any", conditions: both }, exit: { match: "all", conditions: [] } }, all);
    const every = runBacktest(bars, { entry: { match: "all", conditions: both }, exit: { match: "all", conditions: [] } }, all);
    assert.equal(any.trades.length, 1);
    assert.equal(every.trades.length, 0);
    assert.equal(every.stats.totalReturnPct, 0);
  });

  it("charges trading costs on both sides", () => {
    const bars = makeBars([10, 12, 12, 12, 8, 12]);
    const strategy: Strategy = {
      entry: { match: "all", conditions: [priceAbove(11)] },
      exit: { match: "all", conditions: [priceBelow(9)] },
    };
    const { stats } = runBacktest(bars, strategy, { ...all, costPct: 1 });
    // Buy at 12 and sell at 12: price unchanged, so the loss is just the two 1% costs.
    assert.equal(stats.totalReturnPct, Math.round((0.99 * 0.99 - 1) * 10000) / 100);
  });

  it("treats missing sentiment as 'condition not met'", () => {
    const bars = makeBars([10, 10, 10, 10]);
    const strategy: Strategy = {
      entry: { match: "all", conditions: [{ left: { kind: "sentiment" }, op: "above", right: { kind: "value", value: 0.3 } }] },
      exit: { match: "all", conditions: [] },
    };
    assert.equal(runBacktest(bars, strategy, all, [null, null, 0.5, 0.5]).trades[0]!.entryDate, bars[3]!.date);
    assert.equal(runBacktest(bars, strategy, all).trades.length, 0);
  });

  it("uses bars before `from` only to warm up indicators", () => {
    const bars = makeBars([1, 2, 3, 4, 5, 6]);
    const strategy: Strategy = {
      entry: { match: "all", conditions: [{ left: { kind: "price" }, op: "above", right: { kind: "sma", period: 3 } }] },
      exit: { match: "all", conditions: [] },
    };
    const result = runBacktest(bars, strategy, { ...all, from: bars[3]!.date });
    assert.equal(result.from, bars[3]!.date);
    assert.equal(result.equity.length, 3);
    assert.equal(result.trades[0]!.entryDate, bars[4]!.date); // signal on day 3 already, thanks to warm-up
  });

  it("measures max drawdown from the highest point", () => {
    const bars = makeBars([10, 20, 10, 15]);
    const hold: Strategy = { entry: { match: "all", conditions: [priceAbove(0)] }, exit: { match: "all", conditions: [] } };
    assert.equal(runBacktest(bars, hold, all).stats.buyHoldMaxDrawdownPct, -50);
  });
});
