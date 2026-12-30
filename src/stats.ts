// Small-sample statistics. Agent evals have few trials, so we use exact or small-sample-safe methods:
// Wilson intervals for a pass rate, Fisher's exact test to compare two pass rates.

/** 95% Wilson score interval for `passes` out of `n`. */
export function wilson(passes: number, n: number, z = 1.96): { low: number; high: number } {
  if (n === 0) return { low: 0, high: 1 };
  const p = passes / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

const logFactCache: number[] = [0];
function logFact(n: number): number {
  for (let i = logFactCache.length; i <= n; i++) logFactCache[i] = logFactCache[i - 1] + Math.log(i);
  return logFactCache[n];
}

/** Two-sided Fisher's exact test p-value for the 2x2 table [[a, b], [c, d]]. */
export function fisher(a: number, b: number, c: number, d: number): number {
  const n = a + b + c + d;
  const row1 = a + b;
  const col1 = a + c;
  const logP = (x: number) => logFact(row1) + logFact(n - row1) + logFact(col1) + logFact(n - col1)
    - logFact(n) - logFact(x) - logFact(row1 - x) - logFact(col1 - x) - logFact(n - row1 - col1 + x);
  const observed = logP(a);
  let p = 0;
  const lo = Math.max(0, row1 + col1 - n);
  const hi = Math.min(row1, col1);
  for (let x = lo; x <= hi; x++) {
    const lp = logP(x);
    if (lp <= observed + 1e-9) p += Math.exp(lp);
  }
  return Math.min(1, p);
}

export interface Comparison {
  before: { passes: number; n: number; rate: number };
  after: { passes: number; n: number; rate: number };
  delta: number;
  p: number;
  /** better / worse only when the difference is more than chance at the given alpha */
  verdict: 'better' | 'worse' | 'same';
}

export function compareRates(beforePasses: number, beforeN: number, afterPasses: number, afterN: number, alpha = 0.05): Comparison {
  const before = { passes: beforePasses, n: beforeN, rate: beforeN ? beforePasses / beforeN : 0 };
  const after = { passes: afterPasses, n: afterN, rate: afterN ? afterPasses / afterN : 0 };
  const p = beforeN && afterN ? fisher(afterPasses, afterN - afterPasses, beforePasses, beforeN - beforePasses) : 1;
  const delta = after.rate - before.rate;
  const verdict = p < alpha ? (delta > 0 ? 'better' : 'worse') : 'same';
  return { before, after, delta, p, verdict };
}

export function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}
