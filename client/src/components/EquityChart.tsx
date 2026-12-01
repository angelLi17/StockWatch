import { useState, type MouseEvent } from 'react'
import { formatPrice } from '../lib/format'

// Line chart of account value over time: the strategy vs. simply buying and holding.

const W = 800
const H = 280
const PAD = { top: 16, right: 16, bottom: 28, left: 72 }

interface Point {
  date: string
  strategy: number
  buyHold: number
}

const compact = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 })

export function EquityChart({ points }: { points: Point[] }) {
  const [hover, setHover] = useState<number | null>(null)
  if (points.length < 2) return null

  const values = points.flatMap((p) => [p.strategy, p.buyHold])
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1

  const x = (i: number) => PAD.left + (i / (points.length - 1)) * (W - PAD.left - PAD.right)
  const y = (v: number) => PAD.top + (1 - (v - min) / span) * (H - PAD.top - PAD.bottom)
  const line = (key: 'strategy' | 'buyHold') => points.map((p, i) => `${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' ')
  const ticks = [0, 0.5, 1].map((f) => min + f * span)

  function onMove(e: MouseEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    const px = ((e.clientX - box.left) / box.width) * W
    const i = Math.round(((px - PAD.left) / (W - PAD.left - PAD.right)) * (points.length - 1))
    setHover(Math.max(0, Math.min(points.length - 1, i)))
  }

  const h = hover !== null ? points[hover]! : null

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
        <span className="flex items-center gap-2">
          <span className="inline-block h-0.5 w-5 bg-accent" /> Strategy
        </span>
        <span className="flex items-center gap-2 text-muted">
          <span className="inline-block h-0.5 w-5 bg-muted" /> Buy and hold
        </span>
        {h && (
          <span className="ml-auto text-muted tabular-nums">
            {new Date(`${h.date}T00:00:00`).toLocaleDateString()} · <span className="text-accent">{formatPrice(h.strategy)}</span> vs{' '}
            {formatPrice(h.buyHold)}
          </span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full touch-none select-none"
        role="img"
        aria-label="Account value over time, strategy compared with buy and hold"
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="stroke-line" strokeWidth={1} />
            <text x={PAD.left - 10} y={y(t) + 4} textAnchor="end" className="fill-muted text-[13px]">
              {compact.format(t)}
            </text>
          </g>
        ))}
        <text x={PAD.left} y={H - 6} className="fill-muted text-[13px]">
          {new Date(`${points[0]!.date}T00:00:00`).toLocaleDateString()}
        </text>
        <text x={W - PAD.right} y={H - 6} textAnchor="end" className="fill-muted text-[13px]">
          {new Date(`${points[points.length - 1]!.date}T00:00:00`).toLocaleDateString()}
        </text>
        <polyline points={line('buyHold')} fill="none" className="stroke-muted" strokeWidth={1.5} strokeLinejoin="round" />
        <polyline points={line('strategy')} fill="none" className="stroke-accent" strokeWidth={2} strokeLinejoin="round" />
        {h && hover !== null && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={H - PAD.bottom} className="stroke-dim" strokeWidth={1} />
            <circle cx={x(hover)} cy={y(h.buyHold)} r={3.5} className="fill-muted" />
            <circle cx={x(hover)} cy={y(h.strategy)} r={4} className="fill-accent" />
          </g>
        )}
      </svg>
    </div>
  )
}
