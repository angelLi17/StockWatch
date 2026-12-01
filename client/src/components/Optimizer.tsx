import { useEffect, useMemo, useRef, useState } from 'react'
import { api, getErrorMessage } from '../lib/api'
import { formatPercent } from '../lib/format'
import { indicatorInfo, unitOf, type Unit } from '../lib/indicators'
import type { Operand, OptimizeResult, Strategy, Sweep } from '../types'
import SymbolSearch from './SymbolSearch'
import { Button, ErrorMessage, Select } from './ui'

// "Find the best settings": pick which numbers in the strategy to vary, try every combination
// on the first part of the period (training), then see how the winners did on the rest (test).

const MAX_COMBINATIONS = 2000
const MAX_SWEEPS = 4
const LOADING_POLL_MS = 15_000

const NUMBER_SCALES: Partial<Record<Unit, { min: number; max: number }>> = {
  rsi: { min: 0, max: 100 },
  sentiment: { min: -1, max: 1 },
}

interface Tunable {
  path: string // e.g. "entry.conditions.0.left.period"
  label: string // e.g. "Buy rule: RSI length (days)"
  value: number
  min: number
  max: number
  integer: boolean
}

interface Range {
  on: boolean
  from: number
  to: number
  step: number
}

// Short plain name for what an operand is: "RSI", "Moving average", "MACD signal line",
// "lower Bollinger band".
function shortName(o: Operand): string {
  if (o.kind === 'macd') return o.line === 'macd' ? 'MACD line' : `MACD ${o.line === 'signal' ? 'signal line' : 'histogram'}`
  if (o.kind === 'bollinger') return `${o.band} Bollinger band`
  return indicatorInfo(o.kind).label
}

// What a setting does: "length (days)", "lookback (days)", "fast length", "width (std devs)".
function settingName(o: Operand, key: string): string {
  if (key === 'period') return o.kind === 'high' || o.kind === 'low' || o.kind === 'change' ? 'lookback (days)' : 'length (days)'
  if (key === 'deviations') return 'width (std devs)'
  return `${key} length` // MACD fast / slow / signal
}

// Every number in the strategy that the optimizer could vary, labelled in plain words:
// "Buy rule: RSI length (days)", "Buy rule: RSI buy level", "Sell rule #2: Moving average length (days)".
function tunables(s: Strategy): Tunable[] {
  const out: Tunable[] = []
  for (const [groupKey, groupName] of [
    ['entry', 'Buy'],
    ['exit', 'Sell'],
  ] as const) {
    const conditions = s[groupKey].conditions
    conditions.forEach((c, i) => {
      const rule = `${groupName} rule${conditions.length > 1 ? ` #${i + 1}` : ''}`
      const path = (side: 'left' | 'right', key: string) => `${groupKey}.conditions.${i}.${side}.${key}`

      // "MACD line crosses above MACD signal line": both sides are the same MACD, so its three
      // lengths are listed once and change on both sides together (a linked "a|b" path).
      if (c.left.kind === 'macd' && c.right.kind === 'macd' && c.left.fast === c.right.fast && c.left.slow === c.right.slow && c.left.signal === c.right.signal) {
        for (const n of indicatorInfo('macd').numbers) {
          out.push({
            path: `${path('left', n.key)}|${path('right', n.key)}`,
            label: `${rule}: MACD ${settingName(c.left, n.key)}`,
            value: (c.left as unknown as Record<string, number>)[n.key]!,
            min: n.min,
            max: n.max,
            integer: n.integer,
          })
        }
        return
      }

      // Two of the same indicator ("Moving average crosses above Moving average") are told apart
      // as short / long by their current lengths.
      const sameName = shortName(c.left) === shortName(c.right)
      const lengths = [c.left, c.right].map((o) => (o as unknown as Record<string, number>).period ?? 0)
      const tag = (side: 'left' | 'right') => {
        if (!sameName) return ''
        const [l, r] = lengths
        if (l === r) return side === 'left' ? '1st ' : '2nd '
        return (side === 'left') === l! < r! ? 'short ' : 'long '
      }

      for (const side of ['left', 'right'] as const) {
        const o = c[side]
        const other = c[side === 'left' ? 'right' : 'left']
        const info = indicatorInfo(o.kind)
        const rec = o as unknown as Record<string, number>
        // A fixed number compared with RSI or sentiment only makes sense within that scale.
        const scale = o.kind === 'value' ? NUMBER_SCALES[unitOf(other)] : undefined
        for (const n of info.numbers) {
          // The middle Bollinger band is just the average; its width setting changes nothing.
          if (o.kind === 'bollinger' && o.band === 'middle' && n.key === 'deviations') continue
          const what =
            o.kind === 'value'
              ? `${shortName(other)} ${groupName.toLowerCase()} level${unitOf(other) === 'price' ? ' ($)' : unitOf(other) === 'percent' ? ' (%)' : ''}`
              : `${tag(side)}${tag(side) ? shortName(o).toLowerCase() : shortName(o)} ${settingName(o, n.key)}`
          out.push({
            path: path(side, n.key),
            label: `${rule}: ${what}`,
            value: rec[n.key]!,
            min: scale?.min ?? n.min,
            max: scale?.max ?? n.max,
            integer: n.integer,
          })
        }
      }
    })
  }
  if (s.stopLossPct != null) out.push({ path: 'stopLossPct', label: 'Stop loss (% below buy price)', value: s.stopLossPct, min: 0.5, max: 100, integer: false })
  if (s.takeProfitPct != null) out.push({ path: 'takeProfitPct', label: 'Take profit (% above buy price)', value: s.takeProfitPct, min: 0.5, max: 1000, integer: false })
  return out
}

