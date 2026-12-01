import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Strategy } from "./backtest.js";
import { countCombinations, optimize, setAt, sweepValues } from "./optimizer.js";
import type { DailyBar } from "./prices.js";

function makeBars(prices: number[]): DailyBar[] {
  return prices.map((close, i) => ({
    date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
    open: close,
    high: close,
    low: close,
    close,
    volume: 0,
  }));
}

// Buy when the price is above a number, sell when it's below another.
const base: Strategy = {
  entry: { match: "all", conditions: [{ left: { kind: "price" }, op: "above", right: { kind: "value", value: 0 } }] },
  exit: { match: "all", conditions: [{ left: { kind: "price" }, op: "below", right: { kind: "value", value: 0 } }] },
};
const settings = { from: "2000-01-01", to: "2100-01-01", initialCash: 1000, costPct: 0, trainPct: 50, objective: "return" as const };

describe("optimizer", () => {
  it("lists sweep values without floating-point drift", () => {
    assert.deepEqual(sweepValues({ path: "x", from: 0.1, to: 0.3, step: 0.1 }), [0.1, 0.2, 0.3]);
    assert.deepEqual(sweepValues({ path: "x", from: 7, to: 21, step: 7 }), [7, 14, 21]);
    assert.equal(countCombinations([{ path: "a", from: 1, to: 3, step: 1 }, { path: "b", from: 0, to: 10, step: 5 }]), 9);
  });

  it("setAt changes one number and refuses anything else", () => {
    const changed = setAt(base, "entry.conditions.0.right.value", 42);
    assert.equal((changed.entry.conditions[0]!.right as { value: number }).value, 42);
    assert.equal((base.entry.conditions[0]!.right as { value: number }).value, 0); // original untouched
    assert.throws(() => setAt(base, "entry.conditions.0.op", 1));
    assert.throws(() => setAt(base, "entry.conditions.5.right.value", 1));
  });

  it("ranks by training results and reports test results separately", () => {
    // Prices rise for 60 days, then fall for 60 days.
    const up = Array.from({ length: 60 }, (_, i) => 100 + i);
    const down = Array.from({ length: 60 }, (_, i) => 160 - i);
    const bars = makeBars([...up, ...down]);
    const result = optimize(
      bars,
      base,
      [
        { path: "entry.conditions.0.right.value", from: 0, to: 200, step: 100 }, // 0 = always buy, 100+ = sometimes / never
        { path: "exit.conditions.0.right.value", from: 0, to: 150, step: 150 },
      ],
      settings,
      () => true,
    );
    assert.equal(result.combinations, 6);
    assert.equal(result.train.to < result.test.from, true);
    // Training is the rising half, so "always buy, never sell" ranks first...
    assert.deepEqual(result.top[0]!.values, [0, 0]);
    assert.ok(result.top[0]!.train.totalReturnPct > 0);
    // ...and it loses money in the falling test half. The optimizer shows that, it doesn't hide it.
    assert.ok(result.top[0]!.test.totalReturnPct < 0);
    assert.ok(result.test.buyHoldReturnPct < 0);
  });

  it("a linked sweep (a|b) sets both numbers to the same value", () => {
    const bars = makeBars(Array.from({ length: 100 }, (_, i) => 100 + i));
    const result = optimize(
      bars,
      base,
      [{ path: "entry.conditions.0.right.value|exit.conditions.0.right.value", from: 50, to: 150, step: 100 }],
      settings,
      () => true,
    );
    for (const c of result.top) {
      const entry = (c.strategy.entry.conditions[0]!.right as { value: number }).value;
      const exit = (c.strategy.exit.conditions[0]!.right as { value: number }).value;
      assert.equal(entry, exit);
      assert.equal(entry, c.values[0]);
    }
  });

  it("runs the same strategies on a second stock over the same test dates", () => {
    // Main stock rises the whole time; the second stock rises then falls over the test half.
    const bars = makeBars(Array.from({ length: 120 }, (_, i) => 100 + i));
    const otherBars = makeBars([...Array.from({ length: 60 }, (_, i) => 100 + i), ...Array.from({ length: 60 }, (_, i) => 160 - i)]);
    const sweep = [{ path: "entry.conditions.0.right.value", from: 0, to: 0, step: 1 }]; // always buy, never sell
    const result = optimize(bars, base, sweep, settings, () => true, undefined, { ticker: "XYZ", bars: otherBars });
    assert.equal(result.other?.ticker, "XYZ");
    assert.ok(result.top[0]!.test.totalReturnPct > 0); // main stock: up in the test half
    assert.ok(result.top[0]!.other!.totalReturnPct < 0); // second stock: down over the same dates
    assert.ok(result.other!.buyHoldReturnPct < 0);
  });

  it("drops the second stock if it has no prices for the test dates", () => {
    const bars = makeBars(Array.from({ length: 120 }, (_, i) => 100 + i));
    const short = makeBars([100, 101, 102]); // only the first three days
    const result = optimize(bars, base, [{ path: "entry.conditions.0.right.value", from: 0, to: 0, step: 1 }], settings, () => true, undefined, { ticker: "XYZ", bars: short });
    assert.equal(result.other, null);
    assert.equal(result.top[0]!.other, undefined);
  });

  it("skips invalid combinations and enforces the limit", () => {
    const bars = makeBars(Array.from({ length: 100 }, (_, i) => 100 + i));
    const result = optimize(bars, base, [{ path: "entry.conditions.0.right.value", from: 0, to: 3, step: 1 }], settings, (s) => (s.entry.conditions[0]!.right as { value: number }).value !== 2);
    assert.equal(result.combinations, 3);
    assert.equal(result.skipped, 1);
    assert.throws(() => optimize(bars, base, [{ path: "entry.conditions.0.right.value", from: 0, to: 5000, step: 1 }], settings, () => true));
  });
});
