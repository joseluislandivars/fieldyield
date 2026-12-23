/**
 * Cotton lint yield math demonstrated by Dr. Juan A. Landivar.
 *
 * R Avg is the average of one season's modeled NDVI on the 5-day grid.
 * Each sample is clamped to 0–1, and a step below 0 counts as 0.
 * It is not the average of (this season / the multi-year mean).
 *
 * The percent above or below the field average is a separate comparison:
 * mean of (current modeled NDVI / earlier-season mean NDVI) through the
 * latest usable day, then (that mean - 1) * 100. A step is skipped unless both
 * values are above 0. A clamped 0 stays visible and stays in R Avg.
 * It does not need harvested yields.
 */

import { fitSplitCanopy } from "./split-log-normal";
import { fitLogNormalNdvi } from "@/lib/log-normal";
import { DEFAULT_VEGETATION_INDEX, vegetationClamp, type VegetationIndex } from "@/lib/vegetation";

export const MIN_CLEAR_DATES = 6;

/** Hold a modeled NDVI inside 0 to 1. A value below 0 counts as 0. */
export function clampModeledNdvi(value: number): number | null {
  return clampModeledIndex(value, "ndvi");
}

/** Canopy Cover, GNDVI, and NDVI stay inside 0 to 1. ExG and MTCI stay at or above 0. */
export function clampModeledIndex(value: number, index: VegetationIndex = DEFAULT_VEGETATION_INDEX): number | null {
  if (!Number.isFinite(value)) return null;
  if (value < 0) return 0;
  if (vegetationClamp(index) === "unit" && value > 1) return 1;
  return value;
}

/** Chart axis for modeled NDVI. Six labels, evenly spaced, inside 0 to 1. */
export function ndviChartTicks(): number[] {
  return [0, 0.2, 0.4, 0.6, 0.8, 1];
}

/**
 * Texas upland cotton lint yield per harvested acre, lbs/acre.
 * USDA NASS annual series.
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

export type NassCrop = "cotton" | "sorghum" | "corn" | "winter_wheat" | "soybean";

/** Texas grain sorghum, bu/acre × 56. USDA NASS Quick Stats. */
export const TEXAS_NASS_SORGHUM_LBS_PER_ACRE: Readonly<Record<number, number>> = {
  2015: 3416, 2016: 3696, 2017: 3528, 2018: 2576, 2019: 3416, 2020: 3528,
  2021: 3416, 2022: 2968, 2023: 2744, 2024: 3472, 2025: 2968,
};
export const TEXAS_NASS_SORGHUM_MEAN_LBS_PER_ACRE = 3248;

/** Texas winter wheat, bu/acre × 60. USDA NASS Quick Stats. */
export const TEXAS_NASS_WHEAT_LBS_PER_ACRE: Readonly<Record<number, number>> = {
  2015: 1800, 2016: 1920, 2017: 1740, 2018: 1920, 2019: 2040, 2020: 1800,
  2021: 2220, 2022: 1800, 2023: 2220, 2024: 1860, 2025: 2220, 2026: 1860,
};
export const TEXAS_NASS_WHEAT_MEAN_LBS_PER_ACRE = 1958;

/** Texas grain corn, bu/acre × 56. USDA NASS Quick Stats. */
export const TEXAS_NASS_CORN_LBS_PER_ACRE: Readonly<Record<number, number>> = {
  2015: 7560, 2016: 7112, 2017: 7840, 2018: 6048, 2019: 7448, 2020: 7168,
  2021: 7168, 2022: 5320, 2023: 6832, 2024: 6272, 2025: 7560,
};
export const TEXAS_NASS_CORN_MEAN_LBS_PER_ACRE = 6939;

/** USDA NASS Crop Production annual summaries, Texas soybeans for beans, 60 lbs/bu. */
export const TEXAS_NASS_SOYBEAN_LBS_PER_ACRE: Readonly<Record<number, number>> = {
  2015: 1560, 2016: 1860, 2017: 2220, 2018: 1890, 2019: 1680, 2020: 2040,
  2021: 2280, 2022: 1200, 2023: 1500, 2024: 1920, 2025: 1920,
};

export function nassCropFor(crop: string): NassCrop | null {
  if (crop === "cotton" || crop === "soybean" || crop === "sorghum" || crop === "corn" || crop === "winter_wheat") return crop;
  return null;
}

