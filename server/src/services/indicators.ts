// Technical indicators over a series of daily closes (oldest first). Each returns one value per
// day, or null where there isn't enough history yet. A value at index i only uses closes 0..i,
// so it is known at that day's close.

export type Series = (number | null)[];

// Simple moving average: the plain average of the last `period` closes.
export function sma(closes: number[], period: number): Series {
  const out: Series = new Array(closes.length).fill(null);
  let sum = 0;
  for (let i = 0; i < closes.length; i++) {
    sum += closes[i]!;
    if (i >= period) sum -= closes[i - period]!;
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

// Exponential moving average: like the SMA, but recent days count more. Seeded with the SMA.
export function ema(closes: number[], period: number): Series {
  const out: Series = new Array(closes.length).fill(null);
  if (closes.length < period) return out;
  const k = 2 / (period + 1);
  let value = closes.slice(0, period).reduce((s, c) => s + c, 0) / period;
  out[period - 1] = value;
  for (let i = period; i < closes.length; i++) {
    value = closes[i]! * k + value * (1 - k);
    out[i] = value;
  }
  return out;
}

// Relative Strength Index (Wilder's smoothing), 0..100. Below 30 is usually called
// "oversold", above 70 "overbought".
export function rsi(closes: number[], period: number): Series {
  const out: Series = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;

  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i]! - closes[i - 1]!;
    if (diff > 0) gain += diff;
    else loss -= diff;
  }
  gain /= period;
  loss /= period;
  out[period] = toRsi(gain, loss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i]! - closes[i - 1]!;
    gain = (gain * (period - 1) + Math.max(diff, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-diff, 0)) / period;
    out[i] = toRsi(gain, loss);
  }
  return out;
}

function toRsi(gain: number, loss: number): number {
  if (loss === 0) return gain === 0 ? 50 : 100;
  return 100 - 100 / (1 + gain / loss);
}

// Percent change over the last `period` days, e.g. -5 means the price fell 5%.
export function percentChange(closes: number[], period: number): Series {
  return closes.map((c, i) => (i >= period ? (c / closes[i - period]! - 1) * 100 : null));
}
