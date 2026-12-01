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

// Weighted moving average: the last day counts `period` times, the day before `period - 1`
// times, and so on, so it reacts faster than the simple average.
export function wma(values: number[], period: number): Series {
  const out: Series = new Array(values.length).fill(null);
  const weightSum = (period * (period + 1)) / 2;
  for (let i = period - 1; i < values.length; i++) {
    let sum = 0;
    for (let j = 0; j < period; j++) sum += values[i - j]! * (period - j);
    out[i] = sum / weightSum;
  }
  return out;
}

// EMA over a series that starts with nulls (used for MACD's signal line).
function emaOfSeries(values: Series, period: number): Series {
  const start = values.findIndex((v) => v != null);
  const out: Series = new Array(values.length).fill(null);
  if (start < 0) return out;
  const tail = ema(values.slice(start) as number[], period);
  tail.forEach((v, j) => (out[start + j] = v));
  return out;
}

export type MacdLine = "macd" | "signal" | "histogram";

// MACD: fast EMA minus slow EMA (the "MACD line"), an EMA of that (the "signal line"), and
// their difference (the "histogram"). Usual settings are 12 / 26 / 9.
export function macd(closes: number[], fast: number, slow: number, signal: number, line: MacdLine): Series {
  const fastEma = ema(closes, fast);
  const slowEma = ema(closes, slow);
  const macdLine: Series = closes.map((_, i) => (fastEma[i] != null && slowEma[i] != null ? fastEma[i]! - slowEma[i]! : null));
  if (line === "macd") return macdLine;
  const signalLine = emaOfSeries(macdLine, signal);
  if (line === "signal") return signalLine;
  return macdLine.map((m, i) => (m != null && signalLine[i] != null ? m - signalLine[i]! : null));
}

export type BollingerBand = "upper" | "middle" | "lower";

// Bollinger Bands: the `period`-day average, plus or minus `deviations` standard deviations.
export function bollinger(closes: number[], period: number, deviations: number, band: BollingerBand): Series {
  const mid = sma(closes, period);
  if (band === "middle") return mid;
  return mid.map((m, i) => {
    if (m == null) return null;
    let variance = 0;
    for (let j = i - period + 1; j <= i; j++) variance += (closes[j]! - m) ** 2;
    const sd = Math.sqrt(variance / period);
    return band === "upper" ? m + deviations * sd : m - deviations * sd;
  });
}

// Highest / lowest close of the `period` days BEFORE today, so "price is above the 20-day high"
// means today's close broke out above the previous 20 days.
export function highest(closes: number[], period: number): Series {
  return closes.map((_, i) => (i >= period ? Math.max(...closes.slice(i - period, i)) : null));
}

export function lowest(closes: number[], period: number): Series {
  return closes.map((_, i) => (i >= period ? Math.min(...closes.slice(i - period, i)) : null));
}