export function texasNassSeries(crop: string = "cotton"): { values: Readonly<Record<number, number>>; mean: number; outside: string } {
  if (crop === "soybean") return { values: TEXAS_NASS_SOYBEAN_LBS_PER_ACRE, mean: 1825, outside: "2015–2025" };
  if (crop === "sorghum") return { values: TEXAS_NASS_SORGHUM_LBS_PER_ACRE, mean: TEXAS_NASS_SORGHUM_MEAN_LBS_PER_ACRE, outside: "2015–2025" };
  if (crop === "corn") return { values: TEXAS_NASS_CORN_LBS_PER_ACRE, mean: TEXAS_NASS_CORN_MEAN_LBS_PER_ACRE, outside: "2015–2025" };
  if (crop === "winter_wheat") return { values: TEXAS_NASS_WHEAT_LBS_PER_ACRE, mean: TEXAS_NASS_WHEAT_MEAN_LBS_PER_ACRE, outside: "2015–2026" };
  return { values: TEXAS_NASS_LINT_LBS_PER_ACRE, mean: TEXAS_NASS_MEAN_LBS_PER_ACRE, outside: "2015–2025" };
}

export function texasNassName(crop: string = "cotton"): string {
  if (crop === "soybean") return "Soybean Texas NASS";
  if (crop === "sorghum") return "Sorghum Texas NASS";
  if (crop === "corn") return "Corn Texas NASS";
  if (crop === "winter_wheat") return "Wheat Texas NASS";
  return "Cotton Texas NASS";
}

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

export const NEGATIVE_SLOPE_NOTE =
  "Historical yields don't increase with this field's NDVI—enter actual field yields for a better fit.";

export type YieldDefaultSet = "field" | "texas_nass";

export type HarvestedYieldSource = "entered" | "texas_nass";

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

export function hasYieldDefault(set: YieldDefaultSet, crop: string): boolean {
  return set === "texas_nass" && nassCropFor(crop) !== null;
}

/** Only use a listed year from an explicitly chosen, crop-matched series. */
export function defaultHarvestedYield(year: number, set: YieldDefaultSet, crop: string = "cotton") {
  if (set === "field" || !hasYieldDefault(set, crop)) return null;
  const values = texasNassSeries(crop).values;
  const lbsPerAcre = values[year];
  return lbsPerAcre == null ? null : { lbsPerAcre, source: set };
}

