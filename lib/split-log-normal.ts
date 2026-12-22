import {
  LOG_NORMAL_A_MIN, LOG_NORMAL_A_MAX, LOG_NORMAL_X0_MIN, LOG_NORMAL_X0_MAX,
  LOG_NORMAL_B_MIN, LOG_NORMAL_B_MAX, type LogNormalParameters,
} from "./log-normal";

type Sample = { x: number; y: number };
type Shape = [peak: number, rise: number, decline: number];
type Fit = { height: number; shape: Shape; loss: number };

/** Fit the same bounded split-width canopy profile used in the South Texas trials. */
export function fitSplitCanopy(samples: readonly Sample[], seed: LogNormalParameters) {
  const logs = samples.map(({ x }) => x > 0 ? Math.log(x) : -Infinity);
  const values = new Float64Array(samples.length);

  // At each proposed shape, solve the one-dimensional height fit. Above unit
  // height, iteratively exclude saturated points from the normal equation.
  function evaluate(shape: Shape): Fit {
    const [peak, rise, decline] = shape;
    const logPeak = Math.log(peak);
    let xy = 0;
    let xx = 0;
    for (let i = 0; i < samples.length; i++) {
      const z = (logs[i] - logPeak) / (samples[i].x <= peak ? rise : decline);
      const v = Math.exp(-0.5 * z * z);
      values[i] = v;
      xy += v * samples[i].y;
      xx += v * v;
    }
    let height = Math.min(LOG_NORMAL_A_MAX, Math.max(LOG_NORMAL_A_MIN, xy / (xx || 1)));
    for (let iteration = 0; height > 1 && iteration < 6; iteration++) {
      xy = xx = 0;
      for (let i = 0; i < samples.length; i++) {
        if (height * values[i] >= 1) continue;
        xy += values[i] * samples[i].y;
        xx += values[i] ** 2;
      }
      const next = Math.min(LOG_NORMAL_A_MAX, Math.max(height, xy / (xx || 1)));
      if (next === height) break;
      height = next;
    }
    let loss = 0;
    for (let i = 0; i < samples.length; i++) {
      loss += (samples[i].y - Math.min(1, height * values[i])) ** 2;
    }
    return { height, shape, loss };
  }

  function predict(x: number, height: number, [peak, rise, decline]: Shape): number {
    if (x <= 0) return 0;
    const z = Math.log(x / peak) / (x <= peak ? rise : decline);
    return Math.min(1, height * Math.exp(-0.5 * z * z));
  }

  // Include the current 3P solution so equal widths are always an option.
  const initial: Shape = [seed.x0, seed.b, seed.b];
  let best: Fit = {
    height: seed.a, shape: initial,
    loss: samples.reduce((sum, { x, y }) => sum + (y - predict(x, seed.a, initial)) ** 2, 0),
  };
  const lower = [LOG_NORMAL_X0_MIN, LOG_NORMAL_B_MIN, LOG_NORMAL_B_MIN];
  const upper = [LOG_NORMAL_X0_MAX, LOG_NORMAL_B_MAX, LOG_NORMAL_B_MAX];
  function refine(start: Shape) {
    let fit = evaluate(start);
    const steps = [15, 0.2, 0.2];
    for (let round = 0; round < 70 && steps[0] > 0.002; round++) {
      let moved = false;
      for (let dim = 0; dim < 3; dim++) {
        const center = fit.shape;
        for (const sign of [1, -1]) {
          const trial: Shape = [...center];
          trial[dim] = Math.max(lower[dim], Math.min(upper[dim], center[dim] + sign * steps[dim]));
          if (trial[dim] === center[dim]) continue;
          const candidate = evaluate(trial);
          if (candidate.loss < fit.loss - 1e-13) {
            fit = candidate;
            moved = true;
          }
        }
      }
      if (!moved) for (let i = 0; i < steps.length; i++) steps[i] *= 0.5;
    }
    if (fit.loss < best.loss) best = fit;
  }
  refine(initial);
  const observedPeak = samples.reduce((a, b) => a.y > b.y ? a : b).x;
  for (const day of [Math.min(upper[0], Math.max(lower[0], observedPeak)), 65, 105, 140]) {
    refine([day, 0.32, 0.32]);
    refine([day, 0.55, 0.16]);
  }
  const mean = samples.reduce((sum, point) => sum + point.y, 0) / samples.length;
  const total = samples.reduce((sum, point) => sum + (point.y - mean) ** 2, 0);
  const [x0, rise, decline] = best.shape;
  return {
    x0, rise, decline, height: best.height,
    r2: total === 0 ? (best.loss === 0 ? 1 : 0) : 1 - best.loss / total,
    predict: (day: number) => predict(day, best.height, best.shape),
  };
}
