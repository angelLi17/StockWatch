// Shapes of the JSON returned by the Express API.

export interface Quote {
  price: number
  change: number
  percentChange: number
  high: number
  low: number
  open: number
  previousClose: number
}

export interface SearchResult {
  ticker: string
  description: string
  type: string
}

// One row of the Symbols table (GET /api/watchlist)
export interface SymbolRow {
  ticker: string
  name: string
  industry: string
  marketCap: number | null
  peRatio: number | null
  quote: Quote | null
}

export type Rating = 'buy' | 'hold' | 'sell'

// One card on the Watchlist page (GET /api/watchlist/analysis)
export interface Analysis {
  ticker: string
  name: string
  rating: Rating
  summary: string
}

export type AlertCondition = 'above' | 'below' | 'percentUp' | 'percentDown'

export interface PriceAlert {
  _id: string
  ticker: string
  name: string
  condition: AlertCondition
  value: number
  delivery: 'email' | 'app'
  status: 'active' | 'triggered'
  triggeredAt?: string
  triggeredPrice?: number
  createdAt: string
}

// News sentiment from Finnhub company news headlines (GET /api/watchlist/sentiment)
export type SentimentSignal = 'buy' | 'hold' | 'sell'

export interface ScoredHeadline {
  headline: string
  source: string
  url: string
  datetime: number
  score: number
}

export interface PastMove {
  avgPct: number
  cases: number
  upCount: number
}

export interface SentimentBand {
  band: [number, number]
  oneDay: PastMove | null
  fiveDay: PastMove | null
}

export type SentimentHistory =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | {
      status: 'ready'
      band: [number, number]
      oneDay: PastMove | null
      fiveDay: PastMove | null
      bands: SentimentBand[] // every sentiment level, most negative first
      baseline: { oneDay: PastMove | null; fiveDay: PastMove | null } // all days, any sentiment
      from: string
      to: string
    }

export interface Sentiment {
  ticker: string
  score: number | null
  signal: SentimentSignal | null
  articleCount: number
  scoredCount: number
  windowDays: number
  headlines: ScoredHeadline[]
  history?: SentimentHistory
  error?: string
}

// Backtester (POST /api/backtest). Mirrors server/src/services/backtest.ts.
export type Operand =
  | { kind: 'price' }
  | { kind: 'sma'; period: number }
  | { kind: 'ema'; period: number }
  | { kind: 'wma'; period: number }
  | { kind: 'rsi'; period: number }
  | { kind: 'change'; period: number }
  | { kind: 'macd'; line: 'macd' | 'signal' | 'histogram'; fast: number; slow: number; signal: number }
  | { kind: 'bollinger'; band: 'upper' | 'middle' | 'lower'; period: number; deviations: number }
  | { kind: 'high'; period: number }
  | { kind: 'low'; period: number }
  | { kind: 'volume' }
  | { kind: 'avgVolume'; period: number }
  | { kind: 'sentiment' }
  | { kind: 'value'; value: number }

export type OperandKind = Operand['kind']
export type Comparison = 'above' | 'below' | 'crossesAbove' | 'crossesBelow'

export interface Condition {
  left: Operand
  op: Comparison
  right: Operand
}

export interface RuleGroup {
  match: 'all' | 'any'
  conditions: Condition[]
}

export interface Strategy {
  entry: RuleGroup
  exit: RuleGroup
  stopLossPct: number | null
  takeProfitPct: number | null
}

export interface BacktestTrade {
  entryDate: string
  entryPrice: number
  exitDate: string
  exitPrice: number
  returnPct: number
  reason: 'rule' | 'stopLoss' | 'takeProfit' | 'open'
}

export interface BacktestResult {
  status: 'ready'
  ticker: string
  from: string
  to: string
  newsFrom: string | null
  stats: {
    finalValue: number
    totalReturnPct: number
    buyHoldReturnPct: number
    maxDrawdownPct: number
    buyHoldMaxDrawdownPct: number
    tradeCount: number
    winRatePct: number | null
    exposurePct: number
  }
  trades: BacktestTrade[]
  equity: { date: string; strategy: number; buyHold: number }[]
}

// Optimizer (POST /api/backtest/optimize). Mirrors server/src/services/optimizer.ts.
export interface Sweep {
  path: string
  from: number
  to: number
  step: number
}

export interface OptimizeSummary {
  totalReturnPct: number
  maxDrawdownPct: number
  tradeCount: number
  winRatePct: number | null
}

export interface OptimizeResult {
  status: 'ready'
  ticker: string
  maxCombinations: number
  train: { from: string; to: string; buyHoldReturnPct: number }
  test: { from: string; to: string; buyHoldReturnPct: number }
  combinations: number
  skipped: number
  beatTrain: number
  beatTest: number
  other: { ticker: string; buyHoldReturnPct: number; beat: number } | null // the second stock, if picked
  top: { values: number[]; strategy: Strategy; train: OptimizeSummary; test: OptimizeSummary; other?: OptimizeSummary }[]
}
