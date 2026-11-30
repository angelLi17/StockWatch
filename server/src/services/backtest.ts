import { ema, percentChange, rsi, sma, type Series } from "./indicators.js";
import type { DailyBar } from "./prices.js";
import { round2 } from "./sentimentLexicon.js";

// A general rule-based backtester. A strategy is a set of entry conditions and exit conditions
// built from indicators ("RSI(14) below 30", "SMA(20) crosses above SMA(50)", ...).
//
// How trading works, so results can't peek at the future:
// - Conditions are checked with data known at each day's close.
// - The trade happens at the NEXT day's open price.
// - Long only: either fully invested or fully in cash. No short selling, no leverage.

export type Operand =
  | { kind: "price" } // the day's close
  | { kind: "sma"; period: number }
  | { kind: "ema"; period: number }
  | { kind: "rsi"; period: number }
  | { kind: "change"; period: number } // % change over `period` days
  | { kind: "sentiment" } // 7-day news sentiment, -1..+1
  | { kind: "value"; value: number }; // a fixed number

export type Comparison = "above" | "below" | "crossesAbove" | "crossesBelow";

export interface Condition {
  left: Operand;
  op: Comparison;
  right: Operand;
}

export interface RuleGroup {
  match: "all" | "any";
  conditions: Condition[];
}

export interface Strategy {
  entry: RuleGroup;
  exit: RuleGroup; // may be empty: then only the stop loss / take profit (or the end date) sells
  stopLossPct?: number | null; // sell if the close falls this % below the buy price
  takeProfitPct?: number | null; // sell if the close rises this % above the buy price
}

export interface BacktestSettings {
  from: string; // YYYY-MM-DD, inclusive
  to: string; // YYYY-MM-DD, inclusive
  initialCash: number;
  costPct: number; // charged on every buy and every sell, e.g. 0.1 = 0.1%
}

export type ExitReason = "rule" | "stopLoss" | "takeProfit" | "open";

export interface Trade {
  entryDate: string;
  entryPrice: number;
  exitDate: string; // for an open trade: the last day, valued at its close
  exitPrice: number;
  returnPct: number; // after trading costs
  reason: ExitReason;
}

export interface EquityPoint {
  date: string;
  strategy: number;
  buyHold: number;
}

export interface BacktestStats {
  finalValue: number;
  totalReturnPct: number;
  buyHoldReturnPct: number;
  maxDrawdownPct: number; // biggest fall from a previous high, as a negative %
  buyHoldMaxDrawdownPct: number;
  tradeCount: number;
  winRatePct: number | null; // share of finished trades that made money
  exposurePct: number; // share of days the strategy was invested
}

export interface BacktestResult {
  from: string;
  to: string;
  stats: BacktestStats;
  trades: Trade[];
  equity: EquityPoint[];
}

export class BacktestError extends Error {}

export function usesSentiment(strategy: Strategy): boolean {
  return [...strategy.entry.conditions, ...strategy.exit.conditions].some(
    (c) => c.left.kind === "sentiment" || c.right.kind === "sentiment",
  );
}

// ---- Indicator values ---------------------------------------------------------------------

function operandKey(o: Operand): string {
  return "period" in o ? `${o.kind}:${o.period}` : o.kind === "value" ? `value:${o.value}` : o.kind;
}

function computeSeries(o: Operand, closes: number[], sentiment: Series | undefined): Series {
  switch (o.kind) {
    case "price":
      return closes;
    case "sma":
      return sma(closes, o.period);
    case "ema":
      return ema(closes, o.period);
    case "rsi":
      return rsi(closes, o.period);
    case "change":
      return percentChange(closes, o.period);
    case "sentiment":
      return sentiment ?? closes.map(() => null);
    case "value":
      return closes.map(() => o.value);
  }
}

// ---- Conditions ---------------------------------------------------------------------------

type Lookup = (o: Operand) => Series;

// A condition with a missing value (not enough history yet, or no news that week) is false.
function check(c: Condition, i: number, get: Lookup): boolean {
  const left = get(c.left);
  const right = get(c.right);
  const l = left[i];
  const r = right[i];
  if (l == null || r == null) return false;
  if (c.op === "above") return l > r;
  if (c.op === "below") return l < r;

  const lPrev = left[i - 1];
  const rPrev = right[i - 1];
  if (lPrev == null || rPrev == null) return false;
  if (c.op === "crossesAbove") return lPrev <= rPrev && l > r;
  return lPrev >= rPrev && l < r;
}

function matches(group: RuleGroup, i: number, get: Lookup): boolean {
  if (group.conditions.length === 0) return false;
  return group.match === "all"
    ? group.conditions.every((c) => check(c, i, get))
    : group.conditions.some((c) => check(c, i, get));
}

