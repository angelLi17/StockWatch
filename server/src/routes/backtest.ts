import { Router } from "express";
import { z } from "zod";
import { WatchlistItem } from "../models/WatchlistItem.js";
import { BacktestError, runBacktest, usesSentiment } from "../services/backtest.js";
import { addDays, today } from "../services/dates.js";
import { getDailySentiment, historyReady, newsCoverageStart } from "../services/news.js";
import { getDailyBars } from "../services/prices.js";
import { rollingSentiment } from "../services/sentimentStats.js";

// POST /api/backtest → run a rule-based strategy on one of the user's watchlist symbols.
// See services/backtest.ts for how trades are simulated.
export const backtestRouter = Router();

const period = z.number().int().min(2).max(200);
const operand = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("price") }),
  z.object({ kind: z.literal("sma"), period }),
  z.object({ kind: z.literal("ema"), period }),
  z.object({ kind: z.literal("rsi"), period }),
  z.object({ kind: z.literal("change"), period: z.number().int().min(1).max(200) }),
  z.object({ kind: z.literal("sentiment") }),
  z.object({ kind: z.literal("value"), value: z.number().finite() }),
]);
const condition = z.object({ left: operand, op: z.enum(["above", "below", "crossesAbove", "crossesBelow"]), right: operand });
const group = (min: number) => z.object({ match: z.enum(["all", "any"]), conditions: z.array(condition).min(min).max(6) });
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const backtestSchema = z
  .object({
    ticker: z.string().trim().min(1).max(10).toUpperCase(),
    strategy: z.object({
      entry: group(1),
      exit: group(0),
      stopLossPct: z.number().positive().max(100).nullish(),
      takeProfitPct: z.number().positive().max(10_000).nullish(),
    }),
    from: date,
    to: date,
    initialCash: z.number().positive().max(1e9).default(10_000),
    costPct: z.number().min(0).max(5).default(0.1),
  })
  .refine((b) => b.from < b.to, { message: "The start date must be before the end date." });

backtestRouter.post("/", async (req, res) => {
  const parsed = backtestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid backtest" });
    return;
  }
  const { ticker, strategy, from, to, initialCash, costPct } = parsed.data;

  // Backtests load and cache a lot of data, so they're limited to symbols the user tracks.
  if (!(await WatchlistItem.exists({ uid: req.uid, ticker }))) {
    res.status(404).json({ error: `${ticker} isn't on your watchlist.` });
    return;
  }

  // News sentiment needs the ticker's year of news, which takes a minute to load the first time.
  let sentiment: (number | null)[] | undefined;
  let newsFrom: string | null = null;
  const bars = await getDailyBars(ticker);
  if (bars.length === 0) {
    res.status(503).json({ error: `Couldn't load price history for ${ticker} right now. Try again in a few minutes.` });
    return;
  }
  if (usesSentiment(strategy)) {
    if (!(await historyReady(ticker))) {
      res.status(202).json({ status: "loading" });
      return;
    }
    const days = await getDailySentiment(ticker);
    sentiment = bars.map((b) => rollingSentiment(days, b.date)?.score ?? null);
    newsFrom = await newsCoverageStart(ticker);
  }

  // Skip today's unfinished bar.
  const closed = bars.filter((b) => b.date < today());
  try {
    const result = runBacktest(closed, strategy, { from, to: to < today() ? to : addDays(today(), -1), initialCash, costPct }, sentiment);
    res.json({ status: "ready", ticker, newsFrom, ...result });
  } catch (err) {
    if (err instanceof BacktestError) {
      res.status(400).json({ error: err.message });
      return;
    }
    throw err;
  }
});
