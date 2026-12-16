/**
 * Cotton lint yield math demonstrated by Dr. Juan A. Landivar.
 *
 * R Avg is the average of one season's modeled NDVI on the 5-day grid,
 * leaving out a step below 0. It is not the average of (this season / the multi-year mean).
 *
 * The percent above or below the field average is a separate comparison:
 * mean of (current modeled NDVI / earlier-season mean NDVI) through the
 * latest usable day, then (that mean - 1) * 100. A step is skipped unless both
 * values are above 0. Negative curve values are left out of the earlier mean.
 * It does not need harvested yields.
 */

export const MIN_CLEAR_DATES = 6;
export const POLY_DEGREE = 5;

/** Video equation. The attached workbook does not store a yield equation. */
export const VIDEO_EQUATION = {
  a: -7644.7,
  b: 10613,
  c: -1989.4,
} as const;

/**
 * Modeled NDVI for 2019, day 0 through day 140, every 5 days.
 * The Honduras sheet prints their average as R Avg 0.4813 beside yield 1380 lbs/acre.
 * These two-decimal values sum to 13.96; 13.96 / 29 = 0.481379, which is 0.4813
 * within 0.0001 (the last digit of the printed figure).
 */
export const LANDIVAR_2019_MODELED_NDVI = [
  0.15, 0.22, 0.25, 0.26, 0.25, 0.23, 0.22, 0.22, 0.23, 0.25, 0.28, 0.32, 0.38, 0.45, 0.52, 0.59, 0.66,
  0.72, 0.78, 0.82, 0.85, 0.86, 0.84, 0.81, 0.75, 0.67, 0.57, 0.46, 0.35,
] as const;

/**
 * Harvested lint yields from the Honduras sheet, in lbs/acre, beside R Avg
 * 0.4813, 0.4768, 0.5024, 0.3167, 0.4329, and 0.5233. Their mean is 1,223.833… lbs/acre.
 * These are Dr. Landivar's example, not a field the user drew.
 * Not column T (80, 85, 100, 45, 65, which averages 75).
 * Not shown as this field's average when harvested yields are left blank.
 */
export const LANDIVAR_EXAMPLE_YIELDS_LBS_PER_ACRE = [1380, 1559, 1628, 640, 912, 1224] as const;

export type Observation = { day: number; ndvi: number };

export type SeasonInput = {
  year: number;
  kind: "current" | "prior";
  observations: Observation[];
};

export type EstimateInput = {
  seasonDays: number;
  seasons: SeasonInput[];
  harvestedYieldsLbsPerAcre: { year: number; lbsPerAcre: number }[];
  todayDaysAfterPlanting: number;
};

export type GridPoint = { day: number; ndvi: number | null };

export type SeasonCurve = {
  year: number;
  kind: "current" | "prior";
  ok: boolean;
  reason: string | null;
  clearDates: number;
  r2: number | null;
  rAvg: number | null;
  lastObservationDay: number | null;
  grid: GridPoint[];
};

export type RatioPoint = {
  day: number;
  currentNdvi: number | null;
  earlierMeanNdvi: number | null;
  earlierSeasonsUsed: number;
  ratio: number | null;
  includedInPercent: boolean;
};

export type YieldEquation = {
  a: number;
  b: number;
  c: number;
  source: "video" | "refit";
};

export type Estimate = {
  seasonDays: number;
  curves: SeasonCurve[];
  currentRAvg: number | null;
  predictedLbsPerAcre: number | null;
  equation: YieldEquation;
  refitNote: string | null;
  percent: number | null;
  percentThroughDay: number | null;
  percentUnavailable: string | null;
  series: RatioPoint[];
  earlierSeasonsFit: number;
  earlierSeasonsFailed: number[];
  /** Present only when the user entered harvested yields. Never the example series. */
  yieldComparison: {
    averageLbsPerAcre: number;
    enteredCount: number;
    differenceLbsPerAcre: number | null;
    relation: "above" | "below" | "about the same" | null;
  } | null;
  extrapolated: boolean;
  lastObservationDay: number | null;
};

