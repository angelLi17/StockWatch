import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { EquityChart } from '../components/EquityChart'
import { Optimizer } from '../components/Optimizer'
import { RuleBuilder } from '../components/RuleBuilder'
import { Button, DataTable, ErrorMessage, Select } from '../components/ui'
import { api, getErrorMessage } from '../lib/api'
import { conditionProblem, indicatorInfo } from '../lib/indicators'
import { formatPercent, formatPrice } from '../lib/format'
import type { BacktestResult, BacktestTrade, Condition, Operand, Strategy } from '../types'

// Build your own trading rules and see how they would have done in the past.

const LOADING_POLL_MS = 15_000

const rsi14: Operand = { kind: 'rsi', period: 14 }
const num = (value: number): Operand => ({ kind: 'value', value })
const when = (left: Operand, op: Condition['op'], right: Operand): Condition => ({ left, op, right })
const macdLine = (line: 'macd' | 'signal'): Operand => ({ kind: 'macd', line, fast: 12, slow: 26, signal: 9 })
const band = (b: 'upper' | 'middle' | 'lower'): Operand => ({ kind: 'bollinger', band: b, period: 20, deviations: 2 })

const PRESETS: { id: string; name: string; description: string; strategy: Strategy }[] = [
  {
    id: 'trend',
    name: 'Price above average',
    description: 'Own the stock while its price is above its 50-day average; sell when it drops below.',
    strategy: {
      entry: { match: 'all', conditions: [when({ kind: 'price' }, 'above', { kind: 'sma', period: 50 })] },
      exit: { match: 'all', conditions: [when({ kind: 'price' }, 'below', { kind: 'sma', period: 50 })] },
      stopLossPct: null,
      takeProfitPct: null,
    },
  },
  {
    id: 'dip',
    name: 'Buy the dip',
    description: 'Buy after the price falls 5% in a week. Sell at a 5% gain, or cut the loss at 10%.',
    strategy: {
      entry: { match: 'all', conditions: [when({ kind: 'change', period: 5 }, 'below', num(-5))] },
      exit: { match: 'all', conditions: [] },
      stopLossPct: 10,
      takeProfitPct: 5,
    },
  },
  {
    id: 'rsi',
    name: 'RSI',
    description: 'Buy when RSI (14) drops below 30 ("oversold"); sell when it rises above 70 ("overbought").',
    strategy: {
      entry: { match: 'all', conditions: [when(rsi14, 'below', num(30))] },
      exit: { match: 'all', conditions: [when(rsi14, 'above', num(70))] },
      stopLossPct: null,
      takeProfitPct: null,
    },
  },
  {
    id: 'cross',
    name: 'Moving-average crossover',
    description: 'Buy when the 20-day average crosses above the 50-day average; sell when it crosses back below.',
    strategy: {
      entry: { match: 'all', conditions: [when({ kind: 'sma', period: 20 }, 'crossesAbove', { kind: 'sma', period: 50 })] },
      exit: { match: 'all', conditions: [when({ kind: 'sma', period: 20 }, 'crossesBelow', { kind: 'sma', period: 50 })] },
      stopLossPct: null,
      takeProfitPct: null,
    },
  },
  {
    id: 'macd',
    name: 'MACD',
    description: 'Buy when the MACD line (12, 26) crosses above its 9-day signal line; sell when it crosses back below.',
    strategy: {
      entry: { match: 'all', conditions: [when(macdLine('macd'), 'crossesAbove', macdLine('signal'))] },
      exit: { match: 'all', conditions: [when(macdLine('macd'), 'crossesBelow', macdLine('signal'))] },
      stopLossPct: null,
      takeProfitPct: null,
    },
  },
  {
    id: 'bollinger',
    name: 'Bollinger bounce',
    description: 'Buy when the price closes below the lower Bollinger band (20 days, 2 std devs); sell when it gets back above the middle band.',
    strategy: {
      entry: { match: 'all', conditions: [when({ kind: 'price' }, 'below', band('lower'))] },
      exit: { match: 'all', conditions: [when({ kind: 'price' }, 'above', band('middle'))] },
      stopLossPct: null,
      takeProfitPct: null,
    },
  },
  {
    id: 'breakout',
    name: 'Breakout on volume',
    description: 'Buy when the price closes above its previous 20-day high on above-average volume; sell when it closes below its previous 10-day low.',
    strategy: {
      entry: {
        match: 'all',
        conditions: [when({ kind: 'price' }, 'above', { kind: 'high', period: 20 }), when({ kind: 'volume' }, 'above', { kind: 'avgVolume', period: 20 })],
      },
      exit: { match: 'all', conditions: [when({ kind: 'price' }, 'below', { kind: 'low', period: 10 })] },
      stopLossPct: null,
      takeProfitPct: null,
    },
  },
  {
    id: 'news',
    name: 'News sentiment',
    description: 'Buy when the 7-day news score goes above +0.30; sell when it falls below −0.30. News covers the last year only.',
    strategy: {
      entry: { match: 'all', conditions: [when({ kind: 'sentiment' }, 'above', num(0.3))] },
      exit: { match: 'all', conditions: [when({ kind: 'sentiment' }, 'below', num(-0.3))] },
      stopLossPct: null,
      takeProfitPct: null,
    },
  },
]

