import type { Condition, Operand, OperandKind } from '../types'

// One place that describes every indicator the backtester knows: its name, what it's measured
// in, its number settings (with limits) and any choice like "upper / lower band". The rule
// builder and the optimizer both read this list.

// What an indicator is measured in. A condition can only compare two things in the same unit,
// or one thing with a fixed number. Mirrors server/src/services/backtest.ts.
export type Unit = 'price' | 'percent' | 'rsi' | 'macd' | 'volume' | 'sentiment' | 'number'

export interface NumberParam {
  key: string
  label: string // short name, e.g. "days", "fast"
  prefix?: string // shown before the box, e.g. "over"
  default: number
  min: number
  max: number
  step: number
  integer: boolean
}

export interface ChoiceParam {
  key: string
  label: string
  options: { value: string; label: string }[]
  default: string
}

export interface IndicatorInfo {
  kind: OperandKind
  label: string
  unit: Unit
  numbers: NumberParam[]
  choice?: ChoiceParam
}

const days = (def: number, opts: { min?: number; prefix?: string } = {}): NumberParam => ({
  key: 'period',
  label: 'days',
  prefix: opts.prefix,
  default: def,
  min: opts.min ?? 2,
  max: 200,
  step: 1,
  integer: true,
})

export const INDICATORS: IndicatorInfo[] = [
  { kind: 'price', label: 'Price', unit: 'price', numbers: [] },
  { kind: 'sma', label: 'Moving average', unit: 'price', numbers: [days(50)] },
  { kind: 'ema', label: 'Exp. moving average', unit: 'price', numbers: [days(20)] },
  { kind: 'wma', label: 'Weighted moving average', unit: 'price', numbers: [days(50)] },
  {
    kind: 'bollinger',
    label: 'Bollinger band',
    unit: 'price',
    choice: {
      key: 'band',
      label: 'Band',
      default: 'lower',
      options: [
        { value: 'upper', label: 'upper' },
        { value: 'middle', label: 'middle' },
        { value: 'lower', label: 'lower' },
      ],
    },
    numbers: [days(20), { key: 'deviations', label: 'std devs', default: 2, min: 0.5, max: 5, step: 0.5, integer: false }],
  },
  { kind: 'high', label: 'Highest close', unit: 'price', numbers: [days(20, { prefix: 'of previous' })] },
  { kind: 'low', label: 'Lowest close', unit: 'price', numbers: [days(20, { prefix: 'of previous' })] },
  { kind: 'change', label: '% change', unit: 'percent', numbers: [days(5, { min: 1, prefix: 'over' })] },
  { kind: 'rsi', label: 'RSI', unit: 'rsi', numbers: [days(14)] },
  {
    kind: 'macd',
    label: 'MACD',
    unit: 'macd',
    choice: {
      key: 'line',
      label: 'MACD line',
      default: 'macd',
      options: [
        { value: 'macd', label: 'MACD line' },
        { value: 'signal', label: 'signal line' },
        { value: 'histogram', label: 'histogram' },
      ],
    },
    numbers: [
      { key: 'fast', label: 'fast', default: 12, min: 2, max: 200, step: 1, integer: true },
      { key: 'slow', label: 'slow', default: 26, min: 2, max: 200, step: 1, integer: true },
      { key: 'signal', label: 'signal', default: 9, min: 2, max: 200, step: 1, integer: true },
    ],
  },
  { kind: 'volume', label: 'Volume', unit: 'volume', numbers: [] },
  { kind: 'avgVolume', label: 'Average volume', unit: 'volume', numbers: [days(20)] },
  { kind: 'sentiment', label: 'News sentiment', unit: 'sentiment', numbers: [] },
  { kind: 'value', label: 'Number', unit: 'number', numbers: [{ key: 'value', label: 'number', default: 0, min: -1e9, max: 1e9, step: 0.1, integer: false }] },
]

export function indicatorInfo(kind: OperandKind): IndicatorInfo {
  return INDICATORS.find((i) => i.kind === kind)!
}

export const unitOf = (o: Operand): Unit => indicatorInfo(o.kind).unit

// Can `a` be compared with `b`? Same unit, or exactly one of them is a fixed number.
export function compatible(a: Unit, b: Unit): boolean {
  if (a === 'number' && b === 'number') return false
  return a === b || a === 'number' || b === 'number'
}

// The indicators that make sense on the other side of `left`.
export function partnersFor(left: Operand): IndicatorInfo[] {
  const unit = unitOf(left)
  return INDICATORS.filter((i) => compatible(unit, i.unit))
}

