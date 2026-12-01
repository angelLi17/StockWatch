import { BacktestError, runBacktest, type BacktestStats, type SeriesCache, type Strategy } from "./backtest.js";
import type { Series } from "./indicators.js";
import type { DailyBar } from "./prices.js";
import { round2 } from "./sentimentLexicon.js";

// Searches for the strategy settings that did best, honestly: the search only sees the first
// part of the period (training). The best settings are then run on the rest (test), which the
// search never looked at. If a strategy only wins in training, it was luck (overfitting).

export const MAX_COMBINATIONS = 2000;

// One number in the strategy to try a range of values for, e.g.
// { path: "entry.conditions.0.left.period", from: 7, to: 21, step: 7 } → 7, 14, 21.
export interface Sweep {
  path: string;
  from: number;
  to: number;
  step: number;
}

export type Objective = "return" | "riskAdjusted";

export interface OptimizeSettings {
  from: string;
  to: string;
  initialCash: number;
  costPct: number;
  trainPct: number; // share of the period used for the search, e.g. 70
  objective: Objective;
}

type Summary = Pick<BacktestStats, "totalReturnPct" | "maxDrawdownPct" | "tradeCount" | "winRatePct">;

export interface Candidate {
  values: number[]; // one per sweep, in order
  strategy: Strategy; // the full strategy, ready to run
  train: Summary;
  test: Summary;
  other?: Summary; // the same strategy on the second stock, over the same test dates
}

// A second stock to check the results on: same strategy, same unseen test dates, different
// company. Settings that only work on the stock they were tuned on are a warning sign.
export interface OtherStock {
  ticker: string;
  bars: DailyBar[];
  sentiment?: Series;
}

export interface OptimizeResult {
  train: { from: string; to: string; buyHoldReturnPct: number };
  test: { from: string; to: string; buyHoldReturnPct: number };
  combinations: number; // valid combinations tried
  skipped: number; // combinations that weren't valid settings (e.g. a period of 0)
  beatTrain: number; // how many beat buy and hold in training
  beatTest: number; // how many beat buy and hold in the test period
  // Results on the second stock, if one was picked (null if it has no prices for the test dates).
  other: { ticker: string; buyHoldReturnPct: number; beat: number } | null;
  top: Candidate[]; // best in training, best first
}

export function sweepValues(s: Sweep): number[] {
  if (!(s.step > 0) || s.to < s.from) return [s.from];
  const count = Math.floor((s.to - s.from) / s.step + 1e-9) + 1;
  return Array.from({ length: count }, (_, i) => Math.round((s.from + i * s.step) * 1e6) / 1e6);
}

export function countCombinations(sweeps: Sweep[]): number {
  return sweeps.reduce((n, s) => n * sweepValues(s).length, 1);
}

// Returns a copy of `strategy` with the number at `path` replaced. Throws if `path` doesn't
// point at a number, so callers can't sneak in new fields.
export function setAt(strategy: Strategy, path: string, value: number): Strategy {
  const copy = structuredClone(strategy) as unknown as Record<string, unknown>;
  const keys = path.split(".");
  let node: Record<string, unknown> = copy;
  for (const key of keys.slice(0, -1)) {
    const next = node[key];
    if (next === null || typeof next !== "object") throw new BacktestError(`Unknown setting "${path}".`);
    node = next as Record<string, unknown>;
  }
  const last = keys[keys.length - 1]!;
  if (typeof node[last] !== "number") throw new BacktestError(`"${path}" isn't a number in this strategy.`);
  node[last] = value;
  return copy as unknown as Strategy;
}

function* combinations(sweeps: Sweep[]): Generator<number[]> {
  const lists = sweeps.map(sweepValues);
  const index = lists.map(() => 0);
  for (;;) {
    yield index.map((i, k) => lists[k]![i]!);
    let k = lists.length - 1;
    while (k >= 0 && ++index[k]! >= lists[k]!.length) index[k--] = 0;
    if (k < 0) return;
  }
}

function summary(s: BacktestStats): Summary {
  return { totalReturnPct: s.totalReturnPct, maxDrawdownPct: s.maxDrawdownPct, tradeCount: s.tradeCount, winRatePct: s.winRatePct };
}

function score(s: BacktestStats, objective: Objective): number {
  if (objective === "return") return s.totalReturnPct;
  // Return per unit of the worst drop. The floor of 1% stops a strategy that barely traded
  // (and so barely dropped) from scoring infinitely well.
  return s.totalReturnPct / Math.max(1, Math.abs(s.maxDrawdownPct));
}