const RANGES = [
  { id: '1y', label: '1 year', years: 1 },
  { id: '3y', label: '3 years', years: 3 },
  { id: '5y', label: '5 years', years: 5 },
]

function isoDate(d: Date) {
  return d.toISOString().slice(0, 10)
}

function yearsAgo(years: number) {
  const d = new Date()
  d.setFullYear(d.getFullYear() - years)
  return isoDate(d)
}

const usesNews = (s: Strategy) =>
  [...s.entry.conditions, ...s.exit.conditions].some((c) => c.left.kind === 'sentiment' || c.right.kind === 'sentiment')

// Find the first number field the user left blank or made invalid.
function problemWith(s: Strategy): string {
  for (const c of [...s.entry.conditions, ...s.exit.conditions]) {
    const problem = conditionProblem(c)
    if (problem) return problem
  }
  const operands = [...s.entry.conditions, ...s.exit.conditions].flatMap((c) => [c.left, c.right])
  for (const o of operands) {
    const rec = o as unknown as Record<string, number>
    for (const n of indicatorInfo(o.kind).numbers) {
      const v = rec[n.key]!
      if (!Number.isFinite(v)) return 'Fill in every number in your rules.'
      if (v < n.min || v > n.max || (n.integer && !Number.isInteger(v)))
        return `${indicatorInfo(o.kind).label} ${n.label} must be ${n.integer ? 'a whole number ' : ''}between ${n.min} and ${n.max}.`
    }
  }
  if (s.entry.conditions.length === 0) return 'Add at least one Buy condition.'
  if (s.stopLossPct != null && !(s.stopLossPct > 0 && s.stopLossPct <= 100)) return 'Stop loss must be between 0 and 100%.'
  if (s.takeProfitPct != null && !(s.takeProfitPct > 0)) return 'Take profit must be above 0%.'
  return ''
}