// A fresh operand of `kind` with its usual settings. Settings are only kept from `previous` if
// it's the same kind: RSI's 14 days shouldn't carry over to a 50-day moving average.
export function makeOperand(kind: OperandKind, previous?: Operand): Operand {
  const info = indicatorInfo(kind)
  const prev = (previous?.kind === kind ? previous : {}) as Record<string, unknown>
  const out: Record<string, unknown> = { kind }
  if (info.choice) {
    const p = prev[info.choice.key]
    out[info.choice.key] = info.choice.options.some((o) => o.value === p) ? p : info.choice.default
  }
  for (const n of info.numbers) out[n.key] = typeof prev[n.key] === 'number' ? prev[n.key] : n.default
  return out as unknown as Operand
}

// A typical fixed number to compare with something in this unit.
export function defaultNumberFor(unit: Unit): number {
  return { price: 100, percent: -5, rsi: 30, macd: 0, volume: 10_000_000, sentiment: 0.3, number: 0 }[unit]
}

// A sensible thing to compare `left` with, used when the old right side no longer fits.
// Never returns something identical to `left` (that condition could never be true).
export function defaultPartner(left: Operand): Operand {
  switch (unitOf(left)) {
    case 'price':
      return left.kind === 'price' ? { kind: 'sma', period: 50 } : { kind: 'price' }
    case 'macd':
      return left.kind === 'macd' ? { ...left, line: left.line === 'signal' ? 'macd' : 'signal' } : makeOperand('macd')
    case 'volume':
      return left.kind === 'volume' ? { kind: 'avgVolume', period: 20 } : { kind: 'volume' }
    case 'number':
      return { kind: 'rsi', period: 14 }
    default:
      return { kind: 'value', value: defaultNumberFor(unitOf(left)) }
  }
}

export const sameOperand = (a: Operand, b: Operand) => JSON.stringify(a) === JSON.stringify(b)

// What a fixed number means next to an indicator of this unit, e.g. "%" or "(0 – 100)".
export function numberHint(partnerUnit: Unit): { prefix?: string; suffix?: string } {
  switch (partnerUnit) {
    case 'price':
      return { prefix: '$' }
    case 'percent':
      return { suffix: '%' }
    case 'rsi':
      return { suffix: '(0 – 100)' }
    case 'sentiment':
      return { suffix: '(−1 to +1)' }
    case 'volume':
      return { suffix: 'shares' }
    default:
      return {}
  }
}

// "RSI (14 days)", "MACD signal line (12, 26, 9)", "previous 20-day high", "30"
export function describeOperand(o: Operand): string {
  const info = indicatorInfo(o.kind)
  const rec = o as unknown as Record<string, number | string>
  if (o.kind === 'value') return String(o.value)
  if (o.kind === 'high') return `previous ${o.period}-day high`
  if (o.kind === 'low') return `previous ${o.period}-day low`
  if (o.kind === 'change') return `% change over ${o.period} days`
  // Single "days" setting: "Moving average (50 days)"
  if (info.numbers.length === 1 && info.numbers[0]!.label === 'days') return `${info.label} (${rec.period} days)`
  const choice = info.choice ? info.choice.options.find((c) => c.value === rec[info.choice!.key])?.label : undefined
  // "MACD", "MACD signal line", "lower Bollinger band"
  const name = o.kind === 'macd' ? (choice === 'MACD line' ? 'MACD' : `MACD ${choice}`) : choice ? `${choice} ${info.label}` : info.label
  const nums = info.numbers.map((n) => rec[n.key])
  return nums.length ? `${name} (${nums.join(', ')})` : name
}

const COMPARISON_TEXT: Record<Condition['op'], string> = {
  above: 'is above',
  below: 'is below',
  crossesAbove: 'crosses above',
  crossesBelow: 'crosses below',
}

// "RSI (14 days) is below 30"
export function describeCondition(c: Condition): string {
  return `${describeOperand(c.left)} ${COMPARISON_TEXT[c.op]} ${describeOperand(c.right)}`
}

// Why a condition doesn't make sense, or '' if it's fine.
export function conditionProblem(c: Condition): string {
  const [a, b] = [unitOf(c.left), unitOf(c.right)]
  if (a === 'number' && b === 'number') return 'A condition needs at least one indicator, not two numbers.'
  if (!compatible(a, b)) return `"${describeCondition(c)}" compares different kinds of values.`
  if (JSON.stringify(c.left) === JSON.stringify(c.right)) return 'Both sides of this condition are the same, so it can never be true.'
  return ''
}
