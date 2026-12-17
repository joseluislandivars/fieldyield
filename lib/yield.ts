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

/**
 * Texas upland cotton lint yield per harvested acre, lbs/acre.
 * USDA NASS annual series. A year outside 2015–2025 uses the stated 2015–2025 mean.
 */
export const TEXAS_NASS_LINT_LBS_PER_ACRE: Readonly<Record<number, number>> = {
  2015: 610,
  2016: 748,
  2017: 809,
  2018: 783,
  2019: 589,
  2020: 696,
  2021: 666,
  2022: 734,
  2023: 618,
  2024: 656,
  2025: 628,
};

export const TEXAS_NASS_MEAN_LBS_PER_ACRE = 685;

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
 * Driscoll Field harvested lint yield by year, lbs/acre.
 * A year outside 2019–2026 uses the stated mean. A typed yield replaces that year.
 */
export const DRISCOLL_FIELD_LINT_LBS_PER_ACRE: Readonly<Record<number, number>> = {
  2019: 1380,
  2020: 1559,
  2021: 1628,
  2022: 640,
  2023: 912,
  2024: 1071,
  2025: 1410,
  2026: 957,
};

export const DRISCOLL_FIELD_MEAN_LBS_PER_ACRE = 1195;

export const LINEAR_FIT_NOTE = "Linear fit (4+ earlier seasons needed for quadratic).";

export type YieldDefaultSet = "texas_nass" | "driscoll_field";

export type HarvestedYieldSource = "entered" | "texas_nass" | "texas_nass_mean" | "driscoll_field" | "driscoll_field_mean";

export type HarvestedYield = {
  year: number;
  lbsPerAcre: number;
  source: HarvestedYieldSource;
};

export function readYieldAccept(header: string | null): "json" | "ndjson" | "sse" {
  const value = header?.toLowerCase() ?? "";
  if (value.includes("application/x-ndjson")) return "ndjson";
  if (value.includes("text/event-stream")) return "sse";
  return "json";
}

/** Blank years use the selected default. A typed yield replaces that year. */
export function defaultHarvestedYield(
  year: number,
  set: YieldDefaultSet,
): { lbsPerAcre: number; source: Exclude<HarvestedYieldSource, "entered"> } {
  if (set === "driscoll_field") {
    const listed = DRISCOLL_FIELD_LINT_LBS_PER_ACRE[year];
    if (listed != null) return { lbsPerAcre: listed, source: "driscoll_field" };
    return { lbsPerAcre: DRISCOLL_FIELD_MEAN_LBS_PER_ACRE, source: "driscoll_field_mean" };
  }
  const listed = TEXAS_NASS_LINT_LBS_PER_ACRE[year];
  if (listed != null) return { lbsPerAcre: listed, source: "texas_nass" };
  return { lbsPerAcre: TEXAS_NASS_MEAN_LBS_PER_ACRE, source: "texas_nass_mean" };
}

export function resolveHarvestedYields(
  earlierYears: readonly number[],
  entered: readonly { year: number; lbsPerAcre: number }[],
  set: YieldDefaultSet,
): HarvestedYield[] {
  return earlierYears.map((year) => {
    const typed = entered.find((row) => row.year === year && Number.isFinite(row.lbsPerAcre));
    if (typed) return { year, lbsPerAcre: typed.lbsPerAcre, source: "entered" as const };
    return { year, ...defaultHarvestedYield(year, set) };
  });
}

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
  /** Blank years use this set. Defaults to Texas NASS. */
  yieldDefault?: YieldDefaultSet;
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
  kind: "quadratic" | "linear";
};