export default function BacktestPage() {
  const [tickers, setTickers] = useState<string[] | null>(null)
  const [ticker, setTicker] = useState('')
  const [presetId, setPresetId] = useState('trend')
  const [strategy, setStrategy] = useState<Strategy>(PRESETS[0]!.strategy)
  const [rangeId, setRangeId] = useState('1y')
  const [from, setFrom] = useState(yearsAgo(1))
  const [to, setTo] = useState(isoDate(new Date()))
  const [initialCash, setInitialCash] = useState(10_000)
  const [costPct, setCostPct] = useState(0.1)

  const [result, setResult] = useState<BacktestResult | null>(null)
  const [running, setRunning] = useState(false)
  const [waitingForNews, setWaitingForNews] = useState(false)
  const [error, setError] = useState('')
  const retryTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const resultsRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api
      .get<string[]>('/watchlist/tickers')
      .then(({ data }) => {
        setTickers(data)
        setTicker((t) => t || data[0] || '')
      })
      .catch((err) => setError(getErrorMessage(err)))
    return () => clearTimeout(retryTimer.current)
  }, [])

  function choosePreset(id: string) {
    const preset = PRESETS.find((p) => p.id === id)!
    setPresetId(id)
    setStrategy(preset.strategy)
    if (usesNews(preset.strategy)) chooseRange('1y')
  }

  function editStrategy(next: Strategy) {
    setPresetId('custom')
    setStrategy(next)
  }

  function chooseRange(id: string) {
    const range = RANGES.find((r) => r.id === id)
    setRangeId(id)
    if (range) {
      setFrom(yearsAgo(range.years))
      setTo(isoDate(new Date()))
    }
  }

  function settingsProblem(s: Strategy = strategy) {
    return (
      problemWith(s) ||
      (!(initialCash > 0) ? 'Starting cash must be above $0.' : '') ||
      (!(costPct >= 0 && costPct <= 5) ? 'Trading cost must be between 0 and 5%.' : '') ||
      (from >= to ? 'The start date must be before the end date.' : '')
    )
  }

  // `s` lets the optimizer's "Load & run" run its settings right away, before state updates land.
  async function run(s: Strategy = strategy) {
    clearTimeout(retryTimer.current)
    const problem = settingsProblem(s)
    if (problem) {
      setError(problem)
      return
    }

    setError('')
    setRunning(true)
    try {
      const response = await api.post<BacktestResult | { status: 'loading' }>('/backtest', { ticker, strategy: s, from, to, initialCash, costPct })
      if (response.data.status === 'loading') {
        // The server is fetching a year of news for this ticker; try again shortly.
        setWaitingForNews(true)
        retryTimer.current = setTimeout(() => run(s), LOADING_POLL_MS)
        return
      }
      setWaitingForNews(false)
      setResult(response.data)
      resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    } catch (err) {
      setWaitingForNews(false)
      setError(getErrorMessage(err))
    } finally {
      setRunning(false)
    }
  }

  if (tickers === null && !error) return <p className="text-muted">Loading…</p>

  if (tickers?.length === 0) {
    return (
      <div className="space-y-4">
        <h1 className="text-4xl font-bold">Backtest</h1>
        <p className="text-muted">
          Add a symbol on the{' '}
          <Link to="/symbols" className="text-accent hover:underline">
            Symbols
          </Link>{' '}
          page first, then come back to test a strategy on it.
        </p>
      </div>
    )
  }

  const preset = PRESETS.find((p) => p.id === presetId)
  const newsRule = usesNews(strategy)

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-4xl font-bold">Backtest</h1>
        <p className="mt-2 text-muted">Build buy and sell rules, then see how they would have done in the past compared with just holding the stock.</p>
      </div>

      {/* 1. What to test on */}
      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Symbol">
          <Select value={ticker} onChange={(e) => setTicker(e.target.value)} className="w-full">
            {tickers?.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </Select>
        </Field>
        <Field label="Period">
          <Select value={rangeId} onChange={(e) => chooseRange(e.target.value)} className="w-full">
            {RANGES.map((r) => (
              <option key={r.id} value={r.id}>
                Last {r.label}
              </option>
            ))}
            <option value="custom">Custom dates</option>
          </Select>
        </Field>
        <Field label="Starting cash ($)">
          <NumberInput value={initialCash} onChange={setInitialCash} step={1000} />
        </Field>
        <Field label="Cost per trade (%)">
          <NumberInput value={costPct} onChange={setCostPct} step={0.05} />
        </Field>
        {rangeId === 'custom' && (
          <>
            <Field label="From">
              <DateInput value={from} onChange={setFrom} />
            </Field>
            <Field label="To">
              <DateInput value={to} onChange={setTo} />
            </Field>
          </>
        )}
      </section>

      {/* 2. Strategy */}
      <section className="space-y-6 rounded-xl border border-line p-5 sm:p-7">
        <div className="space-y-3">
          <h2 className="text-2xl font-medium">Strategy</h2>
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                onClick={() => choosePreset(p.id)}
                aria-pressed={presetId === p.id}
                className={`rounded-full border px-4 py-1.5 text-sm font-medium transition-colors ${
                  presetId === p.id ? 'border-accent text-accent' : 'border-line text-muted hover:text-ink'
                }`}
              >
                {p.name}
              </button>
            ))}
            {presetId === 'custom' && <span className="rounded-full border border-accent px-4 py-1.5 text-sm font-medium text-accent">Custom</span>}
          </div>
          <p className="text-sm text-muted">{preset ? preset.description : 'Your own rules. Pick a preset above to start over.'}</p>
        </div>

        <RuleBuilder title="Buy" group={strategy.entry} onChange={(entry) => editStrategy({ ...strategy, entry })} emptyHint="Add at least one condition." />
        <RuleBuilder
          title="Sell"
          group={strategy.exit}
          onChange={(exit) => editStrategy({ ...strategy, exit })}
          emptyHint="No sell rule: only the stop loss or take profit below will sell."
        />

        <div className="flex flex-wrap gap-6">
          <OptionalPercent label="Stop loss" hint="Sells during the day as soon as the price falls this far below what you paid" value={strategy.stopLossPct} onChange={(stopLossPct) => editStrategy({ ...strategy, stopLossPct })} />
          <OptionalPercent label="Take profit" hint="Sells during the day as soon as the price rises this far above what you paid" value={strategy.takeProfitPct} onChange={(takeProfitPct) => editStrategy({ ...strategy, takeProfitPct })} />
        </div>

        {newsRule && (
          <p className="text-sm text-muted">News sentiment only covers about the last year. Before that, news conditions are never true.</p>
        )}

        <div className="flex flex-wrap items-center gap-4">
          <Button onClick={() => run()} disabled={running || waitingForNews || !ticker} className="px-6 py-2.5 text-base">
            {running ? 'Running…' : 'Run backtest'}
          </Button>
          {waitingForNews && <span className="text-sm text-muted">Loading a year of news for {ticker}. The first time can take a few minutes for widely covered stocks…</span>}
        </div>
        <ErrorMessage message={error} />
      </section>

      <div ref={resultsRef} className="scroll-mt-6">
        {result && <Results result={result} />}
      </div>

      <Optimizer
        ticker={ticker}
        tickers={tickers ?? []}
        strategy={strategy}
        from={from}
        to={to}
        initialCash={initialCash}
        costPct={costPct}
        validate={() => settingsProblem()}
        onUse={(s) => {
          editStrategy(s)
          run(s)
        }}
      />

      <p className="text-xs text-dim">
        Rules are checked at each day's close and trades happen at the next day's open. Stop loss and take profit act like real orders: they trigger during the day when the day's low or high reaches them (at the open if the stock gaps past them; if both are reached on one day, the stop is assumed first). Long only: fully invested or fully in cash. Prices are adjusted for splits
        and dividends. Past results don't predict future returns. Not investment advice.
      </p>
    </div>
  )
}