const round = (n: number) => Math.round(n * 100) / 100

// A sensible starting range around the current value: about half to one and a half times it.
function defaultRange(t: Tunable): Range {
  if (t.integer) {
    const from = Math.max(t.min, Math.round(t.value / 2))
    const to = Math.min(t.max, Math.max(from + 1, Math.round(t.value * 1.5)))
    return { on: false, from, to, step: Math.max(1, Math.round((to - from) / 5)) }
  }
  if (t.value === 0) return { on: false, from: Math.max(t.min, -1), to: Math.min(t.max, 1), step: 0.5 }
  const spread = Math.abs(t.value) / 2
  const from = round(Math.max(t.min, t.value - spread))
  const to = round(Math.min(t.max, t.value + spread))
  return { on: false, from, to, step: round((to - from) / 4) || 0.1 }
}

function valuesIn(r: Range): number {
  if (!(r.step > 0) || r.to < r.from) return 0
  return Math.floor((r.to - r.from) / r.step + 1e-9) + 1
}

// "Test return" with "buy & hold +79.85%" underneath: the benchmark is the same for every row,
// so it's shown once in the header instead of repeated in a column.
function ReturnHeader({ title, buyHold }: { title: string; buyHold: number }) {
  return (
    <th className="px-3 py-3 font-medium">
      {title}
      <div className="mt-0.5 text-xs font-normal whitespace-nowrap">
        buy &amp; hold <span className={signColor(buyHold)}>{formatPercent(buyHold)}</span>
      </div>
    </th>
  )
}

// Green for a gain, red for a loss.
const signColor = (pct: number) => (pct > 0 ? 'text-up' : pct < 0 ? 'text-danger' : '')

const fmtDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString()

interface Props {
  ticker: string
  strategy: Strategy
  from: string
  to: string
  initialCash: number
  costPct: number
  validate: () => string // returns a problem with the other settings, or ''
  onUse: (strategy: Strategy) => void
  tickers: string[] // the watchlist, offered as quick picks for "Also test on"
}

