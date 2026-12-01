import { Router, type Response } from "express";
import { z } from "zod";
import { WatchlistItem } from "../models/WatchlistItem.js";
import { BacktestError, conditionProblem, runBacktest, usesSentiment, type Strategy } from "../services/backtest.js";
import { addDays, today } from "../services/dates.js";
import type { Series } from "../services/indicators.js";
import { getDailySentiment, historyReady, newsCoverageStart } from "../services/news.js";
import { MAX_COMBINATIONS, optimize, type OtherStock } from "../services/optimizer.js";
import { getDailyBars, type DailyBar } from "../services/prices.js";
import { rollingSentiment } from "../services/sentimentStats.js";

// POST /api/backtest           → run a rule-based strategy on one of the user's watchlist symbols.
// POST /api/backtest/optimize  → try ranges of its numbers and find the settings that did best.
// See services/backtest.ts and services/optimizer.ts for how trades are simulated and ranked.
export const backtestRouter = Router();

const period = z.number().int().min(2).max(200);
const operand = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("price") }),
  z.object({ kind: z.literal("sma"), period }),
  z.object({ kind: z.literal("ema"), period }),
  z.object({ kind: z.literal("wma"), period }),
  z.object({ kind: z.literal("rsi"), period }),
  z.object({ kind: z.literal("change"), period: z.number().int().min(1).max(200) }),
  z.object({ kind: z.literal("macd"), line: z.enum(["macd", "signal", "histogram"]), fast: period, slow: period, signal: period }),
  z.object({ kind: z.literal("bollinger"), band: z.enum(["upper", "middle", "lower"]), period, deviations: z.number().positive().max(5) }),
  z.object({ kind: z.literal("high"), period }),
  z.object({ kind: z.literal("low"), period }),
  z.object({ kind: z.literal("volume") }),
  z.object({ kind: z.literal("avgVolume"), period }),
  z.object({ kind: z.literal("sentiment") }),
  z.object({ kind: z.literal("value"), value: z.number().finite() }),
]);
const condition = z
  .object({ left: operand, op: z.enum(["above", "below", "crossesAbove", "crossesBelow"]), right: operand })
  .superRefine((c, ctx) => {
    const problem = conditionProblem(c);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });
const group = (min: number) => z.object({ match: z.enum(["all", "any"]), conditions: z.array(condition).min(min).max(6) });
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const strategySchema = z.object({
  entry: group(1),
  exit: group(0),
  stopLossPct: z.number().positive().max(100).nullish(),
  takeProfitPct: z.number().positive().max(10_000).nullish(),
});

const backtestSchema = z
  .object({
    ticker: z.string().trim().min(1).max(10).toUpperCase(),
    strategy: strategySchema,
    from: date,
    to: date,
    initialCash: z.number().positive().max(1e9).default(10_000),
    costPct: z.number().min(0).max(5).default(0.1),
  })
  .refine((b) => b.from < b.to, { message: "The start date must be before the end date." });

const sweep = z.object({ path: z.string().max(300), from: z.number().finite(), to: z.number().finite(), step: z.number().positive() });
const searchOptions = {
  trainPct: z.number().min(50).max(90).default(70),
  objective: z.enum(["return", "riskAdjusted"]).default("return"),
};

const optimizeSchema = backtestSchema.and(
  z.object({
    sweeps: z.array(sweep).min(1, "Pick at least one number to optimize.").max(4, "Optimize at most 4 numbers at once."),
    compareTicker: z.string().trim().min(1).max(10).toUpperCase().optional(),
    ...searchOptions,
  }),
);

type Loaded = { bars: DailyBar[]; sentiment?: Series; newsFrom: string | null; to: string };

// Shared by both endpoints: checks the watchlist and loads prices (and news, if a rule uses it).
// Responds and returns null if the request can't go ahead yet.
async function load(
  res: Response,
  uid: string | undefined,
  ticker: string,
  strategy: Strategy,
  to: string,
  requireWatchlist = true,
): Promise<Loaded | null> {
  // Backtests load and cache a lot of data, so the main stock must be one the user tracks.
  // The optimizer's "also test on" stock can be any symbol: it's one price download.
  if (requireWatchlist && !(await WatchlistItem.exists({ uid, ticker }))) {
    res.status(404).json({ error: `${ticker} isn't on your watchlist.` });
    return null;
  }

  const bars = await getDailyBars(ticker);
  if (bars.length === 0) {
    res.status(503).json({ error: `Couldn't load price history for ${ticker} right now. Try again in a few minutes.` });
    return null;
  }

  // News sentiment needs the ticker's year of news, which takes a while to load the first time.
  let sentiment: Series | undefined;
  let newsFrom: string | null = null;
  if (usesSentiment(strategy)) {
    if (!(await historyReady(ticker))) {
      res.status(202).json({ status: "loading" });
      return null;
    }
    const days = await getDailySentiment(ticker);
    sentiment = bars.map((b) => rollingSentiment(days, b.date)?.score ?? null);
    newsFrom = await newsCoverageStart(ticker);
  }

  // Skip today's unfinished bar.
  const lastClosed = addDays(today(), -1);
  return { bars: bars.filter((b) => b.date < today()), sentiment, newsFrom, to: to < lastClosed ? to : lastClosed };
}

function sendBacktestError(res: Response, err: unknown) {
  if (err instanceof BacktestError) {
    res.status(400).json({ error: err.message });
    return;
  }
  throw err;
}

backtestRouter.post("/", async (req, res) => {
  const parsed = backtestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid backtest" });
    return;
  }
  const { ticker, strategy, from, to, initialCash, costPct } = parsed.data;
  const loaded = await load(res, req.uid, ticker, strategy, to);
  if (!loaded) return;

  try {
    const result = runBacktest(loaded.bars, strategy, { from, to: loaded.to, initialCash, costPct }, loaded.sentiment);
    res.json({ status: "ready", ticker, newsFrom: loaded.newsFrom, ...result });
  } catch (err) {
    sendBacktestError(res, err);
  }
});

backtestRouter.post("/optimize", async (req, res) => {
  const parsed = optimizeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid optimization" });
    return;
  }
  const { ticker, strategy, from, to, initialCash, costPct, sweeps, trainPct, objective, compareTicker } = parsed.data;
  const loaded = await load(res, req.uid, ticker, strategy, to);
  if (!loaded) return;

  // Optional second stock: the same strategies are also run on it over the same test dates.
  let other: OtherStock | undefined;
  if (compareTicker && compareTicker !== ticker) {
    const otherLoaded = await load(res, req.uid, compareTicker, strategy, to, false);
    if (!otherLoaded) return;
    other = { ticker: compareTicker, bars: otherLoaded.bars, sentiment: otherLoaded.sentiment };
  }

  try {
    // Every combination must still be a valid strategy (e.g. no 0-day averages).
    const isValid = (s: Strategy) => strategySchema.safeParse(s).success;
    const settings = { from, to: loaded.to, initialCash, costPct, trainPct, objective };
    const result = optimize(loaded.bars, strategy, sweeps, settings, isValid, loaded.sentiment, other);
    res.json({ status: "ready", ticker, maxCombinations: MAX_COMBINATIONS, ...result });
  } catch (err) {
    sendBacktestError(res, err);
  }
});
