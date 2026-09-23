export interface Weighted {
  value: number;
  weight: number;
}

/** Weighted quantile (q in [0,1]) using the cumulative-weight midpoint rule. */
export function weightedQuantile(samples: Weighted[], q: number): number {
  const s = samples.filter((x) => x.weight > 0 && Number.isFinite(x.value)).sort((a, b) => a.value - b.value);
  if (s.length === 0) return Number.NaN;
  if (s.length === 1) return s[0]!.value;
  const total = s.reduce((a, x) => a + x.weight, 0);
  let cum = 0;
  const pos = s.map((x) => {
    const p = (cum + x.weight / 2) / total;
    cum += x.weight;
    return p;
  });
  if (q <= pos[0]!) return s[0]!.value;
  if (q >= pos.at(-1)!) return s.at(-1)!.value;
  for (let i = 1; i < s.length; i++) {
    if (q <= pos[i]!) {
      const f = (q - pos[i - 1]!) / (pos[i]! - pos[i - 1]!);
      return s[i - 1]!.value + f * (s[i]!.value - s[i - 1]!.value);
    }
  }
  return s.at(-1)!.value;
}

export const quantile = (values: number[], q: number) => weightedQuantile(values.map((value) => ({ value, weight: 1 })), q);
export const median = (values: number[]) => quantile(values, 0.5);

export function mean(values: number[]): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : Number.NaN;
}

export function stddev(values: number[]): number {
  if (values.length < 2) return Number.NaN;
  const m = mean(values);
  return Math.sqrt(values.reduce((a, v) => a + (v - m) ** 2, 0) / (values.length - 1));
}

/** Summary used by the admin page and the confidence score. */
export function describe(values: number[]) {
  return {
    n: values.length,
    mean: mean(values),
    median: median(values),
    min: values.length ? Math.min(...values) : Number.NaN,
    max: values.length ? Math.max(...values) : Number.NaN,
    stddev: stddev(values),
    p10: quantile(values, 0.1),
    p90: quantile(values, 0.9),
  };
}