export function resolveHarvestedYields(
  earlierYears: readonly number[],
  entered: readonly { year: number; lbsPerAcre: number }[],
  set: YieldDefaultSet,
  crop: string = "cotton",
): HarvestedYield[] {
  return earlierYears.flatMap<HarvestedYield>((year) => {
    const typed = entered.find((row) => row.year === year && Number.isFinite(row.lbsPerAcre));
    if (typed) return { year, lbsPerAcre: typed.lbsPerAcre, source: "entered" as const };
    const reference = defaultHarvestedYield(year, set, crop);
    return reference ? [{ year, ...reference }] : [];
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
  /** Omitting a source uses only entered field records. */
  yieldDefault?: YieldDefaultSet;
  crop?: string;
  vegetationIndex?: VegetationIndex;
  todayDaysAfterPlanting: number;
};

export type GridPoint = { day: number; ndvi: number | null };

export type SeasonCurve = {
  year: number;
  kind: "current" | "prior";
  ok: boolean;
  reason: string | null;
  clearDates: number;
  peakDay?: number;
  postPeakDates?: number;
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
  model?: "3P" | "4P";
  seasonDays: number;
  curves: SeasonCurve[];
  currentRAvg: number | null;
  predictedLbsPerAcre: number | null;
  equation: YieldEquation | null;
  fitNote: string;
  /** Set when the fitted line slopes down. The fit summary stays in fitNote. */
  slopeNote: string | null;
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
    crop: string;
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

/** Choose a single model from season stage and evidence of canopy decline.
 * The target cutoff also applies to the planting search in the API route. */
export function forecastEstimate(input: EstimateInput): Estimate {
  const elapsed = input.todayDaysAfterPlanting;
  const seasons = input.seasons.map(season => season.kind === "prior" ? season : {
    ...season, observations: season.observations.filter(o => o.day <= elapsed),
  });
  const capped = { ...input, seasons };
  if (elapsed >= 0 && elapsed < input.seasonDays && (input.crop ?? "cotton") === "cotton" &&
      (input.vegetationIndex ?? DEFAULT_VEGETATION_INDEX) === "canopeo") {
    // Refit all calibration seasons with the same canopy model as the target.
    const split = fitEstimate(capped, "4P");
    const target = split.curves.find(curve => curve.kind === "current");
    // With no point on the declining limb, any decline width gives the same
    // residual. Use a shared log-width instead of the optimizer's starting value.
    if ((target?.postPeakDates ?? 0) > 0 && split.predictedLbsPerAcre != null) return split;
  }
  return estimateFromObservations(capped);
}

export function estimateFromObservations(input: EstimateInput): Estimate {
  return fitEstimate(input, "3P");
}

function fitEstimate(input: EstimateInput, model: "3P" | "4P"): Estimate {
  const seasonDays = input.seasonDays;
  const grid = fiveDayGrid(seasonDays);
  const index = input.vegetationIndex ?? DEFAULT_VEGETATION_INDEX;
  const curves = input.seasons.map((season) => fitSeason(season, grid, index, seasonDays, model));
  const current = curves.find((curve) => curve.kind === "current") ?? null;
  const priors = curves.filter((curve) => curve.kind === "prior");
  const failedYears = priors.filter((curve) => !curve.ok).map((curve) => curve.year);
  const fittedPriors = priors.filter((curve) => curve.ok);

  const series = grid.map((day) => comparisonAt(day, current, fittedPriors));
  // The fitted tails can be arbitrarily close to zero. Scale the cutoff to
  // the historical curve because the five indices have different ranges.
  const historicalPeak = Math.max(0, ...series.map(point => point.earlierMeanNdvi ?? 0));
  const minimumBaseline = Math.max(0.001, 0.05 * historicalPeak);
  const lastObservationDay = current?.lastObservationDay ?? null;
  const limit = Math.min(
    seasonDays,
    Math.max(0, input.todayDaysAfterPlanting),
    lastObservationDay ?? -1,
  );
  let percentThroughDay: number | null = null;
  const used: number[] = [];
  for (const point of series) {
    const { currentNdvi, earlierMeanNdvi } = point;
    if (currentNdvi == null || currentNdvi <= 0 || earlierMeanNdvi == null || earlierMeanNdvi < minimumBaseline) continue;
    const ratio = currentNdvi / earlierMeanNdvi;
    if (!Number.isFinite(ratio)) continue;
    point.ratio = ratio;
    if (point.day > limit) continue;
    point.includedInPercent = true;
    percentThroughDay = point.day;
    used.push(ratio);
  }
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
      percentUnavailable = "The index is too low for a reliable percentage comparison.";
    }
  }

  const defaultSet = input.yieldDefault ?? "field";
  const crop = input.crop ?? "cotton";
  const earlierYears = input.seasons.filter((season) => season.kind === "prior").map((season) => season.year);
  const harvestedYields = resolveHarvestedYields(earlierYears, input.harvestedYieldsLbsPerAcre, defaultSet, crop);
  const paired = fittedPriors.flatMap((curve) => {
    const yieldRow = harvestedYields.find((row) => row.year === curve.year);
    if (!yieldRow || curve.rAvg == null) return [];
    return [{ rAvg: curve.rAvg, lbsPerAcre: yieldRow.lbsPerAcre, source: yieldRow.source }];
  });
  const currentRAvg = current?.ok ? current.rAvg : null;
  const chosen = chooseYieldEquation(paired, crop);
  const equation = chosen?.equation ?? null;
  const fitNote = chosen?.fitNote ?? "The yield equation could not be fit yet.";
  const slopeNote = chosen?.slopeNote ?? null;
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
    model,
    curves,
    currentRAvg,
    predictedLbsPerAcre,
    equation,
    fitNote: chosen ? describeFit(paired, crop) : fitNote,
    slopeNote,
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
            crop,
            usedMean: false,
            differenceLbsPerAcre: difference,
            relation,
          },
    extrapolated,
    lastObservationDay,
  };
}

function chooseYieldEquation(
  paired: readonly { rAvg: number; lbsPerAcre: number; source: HarvestedYieldSource }[],
  crop: string,
): { equation: YieldEquation; fitNote: string; slopeNote: string | null } | null {
  if (paired.length < 2) return null;
  const linear = fitYieldLinear(paired);
  if (!linear) return null;
  return {
    equation: linear,
    fitNote: describeFit(paired, crop),
    slopeNote: linear.b < 0 ? NEGATIVE_SLOPE_NOTE : null,
  };
}

function describeFit(paired: readonly { source: HarvestedYieldSource }[], crop: string = "cotton"): string {
  const entered = paired.filter((row) => row.source === "entered").length;
  const defaults = paired.length - entered;
  const name = `${texasNassName(crop)} defaults`;
  const line = entered === 0
    ? `Fit from ${paired.length} earlier seasons (${name})`
    : defaults === 0
      ? `Fit from ${entered} earlier seasons (entered)`
      : `Fit from ${entered} entered + ${defaults} ${name}`;
  return `${line}.`;
}