function Results({ result }: { result: BacktestResult }) {
  const { stats } = result
  const beat = stats.totalReturnPct - stats.buyHoldReturnPct
  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-2xl font-medium">
          Results for {result.ticker}
        </h2>
        <p className="text-sm text-muted">
          {new Date(`${result.from}T00:00:00`).toLocaleDateString()} – {new Date(`${result.to}T00:00:00`).toLocaleDateString()}.{' '}
          {beat >= 0 ? 'Beat' : 'Trailed'} buy and hold by {Math.abs(beat).toFixed(2)} percentage points.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Strategy return" value={formatPercent(stats.totalReturnPct)} tone={stats.totalReturnPct} sub={`Ends at ${formatPrice(stats.finalValue)}`} />
        <Stat label="Buy and hold" value={formatPercent(stats.buyHoldReturnPct)} tone={stats.buyHoldReturnPct} sub="Bought on day one" />
        <Stat
          label="Worst drop"
          value={formatPercent(stats.maxDrawdownPct)}
          tone={stats.maxDrawdownPct}
          sub={`Buy and hold: ${formatPercent(stats.buyHoldMaxDrawdownPct)}`}
        />
        <Stat
          label="Trades"
          value={String(stats.tradeCount)}
          sub={`${stats.winRatePct === null ? 'No finished trades' : `${stats.winRatePct.toFixed(0)}% won`} · invested ${stats.exposurePct.toFixed(0)}% of days`}
        />
      </div>

      <div className="rounded-xl border border-line p-4 sm:p-6">
        <EquityChart points={result.equity} />
      </div>

      <TradeTable trades={result.trades} />
    </section>
  )
}

