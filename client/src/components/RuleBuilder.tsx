import {
  compatible,
  conditionProblem,
  defaultNumberFor,
  defaultPartner,
  INDICATORS,
  indicatorInfo,
  makeOperand,
  numberHint,
  partnersFor,
  sameOperand,
  unitOf,
  type IndicatorInfo,
} from '../lib/indicators'
import type { Comparison, Condition, Operand, OperandKind, RuleGroup } from '../types'

// Editor for a list of conditions like "RSI (14 days) is below 30", used for the Buy and Sell
// rules. The right-hand side only offers things measured in the same unit as the left (or a
// fixed number), so you can't build "price is below % change".

const COMPARISONS: { op: Comparison; label: string }[] = [
  { op: 'above', label: 'is above' },
  { op: 'below', label: 'is below' },
  { op: 'crossesAbove', label: 'crosses above' },
  { op: 'crossesBelow', label: 'crosses below' },
]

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

function OperandField({
  value,
  onChange,
  side,
  options,
  partner,
}: {
  value: Operand
  onChange: (o: Operand) => void
  side: string
  options: IndicatorInfo[]
  partner: Operand // the other side of the condition, for the number's unit hint
}) {
  const info = indicatorInfo(value.kind)
  const rec = value as unknown as Record<string, number | string>
  const set = (key: string, v: number | string) => onChange({ ...value, [key]: v } as Operand)
  const hint = numberHint(unitOf(partner))

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <select
        aria-label={`${side} indicator`}
        value={value.kind}
        onChange={(e) => onChange(makeOperand(e.target.value as OperandKind, value))}
        className={fieldClass}
      >
        {options.map((k) => (
          <option key={k.kind} value={k.kind}>
            {k.label}
          </option>
        ))}
      </select>
      {info.choice && (
        <select aria-label={`${side} ${info.choice.label}`} value={String(rec[info.choice.key])} onChange={(e) => set(info.choice!.key, e.target.value)} className={fieldClass}>
          {info.choice.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
      {info.numbers.map((n) =>
        value.kind === 'value' ? (
          <span key={n.key} className="flex items-center gap-1 text-sm text-muted">
            {hint.prefix}
            <NumberField label={`${side} number`} value={Number(rec[n.key])} step={n.step} onChange={(v) => set(n.key, v)} className="w-24" />
            {hint.suffix}
          </span>
        ) : (
          <span key={n.key} className="flex items-center gap-1 text-sm text-muted">
            {n.prefix}
            <NumberField label={`${side} ${n.label}`} value={Number(rec[n.key])} step={n.step} onChange={(v) => set(n.key, v)} className="w-16" />
            {n.label}
          </span>
        ),
      )}
    </div>
  )
}

function ConditionRow({ condition: c, onChange, onRemove }: { condition: Condition; onChange: (c: Condition) => void; onRemove: () => void }) {
  // Changing the left side to a different unit makes the right side meaningless (dollars vs
  // percent), and an old fixed number would be too (RSI's 30 isn't a sensible price), so
  // swap in a sensible partner. Same unit: keep what the user had.
  function setLeft(left: Operand) {
    const unitChanged = unitOf(left) !== unitOf(c.left)
    const keep =
      compatible(unitOf(left), unitOf(c.right)) && !(unitChanged && c.right.kind === 'value') && !sameOperand(left, c.right)
    const right = keep ? c.right : defaultPartner(left)
    // A fixed number on the left gets a value that fits what it's compared with (RSI → 30).
    if (left.kind === 'value' && c.left.kind !== 'value') left = { kind: 'value', value: defaultNumberFor(unitOf(right)) }
    onChange({ ...c, left, right })
  }
  const problem = conditionProblem(c)

  return (
    <li className="space-y-2 rounded-lg border border-line px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <OperandField side="Left" value={c.left} onChange={setLeft} options={INDICATORS} partner={c.right} />
        <select aria-label="Comparison" value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as Comparison })} className={fieldClass}>
          {COMPARISONS.map((o) => (
            <option key={o.op} value={o.op}>
              {o.label}
            </option>
          ))}
        </select>
        <OperandField side="Right" value={c.right} onChange={(right) => onChange({ ...c, right })} options={partnersFor(c.left)} partner={c.left} />
        <button onClick={onRemove} aria-label="Remove condition" title="Remove condition" className="ml-auto rounded px-2 text-xl leading-none text-dim hover:text-danger">
          ×
        </button>
      </div>
      {problem && <p className="text-sm text-danger">{problem}</p>}
    </li>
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
          <ConditionRow key={i} condition={c} onChange={(next) => update(i, next)} onRemove={() => remove(i)} />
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