/** Last day kept for a season: season length, or the post-peak low before a second crop greens up. */
export function seasonCurveEndDay(observations: readonly Observation[], seasonDays: number): number {
  const end = Math.max(0, Math.floor(seasonDays));
  const points = observations
    .filter((point) => Number.isFinite(point.day) && Number.isFinite(point.ndvi) && point.day >= 0 && point.day <= end)
    .sort((a, b) => a.day - b.day);
  if (points.length < 4) return end;
  let peakIndex = 0;
  for (let index = 1; index < points.length; index += 1) {
    if ((points[index]?.ndvi ?? -Infinity) > (points[peakIndex]?.ndvi ?? -Infinity)) peakIndex = index;
  }
  const peak = points[peakIndex];
  if (!peak || peak.day <= 0) return end;
  const declineNeed = HARVEST_DROP_FRACTION * peak.ndvi;
  let declined = false;
  for (let index = peakIndex + 1; index < points.length - 1; index += 1) {
    const point = points[index];
    const previous = points[index - 1];
    const next = points[index + 1];
    if (!point || !previous || !next) continue;
    if (peak.ndvi - point.ndvi >= declineNeed) declined = true;
    if (!declined) continue;
    if (point.ndvi > previous.ndvi || point.ndvi >= next.ndvi) continue;
    const rose = points.slice(index + 1).some((later) => later.ndvi >= point.ndvi + SECOND_CROP_REBOUND);
    if (rose) return Math.min(end, point.day);
  }
  return end;
}

const HARVEST_DROP_FRACTION = 0.4;
const SECOND_CROP_REBOUND = 0.1;

function fitSeason(season: SeasonInput, grid: number[], index: VegetationIndex, seasonDays: number, model: "3P" | "4P"): SeasonCurve {
  const cutoff = seasonCurveEndDay(season.observations, seasonDays);
  const observations = season.observations
    .filter((point) => Number.isFinite(point.day) && Number.isFinite(point.ndvi) && point.day <= cutoff)
    .sort((a, b) => a.day - b.day);
  const clearDates = observations.length;
  const lastObservationDay = clearDates > 0 ? observations[clearDates - 1].day : null;
  if (clearDates < MIN_CLEAR_DATES) {
    return {
      year: season.year,
      kind: season.kind,
      ok: false,
      reason: `${season.year} has ${clearDates} clear dates. A curve needs at least ${MIN_CLEAR_DATES} clear dates, so that season was not used.`,
      clearDates,
      r2: null,
      rAvg: null,
      lastObservationDay,
      grid: grid.map((day) => ({ day, ndvi: null })),
    };
  }
  const points = observations.map(point => ({ x: point.day, y: point.ndvi }));
  const seed = fitLogNormalNdvi(points, vegetationClamp(index));
  const fit = model === "4P" && seed.x0 != null && seed.a != null && seed.b != null
    ? fitSplitCanopy(points, { x0: seed.x0, a: seed.a, b: seed.b }) : seed;
  const peak = fit.x0;
  const postPeakDates = peak == null ? undefined
    : new Set(observations.filter(point => point.day > peak).map(point => point.day)).size;
  const modeled = grid.map((day) => ({ day, ndvi: clampModeledIndex(fit.predict(day), index) }));
  const rAvg = average(
    modeled.map((point) => point.ndvi).filter((value): value is number => value != null && value >= 0),
  );
  return {
    year: season.year,
    kind: season.kind,
    ok: rAvg != null,
    reason: rAvg == null ? `${season.year} produced no modeled NDVI on the 5-day grid.` : null,
    clearDates,
    peakDay: peak ?? undefined,
    postPeakDates,
    r2: fit.r2,
    rAvg,
    lastObservationDay,
    grid: modeled,
  };
}

function comparisonAt(day: number, current: SeasonCurve | null, priors: SeasonCurve[]): RatioPoint {
  const currentNdvi = current?.ok ? (current.grid.find((point) => point.day === day)?.ndvi ?? null) : null;
  const earlierValues = priors
    .map((curve) => curve.grid.find((point) => point.day === day)?.ndvi ?? null)
    .filter((value): value is number => value != null && Number.isFinite(value) && value >= 0);
  const earlierMeanNdvi = average(earlierValues);
  return {
    day,
    currentNdvi,
    earlierMeanNdvi,
    earlierSeasonsUsed: earlierValues.length,
    ratio: null,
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
