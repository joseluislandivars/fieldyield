/**
 * Seasonal NDVI curve: a 3-parameter log-normal in days after planting.
 * yhat(x) = a * exp(-0.5 * (ln(x / x0) / b)^2) for x > 0, and yhat(0) = 0.
 * Evaluated values are clamped to 0–1. A step below 0 counts as 0.
 */

export const LOG_NORMAL_A_MIN = 0.05;
export const LOG_NORMAL_A_MAX = 1.2;
export const LOG_NORMAL_X0_MIN = 30;
export const LOG_NORMAL_X0_MAX = 300;
export const LOG_NORMAL_B_MIN = 0.05;
export const LOG_NORMAL_B_MAX = 3;
export const LOG_NORMAL_X0_STARTS = [60, 80, 100, 120, 140] as const;
export const LOG_NORMAL_B_STARTS = [0.25, 0.45, 0.7, 1] as const;
const MIN_POSITIVE_DAYS = 3;

export type LogNormalParameters = { a: number; x0: number; b: number };

export type LogNormalNdviFit = {
  a: number | null;
  x0: number | null;
  b: number | null;
  r2: number | null;
  fallback: boolean;
  predict: (day: number) => number;
};

type Point = { x: number; y: number };

/** Raw log-normal. Day 0 and every non-positive day are 0. */
export function logNormalNdvi(day: number, a: number, x0: number, b: number): number {
  if (!(day > 0) || !(b > 0) || !(x0 > 0) || !Number.isFinite(a)) return 0;
  const z = Math.log(day / x0) / b;
  const value = a * Math.exp(-0.5 * z * z);
  return Number.isFinite(value) ? value : 0;
}

export type LogNormalClamp = "unit" | "nonnegative";

/** Log-normal evaluated on a day. Unit indexes clamp to 0–1. ExG clamps to >= 0. */
export function evaluateLogNormalNdvi(day: number, parameters: LogNormalParameters, clamp: LogNormalClamp = "unit"): number {
  return clampOutput(logNormalNdvi(day, parameters.a, parameters.x0, parameters.b), clamp);
}

export function fitLogNormalNdvi(points: readonly Point[], clamp: LogNormalClamp = "unit"): LogNormalNdviFit {
  try {
    const samples = points.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
    const positive = samples.filter((point) => point.x > 0);
    if (positive.length < MIN_POSITIVE_DAYS) return fallbackFit(samples, clamp);
    const loss = (parameters: LogNormalParameters) => clampedError(samples, parameters, clamp);
    const peak = positive.reduce((highest, point) => Math.max(highest, point.y), 0);
    const amplitudeMax = clamp === "nonnegative" ? Math.max(LOG_NORMAL_A_MAX, peak) : LOG_NORMAL_A_MAX;
    const a0 = clampRange(peak, LOG_NORMAL_A_MIN, amplitudeMax);
    let best = projectParameters({ a: a0, x0: LOG_NORMAL_X0_STARTS[0], b: LOG_NORMAL_B_STARTS[0] }, amplitudeMax);
    let bestLoss = loss(best);
    for (const x0 of LOG_NORMAL_X0_STARTS) {
      for (const b of LOG_NORMAL_B_STARTS) {
        const start = projectParameters({ a: a0, x0, b }, amplitudeMax);
        const refined = refineParameters(start, loss, amplitudeMax);
        const chosen = loss(refined) <= loss(start) ? refined : start;
        const value = loss(chosen);
        if (value < bestLoss) {
          best = chosen;
          bestLoss = value;
        }
      }
    }
    const predict = (day: number) => evaluateLogNormalNdvi(day, best, clamp);
    return { ...best, r2: determination(samples, predict), fallback: false, predict };
  } catch {
    return fallbackFit(points.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y)), clamp);
  }
}

function fallbackFit(samples: readonly Point[], clamp: LogNormalClamp): LogNormalNdviFit {
  const predict = (day: number) => interpolateClamped(samples, day, clamp);
  return { a: null, x0: null, b: null, r2: determination(samples, predict), fallback: true, predict };
}