export function optimize(
  bars: DailyBar[],
  base: Strategy,
  sweeps: Sweep[],
  settings: OptimizeSettings,
  isValid: (s: Strategy) => boolean,
  sentiment?: Series,
  other?: OtherStock,
  topCount = 10,
): OptimizeResult {
  const total = countCombinations(sweeps);
  if (total > MAX_COMBINATIONS) {
    throw new BacktestError(`That's ${total} combinations; the limit is ${MAX_COMBINATIONS}. Use fewer values.`);
  }

  function* candidates(): Generator<Trial> {
    for (const values of combinations(sweeps)) {
      let strategy = base;
      // A sweep can set several numbers to the same value: "a|b" (e.g. MACD's fast length on
      // both the MACD line and its signal line, which must match).
      sweeps.forEach((s, i) => s.path.split("|").forEach((p) => (strategy = setAt(strategy, p, values[i]!))));
      yield { strategy, values };
    }
  }
  return evaluate(bars, candidates(), settings, isValid, sentiment, other, topCount);
}

// ---- Run each candidate on training and test, rank by training -------------------------

interface Trial {
  strategy: Strategy;
  values: number[];
}

function evaluate(
  bars: DailyBar[],
  trials: Iterable<Trial>,
  settings: OptimizeSettings,
  isValid: (s: Strategy) => boolean,
  sentiment: Series | undefined,
  other: OtherStock | undefined,
  topCount: number,
): OptimizeResult {
  // Split the trading days in the range into training and test.
  const inRange = bars.filter((b) => b.date >= settings.from && b.date <= settings.to);
  const split = Math.round(inRange.length * (settings.trainPct / 100));
  if (split < 40 || inRange.length - split < 20) {
    throw new BacktestError("The period is too short to split into training and test. Pick a longer period.");
  }
  const trainRange = { from: inRange[0]!.date, to: inRange[split - 1]!.date };
  const testRange = { from: inRange[split]!.date, to: inRange[inRange.length - 1]!.date };
  const money = { initialCash: settings.initialCash, costPct: settings.costPct };

  const cache: SeriesCache = new Map();
  const otherCache: SeriesCache = new Map(); // indicators differ per stock, so a separate cache
  let otherOk = Boolean(other);
  let otherBuyHold = 0;
  const results: { values: number[]; strategy: Strategy; train: BacktestStats; test: BacktestStats; other?: BacktestStats; score: number }[] = [];
  let skipped = 0;
  let trainBuyHold = 0;
  let testBuyHold = 0;

  for (const { strategy, values } of trials) {
    if (!isValid(strategy)) {
      skipped++;
      continue;
    }
    const train = runBacktest(bars, strategy, { ...trainRange, ...money }, sentiment, cache).stats;
    const test = runBacktest(bars, strategy, { ...testRange, ...money }, sentiment, cache).stats;
    trainBuyHold = train.buyHoldReturnPct;
    testBuyHold = test.buyHoldReturnPct;
    let otherStats: BacktestStats | undefined;
    if (other && otherOk) {
      try {
        otherStats = runBacktest(other.bars, strategy, { ...testRange, ...money }, other.sentiment, otherCache).stats;
        otherBuyHold = otherStats.buyHoldReturnPct;
      } catch (err) {
        if (!(err instanceof BacktestError)) throw err;
        otherOk = false; // no prices for those dates; skip the second stock
      }
    }
    results.push({ values, strategy, train, test, other: otherStats, score: score(train, settings.objective) });
  }
  if (results.length === 0) throw new BacktestError("None of those combinations are valid settings.");

  // Ranked by training only. The test numbers are shown, never used to pick.
  results.sort((a, b) => b.score - a.score || b.train.totalReturnPct - a.train.totalReturnPct);

  return {
    train: { ...trainRange, buyHoldReturnPct: round2(trainBuyHold) },
    test: { ...testRange, buyHoldReturnPct: round2(testBuyHold) },
    combinations: results.length,
    skipped,
    beatTrain: results.filter((r) => r.train.totalReturnPct > r.train.buyHoldReturnPct).length,
    beatTest: results.filter((r) => r.test.totalReturnPct > r.test.buyHoldReturnPct).length,
    other:
      other && otherOk
        ? { ticker: other.ticker, buyHoldReturnPct: round2(otherBuyHold), beat: results.filter((r) => r.other && r.other.totalReturnPct > r.other.buyHoldReturnPct).length }
        : null,
    top: results.slice(0, topCount).map((r) => ({
      values: r.values,
      strategy: r.strategy,
      train: summary(r.train),
      test: summary(r.test),
      ...(otherOk && r.other ? { other: summary(r.other) } : {}),
    })),
  };
}