// ---- Stats --------------------------------------------------------------------------------

function maxDrawdown(values: number[]): number {
  let peak = -Infinity;
  let worst = 0;
  for (const v of values) {
    peak = Math.max(peak, v);
    worst = Math.min(worst, v / peak - 1);
  }
  return round2(worst * 100);
}

// ---- The simulation -----------------------------------------------------------------------

// `bars` are oldest first and may start well before `from`, so indicators have history to warm
// up on. `sentiment` (optional) holds the 7-day news score for each bar.
export function runBacktest(bars: DailyBar[], strategy: Strategy, settings: BacktestSettings, sentiment?: Series): BacktestResult {
  const start = bars.findIndex((b) => b.date >= settings.from);
  let end = -1;
  for (let i = bars.length - 1; i >= 0; i--) {
    if (bars[i]!.date <= settings.to) {
      end = i;
      break;
    }
  }
  if (start < 0 || end - start < 1) throw new BacktestError("Not enough price history in that date range.");

  const closes = bars.map((b) => b.close);
  const cache = new Map<string, Series>();
  const get: Lookup = (o) => {
    const key = operandKey(o);
    let series = cache.get(key);
    if (!series) {
      series = computeSeries(o, closes, sentiment);
      cache.set(key, series);
    }
    return series;
  };

  const cost = settings.costPct / 100;
  let cash = settings.initialCash;
  let shares = 0;
  let entry: { date: string; price: number; spent: number } | null = null;
  let pending: { side: "buy" } | { side: "sell"; reason: ExitReason } | null = null;
  let investedDays = 0;

  const trades: Trade[] = [];
  const equity: EquityPoint[] = [];
  const holdShares = (settings.initialCash * (1 - cost)) / bars[start]!.open;

  for (let i = start; i <= end; i++) {
    const bar = bars[i]!;

    // 1. Fill yesterday's order at today's open.
    if (pending?.side === "buy") {
      const spent = cash;
      shares = (cash * (1 - cost)) / bar.open;
      cash = 0;
      entry = { date: bar.date, price: bar.open, spent };
    } else if (pending?.side === "sell" && entry) {
      cash = shares * bar.open * (1 - cost);
      trades.push({
        entryDate: entry.date,
        entryPrice: entry.price,
        exitDate: bar.date,
        exitPrice: bar.open,
        returnPct: round2((cash / entry.spent - 1) * 100),
        reason: pending.reason,
      });
      shares = 0;
      entry = null;
    }
    pending = null;

    // 2. Value the account at today's close.
    if (shares > 0) investedDays++;
    equity.push({ date: bar.date, strategy: cash + shares * bar.close, buyHold: holdShares * bar.close });

    // 3. Decide tomorrow's order from today's close. (Nothing to decide on the last day.)
    if (i === end) break;
    if (entry) {
      const movePct = (bar.close / entry.price - 1) * 100;
      if (strategy.stopLossPct != null && movePct <= -strategy.stopLossPct) pending = { side: "sell", reason: "stopLoss" };
      else if (strategy.takeProfitPct != null && movePct >= strategy.takeProfitPct) pending = { side: "sell", reason: "takeProfit" };
      else if (matches(strategy.exit, i, get)) pending = { side: "sell", reason: "rule" };
    } else if (matches(strategy.entry, i, get)) {
      pending = { side: "buy" };
    }
  }

  // A position still held at the end is shown as an open trade, valued at the last close.
  const last = bars[end]!;
  if (entry) {
    trades.push({
      entryDate: entry.date,
      entryPrice: entry.price,
      exitDate: last.date,
      exitPrice: last.close,
      returnPct: round2(((shares * last.close) / entry.spent - 1) * 100),
      reason: "open",
    });
  }

  const finalValue = equity[equity.length - 1]!.strategy;
  const finished = trades.filter((t) => t.reason !== "open");
  return {
    from: bars[start]!.date,
    to: last.date,
    stats: {
      finalValue: round2(finalValue),
      totalReturnPct: round2((finalValue / settings.initialCash - 1) * 100),
      buyHoldReturnPct: round2((equity[equity.length - 1]!.buyHold / settings.initialCash - 1) * 100),
      maxDrawdownPct: maxDrawdown(equity.map((e) => e.strategy)),
      buyHoldMaxDrawdownPct: maxDrawdown(equity.map((e) => e.buyHold)),
      tradeCount: trades.length,
      winRatePct: finished.length ? round2((finished.filter((t) => t.returnPct > 0).length / finished.length) * 100) : null,
      exposurePct: round2((investedDays / equity.length) * 100),
    },
    trades,
    equity: equity.map((e) => ({ date: e.date, strategy: round2(e.strategy), buyHold: round2(e.buyHold) })),
  };
}