function interpolateClamped(samples: readonly Point[], day: number, clamp: LogNormalClamp): number {
  if (!(day > 0)) return 0;
  const knots = samples.filter((point) => point.x > 0).sort((left, right) => left.x - right.x);
  const first = knots[0];
  if (!first) return 0;
  if (day <= first.x) return clampOutput(first.y * (day / first.x), clamp);
  const last = knots[knots.length - 1] ?? first;
  if (day >= last.x) return clampOutput(last.y, clamp);
  for (let index = 1; index < knots.length; index += 1) {
    const right = knots[index];
    const left = knots[index - 1];
    if (!right || !left || day > right.x || right.x <= left.x) continue;
    const span = (day - left.x) / (right.x - left.x);
    return clampOutput(left.y + span * (right.y - left.y), clamp);
  }
  return clampOutput(last.y, clamp);
}

function clampedError(samples: readonly Point[], parameters: LogNormalParameters, clamp: LogNormalClamp): number {
  let sum = 0;
  for (const point of samples) {
    const residual = point.y - evaluateLogNormalNdvi(point.x, parameters, clamp);
    sum += residual * residual;
  }
  return sum;
}

function determination(samples: readonly Point[], predict: (day: number) => number): number | null {
  if (samples.length === 0) return null;
  let sum = 0;
  for (const point of samples) sum += point.y;
  const mean = sum / samples.length;
  let total = 0;
  let residual = 0;
  for (const point of samples) {
    total += (point.y - mean) ** 2;
    residual += (point.y - predict(point.x)) ** 2;
  }
  if (total === 0) return residual === 0 ? 1 : 0;
  const r2 = 1 - residual / total;
  return Number.isFinite(r2) ? r2 : null;
}

function refineParameters(start: LogNormalParameters, loss: (parameters: LogNormalParameters) => number, amplitudeMax = LOG_NORMAL_A_MAX): LogNormalParameters {
  let current = projectParameters(start, amplitudeMax);
  let best = loss(current);
  let steps = [0.25, 20, 0.3];
  const minimums = [1e-5, 1e-3, 1e-5];
  for (let round = 0; round < 80 && steps.some((step, index) => step >= (minimums[index] ?? 0)); round += 1) {
    let improved = false;
    for (let dim = 0; dim < 3; dim += 1) {
      const step = steps[dim] ?? 0;
      if (step < (minimums[dim] ?? 0)) continue;
      for (let hop = 0; hop < 40; hop += 1) {
        let walked = false;
        for (const sign of [1, -1]) {
          const trial = shift(current, dim, sign * step, amplitudeMax);
          const value = loss(trial);
          if (value < best - 1e-14) {
            current = trial;
            best = value;
            improved = true;
            walked = true;
            break;
          }
        }
        if (!walked) break;
      }
    }
    if (!improved) steps = steps.map((step) => step * 0.5);
  }
  return current;
}

function shift(parameters: LogNormalParameters, dim: number, amount: number, amplitudeMax: number): LogNormalParameters {
  if (dim === 0) return projectParameters({ ...parameters, a: parameters.a + amount }, amplitudeMax);
  if (dim === 1) return projectParameters({ ...parameters, x0: parameters.x0 + amount }, amplitudeMax);
  return projectParameters({ ...parameters, b: parameters.b + amount }, amplitudeMax);
}

function projectParameters(parameters: LogNormalParameters, amplitudeMax = LOG_NORMAL_A_MAX): LogNormalParameters {
  return {
    a: clampRange(parameters.a, LOG_NORMAL_A_MIN, amplitudeMax),
    x0: clampRange(parameters.x0, LOG_NORMAL_X0_MIN, LOG_NORMAL_X0_MAX),
    b: clampRange(parameters.b, LOG_NORMAL_B_MIN, LOG_NORMAL_B_MAX),
  };
}

function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clampOutput(value: number, clamp: LogNormalClamp): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  if (clamp === "unit" && value > 1) return 1;
  return value;
}