const REASONS: Record<BacktestTrade['reason'], string> = {
  rule: 'Sell rule',
  stopLoss: 'Stop loss',
  takeProfit: 'Take profit',
  open: 'Still held',
}

function TradeTable({ trades }: { trades: BacktestTrade[] }) {
  if (trades.length === 0) return <p className="text-muted">The buy rule never triggered in this period, so the strategy stayed in cash.</p>
  const fmt = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString()
  return (
    <DataTable head={['Bought', 'Price', 'Sold', 'Price', 'Return', 'Exit']}>
      {[...trades].reverse().map((t) => (
        <tr key={t.entryDate} className="whitespace-nowrap">
          <td>{fmt(t.entryDate)}</td>
          <td>{formatPrice(t.entryPrice)}</td>
          <td>{t.reason === 'open' ? '—' : fmt(t.exitDate)}</td>
          <td>{t.reason === 'open' ? <span className="text-muted">{formatPrice(t.exitPrice)} now</span> : formatPrice(t.exitPrice)}</td>
          <td className={t.returnPct >= 0 ? 'text-up' : 'text-danger'}>{formatPercent(t.returnPct)}</td>
          <td className="text-muted">{REASONS[t.reason]}</td>
        </tr>
      ))}
    </DataTable>
  )
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: number }) {
  const color = tone === undefined || tone === 0 ? '' : tone > 0 ? 'text-up' : 'text-danger'
  return (
    <div className="rounded-xl border border-line p-4">
      <div className="text-sm text-muted">{label}</div>
      <div className={`mt-1 text-2xl font-bold tabular-nums ${color}`}>{value}</div>
      <div className="mt-1 text-xs text-muted">{sub}</div>
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm text-muted">{label}</span>
      {children}
    </label>
  )
}

const TODAY = isoDate(new Date())

const inputClass ='w-full rounded-lg border border-line bg-page px-3 py-2.5 text-ink focus:border-accent focus:outline-none [color-scheme:dark]'

function NumberInput({ value, onChange, step }: { value: number; onChange: (n: number) => void; step: number }) {
  return (
    <input
      type="number"
      min={0}
      step={step}
      value={Number.isFinite(value) ? value : ''}
      onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
      className={inputClass}
    />
  )
}

function DateInput({ value, onChange }: { value: string; onChange: (d: string) => void }) {
  return <input type="date" value={value} max={TODAY} onChange={(e) => onChange(e.target.value)} className={inputClass} />
}

function OptionalPercent({ label, hint, value, onChange }: { label: string; hint: string; value: number | null; onChange: (v: number | null) => void }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm text-muted">{label} (%)</span>
      <input
        type="number"
        min={0}
        step={1}
        placeholder="Off"
        title={hint}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
        className={`${inputClass} w-32`}
      />
      <span className="block max-w-56 text-xs text-dim">{hint}</span>
    </label>
  )
}