export function Optimizer({ ticker, strategy, from, to, initialCash, costPct, validate, onUse, tickers }: Props) {
  const list = useMemo(() => tunables(strategy), [strategy])
  const [ranges, setRanges] = useState<Record<string, Range>>({})
  const [trainPct, setTrainPct] = useState(70)
  const [objective, setObjective] = useState<'return' | 'riskAdjusted'>('return')
  const [compareTicker, setCompareTicker] = useState('') // '' = none
  const others = tickers.filter((t) => t !== ticker)
  const compare = compareTicker !== ticker ? compareTicker : ''
  const [result, setResult] = useState<{ data: OptimizeResult; labels: string[] } | null>(null)
  const [running, setRunning] = useState(false)
  const [waitingForNews, setWaitingForNews] = useState(false)
  const [error, setError] = useState('')
  const retryTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => () => clearTimeout(retryTimer.current), [])

  // Ranges are remembered per number (its position and what it measures), so switching a
  // condition to a different indicator or preset starts from a fresh default range.
  const keyOf = (t: Tunable) => `${t.path}|${t.label}`
  const rangeFor = (t: Tunable) => ranges[keyOf(t)] ?? defaultRange(t)
  const update = (t: Tunable, patch: Partial<Range>) => setRanges((r) => ({ ...r, [keyOf(t)]: { ...rangeFor(t), ...patch } }))

  const chosen = list.filter((t) => rangeFor(t).on)
  const combos = chosen.reduce((n, t) => n * valuesIn(rangeFor(t)), 1)

  function problem(): string {
    if (chosen.length === 0) return 'Tick at least one number to optimize.'
    if (chosen.length > MAX_SWEEPS) return `Optimize at most ${MAX_SWEEPS} numbers at once.`
    for (const t of chosen) {
      const r = rangeFor(t)
      if (![r.from, r.to, r.step].every(Number.isFinite) || r.step <= 0 || r.to < r.from) return `Check the range for "${t.label}": From must be at most To, and Step above 0.`
      if (r.from < t.min || r.to > t.max) return `"${t.label}" must stay between ${t.min} and ${t.max}.`
      if (t.integer && ![r.from, r.to, r.step].every(Number.isInteger)) return `"${t.label}" needs whole numbers.`
    }
    if (combos > MAX_COMBINATIONS) return `That's ${combos.toLocaleString()} combinations; the limit is ${MAX_COMBINATIONS.toLocaleString()}. Narrow the ranges or raise the steps.`
    return validate()
  }

  async function run() {
    clearTimeout(retryTimer.current)
    const p = problem()
    if (p) {
      setError(p)
      return
    }
    setError('')
    setRunning(true)
    const sweeps: Sweep[] = chosen.map((t) => {
      const { from, to, step } = rangeFor(t)
      return { path: t.path, from, to, step }
    })
    try {
      const { data } = await api.post<OptimizeResult | { status: 'loading' }>('/backtest/optimize', {
        ticker,
        strategy,
        from,
        to,
        initialCash,
        costPct,
        sweeps,
        trainPct,
        objective,
        compareTicker: compare || undefined,
      })
      if (data.status === 'loading') {
        setWaitingForNews(true)
        retryTimer.current = setTimeout(run, LOADING_POLL_MS)
        return
      }
      setWaitingForNews(false)
      setResult({ data, labels: chosen.map((t) => t.label) })
    } catch (err) {
      setWaitingForNews(false)
      setError(getErrorMessage(err))
    } finally {
      setRunning(false)
    }
  }


  const inputClass =
    'w-16 rounded-lg border border-line bg-page px-2 py-1.5 text-sm text-ink focus:border-accent focus:outline-none disabled:opacity-40 sm:w-20'
  const num = (v: number, set: (n: number) => void, label: string, disabled: boolean) => (
    <input
      type="number"
      aria-label={label}
      disabled={disabled}
      value={Number.isFinite(v) ? v : ''}
      onChange={(e) => set(e.target.value === '' ? NaN : Number(e.target.value))}
      className={inputClass}
    />
  )

  return (
    <section className="space-y-5 rounded-xl border border-line p-5 sm:p-7">
      <div>
        <h2 className="text-2xl font-medium">Find the best settings</h2>
        <p className="mt-1 text-sm text-muted">
          Tick up to {MAX_SWEEPS} numbers from your rules (for example the RSI buy and sell levels) and give each a from / to / step range.
          Every combination is tested on the first {trainPct}% of the period (training); the best ones are then checked on the remaining{' '}
          {100 - trainPct}% they never saw (test). Only the test column tells you whether a strategy might really work.
        </p>
      </div>

      {list.length === 0 ? (
        <p className="text-sm text-muted">Your rules have no numbers to vary. Add an indicator with a period, a number, or a stop loss.</p>
      ) : (
        <ul className="space-y-2">
          {list.map((t) => {
            const r = rangeFor(t)
            return (
              <li key={t.path} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line px-3 py-2.5">
                <label className="flex min-w-56 flex-1 items-center gap-2 text-sm">
                  <input type="checkbox" checked={r.on} onChange={(e) => update(t, { on: e.target.checked })} className="h-4 w-4 accent-accent" />
                  <span>
                    {t.label} <span className="text-muted">(now {t.value})</span>
                  </span>
                </label>
                <span className="flex flex-wrap items-center gap-1.5 text-sm text-muted">
                  from {num(r.from, (from) => update(t, { from }), `${t.label} from`, !r.on)}
                  to {num(r.to, (to) => update(t, { to }), `${t.label} to`, !r.on)}
                  step {num(r.step, (step) => update(t, { step }), `${t.label} step`, !r.on)}
                </span>
              </li>
            )
          })}
        </ul>
      )}

      <div className="space-y-2 rounded-lg border border-line px-4 py-3">
        <div>
          <h3 className="font-medium">Compare with another company</h3>
          <p className="text-sm text-muted">
            Optional. The same settings are also run on this company over the same test dates. Search any symbol, or pick one from your
            watchlist.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SymbolSearch onSelect={(r) => setCompareTicker(r.ticker)} className="w-full sm:w-80" />
          {others.map((t) => (
            <button
              key={t}
              onClick={() => setCompareTicker(t)}
              aria-pressed={compare === t}
              className={`rounded-full border px-3 py-1 text-sm font-medium ${
                compare === t ? 'border-accent text-accent' : 'border-line text-muted hover:border-accent hover:text-ink'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
        <p className="text-sm">
          {compare ? (
            <>
              Comparing with <span className="font-medium text-accent">{compare}</span>{' '}
              <button onClick={() => setCompareTicker('')} className="ml-2 text-muted hover:text-danger">
                Remove
              </button>
            </>
          ) : (
            <span className="text-muted">No company picked; results show {ticker} only.</span>
          )}
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <label className="block space-y-1.5">
          <span className="text-sm text-muted">Training share</span>
          <Select value={trainPct} onChange={(e) => setTrainPct(Number(e.target.value))}>
            {[50, 60, 70, 80].map((p) => (
              <option key={p} value={p}>
                First {p}% / last {100 - p}%
              </option>
            ))}
          </Select>
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm text-muted">Rank by</span>
          <Select value={objective} onChange={(e) => setObjective(e.target.value as typeof objective)}>
            <option value="return">Highest return</option>
            <option value="riskAdjusted">Return per worst drop</option>
          </Select>
        </label>
        <div className="space-y-1.5">
          <span className={`block text-sm ${combos > MAX_COMBINATIONS ? 'text-danger' : 'text-muted'}`}>
            {chosen.length ? `${combos.toLocaleString()} combinations` : 'Nothing ticked yet'}
          </span>
          <Button onClick={() => run()} disabled={running || waitingForNews || !ticker} className="px-6 py-2.5 text-base">
            {running ? 'Searching…' : 'Find best settings'}
          </Button>
        </div>
      </div>
      {waitingForNews && <p className="text-sm text-muted">Loading a year of news for {ticker} first. This can take a few minutes…</p>}
      <ErrorMessage message={error} />

      {result && <OptimizeResults result={result.data} labels={result.labels} onUse={onUse} />}
    </section>
  )
}

function OptimizeResults({
  result,
  labels,
  onUse,
}: {
  result: OptimizeResult
  labels: string[]
  onUse: (strategy: Strategy) => void
}) {
  const { train, test } = result
  const pctOf = (n: number) => `${Math.round((n / result.combinations) * 100)}%`
  const best = result.top[0]
  const bestWonTest = best && best.test.totalReturnPct > test.buyHoldReturnPct
  const other = result.other
  const bestWonOther = Boolean(other && best?.other && best.other.totalReturnPct > other.buyHoldReturnPct)

  return (
    <div className="space-y-4 border-t border-line pt-5">
      <div className={`grid gap-3 ${other ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
        <div className="rounded-xl border border-line p-4">
          <div className="text-sm text-muted">
            Training · {fmtDate(train.from)} – {fmtDate(train.to)}
          </div>
          <div className="mt-1 text-lg">
            {result.beatTrain} of {result.combinations} combinations ({pctOf(result.beatTrain)}) beat buy and hold (<span className={signColor(train.buyHoldReturnPct)}>{formatPercent(train.buyHoldReturnPct)}</span>)
          </div>
        </div>
        <div className="rounded-xl border border-line p-4">
          <div className="text-sm text-muted">
            Test (unseen) · {fmtDate(test.from)} – {fmtDate(test.to)}
          </div>
          <div className="mt-1 text-lg">
            {result.beatTest} of {result.combinations} ({pctOf(result.beatTest)}) beat buy and hold (<span className={signColor(test.buyHoldReturnPct)}>{formatPercent(test.buyHoldReturnPct)}</span>)
          </div>
        </div>
        {other && (
          <div className="rounded-xl border border-line p-4">
            <div className="text-sm text-muted">
              {other.ticker} · same test dates
            </div>
            <div className="mt-1 text-lg">
              {other.beat} of {result.combinations} ({pctOf(other.beat)}) beat {other.ticker} buy and hold (<span className={signColor(other.buyHoldReturnPct)}>{formatPercent(other.buyHoldReturnPct)}</span>)
            </div>
          </div>
        )}
      </div>

      {best && (
        <p className={`rounded-lg border px-4 py-3 text-sm ${bestWonTest ? 'border-up/40 text-up' : 'border-line text-muted'}`}>
          {bestWonTest
            ? `The top training pick also beat buy and hold in the test period (${formatPercent(best.test.totalReturnPct)} vs ${formatPercent(test.buyHoldReturnPct)}). That's encouraging, but one test period is still a small sample.`
            : `The top training pick did not beat buy and hold in the test period (${formatPercent(best.test.totalReturnPct)} vs ${formatPercent(test.buyHoldReturnPct)}). Its training result was most likely a good fit to the past, not a real edge.`}
          {other && best.other && (bestWonOther
            ? ` It also beat ${other.ticker} buy and hold over the same dates (${formatPercent(best.other.totalReturnPct)} vs ${formatPercent(other.buyHoldReturnPct)}), so it isn't only tuned to one stock.`
            : ` On ${other.ticker} over the same dates it made ${formatPercent(best.other.totalReturnPct)} vs ${formatPercent(other.buyHoldReturnPct)} for buy and hold.`)}
        </p>
      )}

      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead>
            <tr className="border-b border-line align-top text-muted">
              <th className="px-3 py-3 font-medium">#</th>
              <th className="px-3 py-3 font-medium">Settings</th>
              <ReturnHeader title="Training return" buyHold={train.buyHoldReturnPct} />
              <ReturnHeader title="Test return" buyHold={test.buyHoldReturnPct} />
              <th className="px-3 py-3 font-medium">Test trades</th>
              {other && <ReturnHeader title={`${other.ticker} return`} buyHold={other.buyHoldReturnPct} />}
              <th className="px-3 py-3 text-right font-medium">Try it</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {result.top.map((c, i) => (
              <tr key={i} className="align-top">
                <td className="px-3 py-3 text-muted">{i + 1}</td>
                <td className="px-3 py-3">
                  {c.values.map((v, j) => (
                    <div key={j}>
                      <span className="text-muted">{labels[j]}:</span> {v}
                    </div>
                  ))}
                </td>
                <td className={`px-3 py-3 tabular-nums ${signColor(c.train.totalReturnPct)}`}>{formatPercent(c.train.totalReturnPct)}</td>
                <td className={`px-3 py-3 tabular-nums ${signColor(c.test.totalReturnPct)}`}>{formatPercent(c.test.totalReturnPct)}</td>
                <td className="px-3 py-3 tabular-nums">{c.test.tradeCount}</td>
                {other && (
                  <td className={`px-3 py-3 tabular-nums ${signColor(c.other?.totalReturnPct ?? 0)}`}>
                    {c.other ? formatPercent(c.other.totalReturnPct) : '—'}
                  </td>
                )}
                <td className="px-3 py-3 text-right">
                  <button
                    onClick={() => onUse(c.strategy)}
                    title="Put these numbers into your rules above and run a backtest. Nothing is bought or saved."
                    className="font-medium whitespace-nowrap text-accent hover:underline"
                  >
                    Load &amp; run
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-dim">
        Green is a gain, red is a loss. Under each column heading is buy and hold over the same stretch, so you can see whether the strategy did better than just holding. Ranked by training results only; the test columns are never used to pick.
        {result.skipped > 0 && ` ${result.skipped} combinations weren't valid settings and were skipped.`}
      </p>
    </div>
  )
}