export function average(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

/** Days 0, 5, 10, ... up to the greatest multiple of 5 that is still within the season. */
export function fiveDayGrid(seasonDays: number): number[] {
  const days: number[] = [];
  const end = Math.max(0, Math.floor(seasonDays));
  for (let day = 0; day <= end; day += 5) days.push(day);
  return days;
}

export function lintYieldLbsPerAcre(rAvg: number, equation: { a: number; b: number; c: number } = VIDEO_EQUATION): number {
  return equation.a * rAvg * rAvg + equation.b * rAvg + equation.c;
}

export function evaluatePolynomial(coefficients: readonly number[], day: number): number {
  let value = 0;
  let power = 1;
  for (const coefficient of coefficients) {
    value += coefficient * power;
    power *= day;
  }
  return value;
}

export function fitPolynomial(
  points: readonly { x: number; y: number }[],
  degree: number,
): { coefficients: number[]; r2: number } | null {
  const count = points.length;
  const terms = degree + 1;
  if (count < terms || degree < 0) return null;
  let scale = 1;
  for (const point of points) scale = Math.max(scale, Math.abs(point.x));
  const matrix = Array.from({ length: terms }, () => Array<number>(terms).fill(0));
  const vector = Array<number>(terms).fill(0);
  for (const point of points) {
    const x = point.x / scale;
    const powers = [1];
    for (let k = 1; k < terms; k += 1) powers.push((powers[k - 1] ?? 1) * x);
    for (let row = 0; row < terms; row += 1) {
      vector[row] = (vector[row] ?? 0) + (powers[row] ?? 0) * point.y;
      for (let col = 0; col < terms; col += 1) {
        const current = matrix[row]?.[col] ?? 0;
        if (matrix[row]) matrix[row][col] = current + (powers[row] ?? 0) * (powers[col] ?? 0);
      }
    }
  }
  const scaled = solveLinear(matrix, vector);
  if (!scaled) return null;
  const coefficients = scaled.map((coefficient, power) => coefficient / scale ** power);
  const predicted = points.map((point) => evaluatePolynomial(coefficients, point.x));
  const mean = average(points.map((point) => point.y));
  if (mean == null) return null;
  let total = 0;
  let residual = 0;
  points.forEach((point, index) => {
    total += (point.y - mean) ** 2;
    residual += (point.y - (predicted[index] ?? point.y)) ** 2;
  });
  const r2 = total === 0 ? 1 : 1 - residual / total;
  if (!Number.isFinite(r2)) return null;
  return { coefficients, r2 };
}

export function fitYieldQuadratic(
  points: readonly { rAvg: number; lbsPerAcre: number }[],
): YieldEquation | null {
  if (points.length < 3) return null;
  const fit = fitPolynomial(
    points.map((point) => ({ x: point.rAvg, y: point.lbsPerAcre })),
    2,
  );
  if (!fit) return null;
  const c = fit.coefficients[0];
  const b = fit.coefficients[1];
  const a = fit.coefficients[2];
  if (c == null || b == null || a == null) return null;
  if (![a, b, c].every(Number.isFinite)) return null;
  return { a, b, c, source: "refit" };
}

export function estimateFromObservations(input: EstimateInput): Estimate {
  const seasonDays = input.seasonDays;
  const grid = fiveDayGrid(seasonDays);
  const curves = input.seasons.map((season) => fitSeason(season, grid));
  const current = curves.find((curve) => curve.kind === "current") ?? null;
  const priors = curves.filter((curve) => curve.kind === "prior");
  const failedYears = priors.filter((curve) => !curve.ok).map((curve) => curve.year);
  const fittedPriors = priors.filter((curve) => curve.ok);

  const series = grid.map((day) => ratioAt(day, current, fittedPriors));
  const lastObservationDay = current?.lastObservationDay ?? null;
  const limit = Math.min(
    seasonDays,
    Math.max(0, input.todayDaysAfterPlanting),
    lastObservationDay ?? -1,
  );
  let percentThroughDay: number | null = null;
  for (const point of series) {
    if (point.day <= limit && point.ratio != null) percentThroughDay = point.day;
  }
  for (const point of series) {
    point.includedInPercent = percentThroughDay != null && point.day <= percentThroughDay && point.ratio != null;
  }
  const used = series.filter((point) => point.includedInPercent).map((point) => point.ratio as number);
  const ratioMean = average(used);
  const percent = ratioMean == null ? null : (ratioMean - 1) * 100;

  let percentUnavailable: string | null = null;
  if (percent == null) {
    if (!current?.ok) {
      percentUnavailable = current?.reason ?? "This season does not have a curve yet.";
    } else if (fittedPriors.length === 0) {
      percentUnavailable = priors.length === 0
        ? "No earlier season was included, so there is no field average to compare."
        : "None of the earlier seasons had enough clear dates to build a curve.";
    } else if (input.todayDaysAfterPlanting < 0) {
      percentUnavailable = "The planting date is still ahead, so there is no season to compare yet.";
    } else {
      percentUnavailable = "No 5-day step through the latest clear date had both a current value and an earlier-season average above 0.";
    }
  }

  const paired = fittedPriors
    .filter((curve) => curve.rAvg != null)
    .map((curve) => {
      const entered = input.harvestedYieldsLbsPerAcre.find((yieldRow) => yieldRow.year === curve.year);
      if (!entered || curve.rAvg == null) return null;
      return { rAvg: curve.rAvg, lbsPerAcre: entered.lbsPerAcre, year: curve.year };
    })
    .filter((row): row is { rAvg: number; lbsPerAcre: number; year: number } => row != null);

  const entered = input.harvestedYieldsLbsPerAcre.filter((row) => Number.isFinite(row.lbsPerAcre));
  let equation: YieldEquation = { ...VIDEO_EQUATION, source: "video" };
  let refitNote: string | null = null;
  if (entered.length === 0) {
    refitNote = null;
  } else if (paired.length >= 3) {
    const fitted = fitYieldQuadratic(paired);
    if (fitted) {
      equation = fitted;
      refitNote = `Refit from ${paired.length} earlier seasons that have both a season average NDVI and a harvested yield you entered.`;
    } else {
      refitNote = "The harvested yields you entered did not determine a quadratic, so the comparison equation is still in use.";
    }
  } else {
    refitNote = `Enter harvested yields for at least 3 earlier seasons that have a curve. ${paired.length} can be paired so far, so the comparison equation is still in use.`;
  }

  const currentRAvg = current?.ok ? current.rAvg : null;
  const predictedLbsPerAcre =
    currentRAvg == null || !Number.isFinite(currentRAvg) ? null : lintYieldLbsPerAcre(currentRAvg, equation);

  const comparisonAverage = entered.length > 0 ? average(entered.map((row) => row.lbsPerAcre)) : null;
  const difference =
    predictedLbsPerAcre == null || comparisonAverage == null ? null : predictedLbsPerAcre - comparisonAverage;
  const relation =
    difference == null ? null : difference > 0.5 ? "above" : difference < -0.5 ? "below" : "about the same";

  const extrapolated =
    current?.ok === true && lastObservationDay != null && lastObservationDay + 5 < seasonDays;

  return {
    seasonDays,
    curves,
    currentRAvg,
    predictedLbsPerAcre,
    equation,
    refitNote,
    percent,
    percentThroughDay,
    percentUnavailable,
    series,
    earlierSeasonsFit: fittedPriors.length,
    earlierSeasonsFailed: failedYears,
    yieldComparison:
      comparisonAverage == null
        ? null
        : {
            averageLbsPerAcre: comparisonAverage,
            enteredCount: entered.length,
            differenceLbsPerAcre: difference,
            relation,
          },
    extrapolated,
    lastObservationDay,
  };
}

function fitSeason(season: SeasonInput, grid: number[]): SeasonCurve {
  const observations = season.observations
    .filter((point) => Number.isFinite(point.day) && Number.isFinite(point.ndvi))
    .sort((a, b) => a.day - b.day);
  const clearDates = observations.length;
  const lastObservationDay = clearDates > 0 ? observations[clearDates - 1].day : null;
  if (clearDates < MIN_CLEAR_DATES) {
    return {
      year: season.year,
      kind: season.kind,
      ok: false,
      reason: `${season.year} has ${clearDates} clear dates. A 5th-degree curve needs at least ${MIN_CLEAR_DATES} clear dates, so that season was not used.`,
      clearDates,
      r2: null,
      rAvg: null,
      lastObservationDay,
      grid: grid.map((day) => ({ day, ndvi: null })),
    };
  }
  const fit = fitPolynomial(
    observations.map((point) => ({ x: point.day, y: point.ndvi })),
    POLY_DEGREE,
  );
  if (!fit) {
    return {
      year: season.year,
      kind: season.kind,
      ok: false,
      reason: `${season.year} has ${clearDates} clear dates, but they did not determine a 5th-degree curve.`,
      clearDates,
      r2: null,
      rAvg: null,
      lastObservationDay,
      grid: grid.map((day) => ({ day, ndvi: null })),
    };
  }
  const modeled = grid.map((day) => {
    const ndvi = evaluatePolynomial(fit.coefficients, day);
    return { day, ndvi: Number.isFinite(ndvi) ? ndvi : null };
  });
  const rAvg = average(
    modeled.map((point) => point.ndvi).filter((value): value is number => value != null && value >= 0),
  );
  return {
    year: season.year,
    kind: season.kind,
    ok: rAvg != null,
    reason: rAvg == null ? `${season.year} produced no modeled NDVI on the 5-day grid.` : null,
    clearDates,
    r2: fit.r2,
    rAvg,
    lastObservationDay,
    grid: modeled,
  };
}

function ratioAt(day: number, current: SeasonCurve | null, priors: SeasonCurve[]): RatioPoint {
  const currentNdvi = current?.ok ? (current.grid.find((point) => point.day === day)?.ndvi ?? null) : null;
  const earlierValues = priors
    .map((curve) => curve.grid.find((point) => point.day === day)?.ndvi ?? null)
    .filter((value): value is number => value != null && Number.isFinite(value) && value > 0);
  const earlierMeanNdvi = average(earlierValues);
  const ratio =
    currentNdvi == null || currentNdvi <= 0 || earlierMeanNdvi == null || earlierMeanNdvi <= 0
      ? null
      : currentNdvi / earlierMeanNdvi;
  return {
    day,
    currentNdvi,
    earlierMeanNdvi,
    earlierSeasonsUsed: earlierValues.length,
    ratio: ratio != null && Number.isFinite(ratio) ? ratio : null,
    includedInPercent: false,
  };
}

function solveLinear(matrix: number[][], vector: number[]): number[] | null {
  const size = vector.length;
  const rows = matrix.map((row, index) => [...row, vector[index] ?? 0]);
  for (let col = 0; col < size; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < size; row += 1) {
      if (Math.abs(rows[row]?.[col] ?? 0) > Math.abs(rows[pivot]?.[col] ?? 0)) pivot = row;
    }
    const pivotRow = rows[pivot];
    const colRow = rows[col];
    if (!pivotRow || !colRow || Math.abs(pivotRow[col] ?? 0) < 1e-12) return null;
    rows[pivot] = colRow;
    rows[col] = pivotRow;
    const divisor = pivotRow[col] ?? 1;
    for (let index = col; index <= size; index += 1) pivotRow[index] = (pivotRow[index] ?? 0) / divisor;
    for (let row = 0; row < size; row += 1) {
      if (row === col) continue;
      const target = rows[row];
      if (!target) continue;
      const factor = target[col] ?? 0;
      for (let index = col; index <= size; index += 1) target[index] = (target[index] ?? 0) - factor * (pivotRow[index] ?? 0);
    }
  }
  return rows.map((row) => row[size] ?? Number.NaN);
}
