import type { Comparison, Condition, Operand, OperandKind, RuleGroup } from '../types'

// Editor for a list of conditions like "RSI (14) is below 30", used for the Buy and Sell rules.

const KINDS: { kind: OperandKind; label: string }[] = [
  { kind: 'price', label: 'Price' },
  { kind: 'sma', label: 'Moving average' },
  { kind: 'ema', label: 'Exp. moving average' },
  { kind: 'rsi', label: 'RSI' },
  { kind: 'change', label: '% change' },
  { kind: 'sentiment', label: 'News sentiment' },
  { kind: 'value', label: 'Number' },
]

const COMPARISONS: { op: Comparison; label: string }[] = [
  { op: 'above', label: 'is above' },
  { op: 'below', label: 'is below' },
  { op: 'crossesAbove', label: 'crosses above' },
  { op: 'crossesBelow', label: 'crosses below' },
]

const DEFAULT_PERIOD: Partial<Record<OperandKind, number>> = { sma: 50, ema: 20, rsi: 14, change: 5 }

function makeOperand(kind: OperandKind, previous?: Operand): Operand {
  switch (kind) {
    case 'price':
    case 'sentiment':
      return { kind }
    case 'value':
      return { kind, value: previous?.kind === 'value' ? previous.value : 0 }
    default:
      return { kind, period: previous && 'period' in previous ? previous.period : DEFAULT_PERIOD[kind]! }
  }
}

const fieldClass =
  'rounded-lg border border-line bg-page px-2.5 py-2 text-sm text-ink focus:border-accent focus:outline-none'

function NumberField({ value, onChange, label, step, className = 'w-20' }: { value: number; onChange: (n: number) => void; label: string; step?: number; className?: string }) {
  return (
    <input
      type="number"
      aria-label={label}
      value={Number.isFinite(value) ? value : ''}
      step={step ?? 1}
      onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
      className={`${fieldClass} ${className}`}
    />
  )
}

function OperandField({ value, onChange, side }: { value: Operand; onChange: (o: Operand) => void; side: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <select
        aria-label={`${side} indicator`}
        value={value.kind}
        onChange={(e) => onChange(makeOperand(e.target.value as OperandKind, value))}
        className={fieldClass}
      >
        {KINDS.map((k) => (
          <option key={k.kind} value={k.kind}>
            {k.label}
          </option>
        ))}
      </select>
      {'period' in value && (
        <span className="flex items-center gap-1 text-sm text-muted">
          <NumberField label={`${side} period in days`} value={value.period} onChange={(period) => onChange({ ...value, period })} className="w-16" />
          days
        </span>
      )}
      {value.kind === 'value' && (
        <NumberField label={`${side} number`} value={value.value} step={0.1} onChange={(n) => onChange({ kind: 'value', value: n })} className="w-24" />
      )}
    </div>
  )
}

export function RuleBuilder({ title, group, onChange, emptyHint }: { title: string; group: RuleGroup; onChange: (g: RuleGroup) => void; emptyHint: string }) {
  const update = (i: number, c: Condition) => onChange({ ...group, conditions: group.conditions.map((old, j) => (j === i ? c : old)) })
  const remove = (i: number) => onChange({ ...group, conditions: group.conditions.filter((_, j) => j !== i) })
  const add = () =>
    onChange({
      ...group,
      conditions: [...group.conditions, { left: { kind: 'price' }, op: 'above', right: { kind: 'sma', period: 50 } }],
    })

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-lg">
        <span className="font-medium">{title} when</span>
        <select
          aria-label={`${title}: match all or any`}
          value={group.match}
          onChange={(e) => onChange({ ...group, match: e.target.value as RuleGroup['match'] })}
          className={fieldClass}
        >
          <option value="all">all</option>
          <option value="any">any</option>
        </select>
        <span className="font-medium">of these are true:</span>
      </div>

      {group.conditions.length === 0 && <p className="text-sm text-muted">{emptyHint}</p>}

      <ul className="space-y-2">
        {group.conditions.map((c, i) => (
          <li key={i} className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2.5">
            <OperandField side="Left" value={c.left} onChange={(left) => update(i, { ...c, left })} />
            <select
              aria-label="Comparison"
              value={c.op}
              onChange={(e) => update(i, { ...c, op: e.target.value as Comparison })}
              className={fieldClass}
            >
              {COMPARISONS.map((o) => (
                <option key={o.op} value={o.op}>
                  {o.label}
                </option>
              ))}
            </select>
            <OperandField side="Right" value={c.right} onChange={(right) => update(i, { ...c, right })} />
            <button
              onClick={() => remove(i)}
              aria-label="Remove condition"
              title="Remove condition"
              className="ml-auto rounded px-2 text-xl leading-none text-dim hover:text-danger"
            >
              ×
            </button>
          </li>
        ))}
      </ul>

      {group.conditions.length < 6 && (
        <button onClick={add} className="text-sm font-medium text-accent hover:underline">
          + Add condition
        </button>
      )}
    </div>
  )
}