export type Estimate = {
  seasonDays: number;
  curves: SeasonCurve[];
  currentRAvg: number | null;
  predictedLbsPerAcre: number | null;
  equation: YieldEquation | null;
  fitNote: string;
  harvestedYields: HarvestedYield[];
  percent: number | null;
  percentThroughDay: number | null;
  percentUnavailable: string | null;
  series: RatioPoint[];
  earlierSeasonsFit: number;
  earlierSeasonsFailed: number[];
  /** Field average of the earlier-season yields used to fit the equation. */
  yieldComparison: {
    averageLbsPerAcre: number;
    seasonCount: number;
    enteredCount: number;
    defaultCount: number;
    defaultSet: YieldDefaultSet;
    usedMean: boolean;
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

export function lintYieldLbsPerAcre(rAvg: number, equation: { a: number; b: number; c: number }): number {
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
  if (points.length < 4) return null;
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
  return { a, b, c, kind: "quadratic" };
}

export function fitYieldLinear(
  points: readonly { rAvg: number; lbsPerAcre: number }[],
): YieldEquation | null {
  if (points.length < 2) return null;
  const fit = fitPolynomial(
    points.map((point) => ({ x: point.rAvg, y: point.lbsPerAcre })),
    1,
  );
  if (!fit) return null;
  const c = fit.coefficients[0];
  const b = fit.coefficients[1];
  if (c == null || b == null || !Number.isFinite(b) || !Number.isFinite(c)) return null;
  return { a: 0, b, c, kind: "linear" };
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
      percentUnavailable = "No curve for this season.";
    } else if (fittedPriors.length === 0) {
      percentUnavailable = priors.length === 0 ? "No earlier season." : "No earlier curve.";
    } else if (input.todayDaysAfterPlanting < 0) {
      percentUnavailable = "Planting date is still ahead.";
    } else {
      percentUnavailable = "No clear days to compare.";
    }
  }

  const defaultSet = input.yieldDefault ?? "texas_nass";
  const earlierYears = input.seasons.filter((season) => season.kind === "prior").map((season) => season.year);
  const harvestedYields = resolveHarvestedYields(earlierYears, input.harvestedYieldsLbsPerAcre, defaultSet);
  const paired = fittedPriors.flatMap((curve) => {
    const yieldRow = harvestedYields.find((row) => row.year === curve.year);
    if (!yieldRow || curve.rAvg == null) return [];
    return [{ rAvg: curve.rAvg, lbsPerAcre: yieldRow.lbsPerAcre, source: yieldRow.source }];
  });
  const currentRAvg = current?.ok ? current.rAvg : null;
  const chosen = chooseYieldEquation(paired, currentRAvg);
  const equation = chosen?.equation ?? null;
  const fitNote = chosen?.fitNote ?? "The yield equation could not be fit yet.";
  const rawPrediction =
    equation == null || currentRAvg == null || !Number.isFinite(currentRAvg) ? null : lintYieldLbsPerAcre(currentRAvg, equation);
  const predictedLbsPerAcre = rawPrediction == null ? null : Math.max(0, rawPrediction);

  const comparisonAverage = equation ? average(paired.map((row) => row.lbsPerAcre)) : null;
  const difference =
    predictedLbsPerAcre == null || comparisonAverage == null ? null : predictedLbsPerAcre - comparisonAverage;
  const relation =
    difference == null ? null : difference > 0.5 ? "above" : difference < -0.5 ? "below" : "about the same";
  const enteredCount = paired.filter((row) => row.source === "entered").length;

  const extrapolated =
    current?.ok === true && lastObservationDay != null && lastObservationDay + 5 < seasonDays;

  return {
    seasonDays,
    curves,
    currentRAvg,
    predictedLbsPerAcre,
    equation,
    fitNote,
    harvestedYields,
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
            seasonCount: paired.length,
            enteredCount,
            defaultCount: paired.length - enteredCount,
            defaultSet,
            usedMean: paired.some((row) => row.source === "texas_nass_mean" || row.source === "driscoll_field_mean"),
            differenceLbsPerAcre: difference,
            relation,
          },
    extrapolated,
    lastObservationDay,
  };
}

function chooseYieldEquation(
  paired: readonly { rAvg: number; lbsPerAcre: number; source: HarvestedYieldSource }[],
  currentRAvg: number | null,
): { equation: YieldEquation; fitNote: string } | null {
  if (paired.length < 2) return null;
  const linear = fitYieldLinear(paired);
  if (paired.length < 4) {
    if (!linear) return null;
    return { equation: linear, fitNote: LINEAR_FIT_NOTE };
  }
  const quadratic = fitYieldQuadratic(paired);
  const useLine = quadratic == null || quadraticFallsBelowZero(quadratic, paired, currentRAvg);
  const equation = useLine ? linear : quadratic;
  if (!equation) return null;
  return { equation, fitNote: describeFit(paired) };
}

/** A quadratic that predicts below 0, or that crosses below 0 outside the historical R Avg range, is not used. */
function quadraticFallsBelowZero(
  equation: YieldEquation,
  paired: readonly { rAvg: number }[],
  currentRAvg: number | null,
): boolean {
  if (currentRAvg == null || !Number.isFinite(currentRAvg)) return false;
  if (lintYieldLbsPerAcre(currentRAvg, equation) < 0) return true;
  const lows = paired.map((point) => point.rAvg);
  const lo = Math.min(...lows);
  const hi = Math.max(...lows);
  if (currentRAvg >= lo && currentRAvg <= hi) return false;
  const edge = currentRAvg < lo ? lo : hi;
  return quadraticMin(equation, edge, currentRAvg) < 0;
}

function quadraticMin(equation: YieldEquation, left: number, right: number): number {
  const start = Math.min(left, right);
  const end = Math.max(left, right);
  let min = Math.min(lintYieldLbsPerAcre(start, equation), lintYieldLbsPerAcre(end, equation));
  if (equation.a !== 0) {
    const vertex = -equation.b / (2 * equation.a);
    if (vertex > start && vertex < end) min = Math.min(min, lintYieldLbsPerAcre(vertex, equation));
  }
  return min;
}

function describeFit(paired: readonly { source: HarvestedYieldSource }[]): string {
  const entered = paired.filter((row) => row.source === "entered").length;
  const defaults = paired.length - entered;
  const usesDriscoll = paired.some((row) => row.source === "driscoll_field" || row.source === "driscoll_field_mean");
  const name = usesDriscoll ? "Driscoll Field defaults" : "Texas NASS defaults";
  const line = entered === 0
    ? `Fit from ${paired.length} earlier seasons (${name})`
    : defaults === 0
      ? `Fit from ${entered} earlier seasons (entered)`
      : `Fit from ${entered} entered + ${defaults} ${name}`;
  const extras: string[] = [];
  if (paired.some((row) => row.source === "texas_nass_mean")) extras.push("Years outside 2015–2025 use 685 lbs/acre");
  if (paired.some((row) => row.source === "driscoll_field_mean")) extras.push("Years outside 2019–2026 use 1195 lbs/acre");
  return extras.length === 0 ? `${line}.` : `${line}. ${extras.join(". ")}.`;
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
