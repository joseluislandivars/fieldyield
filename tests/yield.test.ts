import { describe, expect, it } from "vitest";
import { addDays, effectivePlantingDate, parseIncludedYears, pastYieldYears, sameMonthDay, seasonYears, windowsFromPlantings, type YearPlanting } from "@/lib/dates";
import { reflectanceOffset } from "@/lib/sentinel";
import {
  formatAcres,
  formatClearDates,
  DEFAULT_CLOUD_PERCENT,
  formatCloudPercent,
  formatDays,
  formatFitR2,
  formatLbsPerAcre,
  formatNdvi,
  formatVersusFieldAverage,
} from "@/lib/format";
import {
  REFERENCE_FIELD_LINT_LBS_PER_ACRE,
  REFERENCE_FIELD_MEAN_LBS_PER_ACRE,
  LANDIVAR_2019_MODELED_NDVI,
  NEGATIVE_SLOPE_NOTE,
  clampModeledNdvi,
  ndviChartTicks,
  TEXAS_NASS_LINT_LBS_PER_ACRE,
  TEXAS_NASS_MEAN_LBS_PER_ACRE,
  average,
  defaultHarvestedYield,
  estimateFromObservations,
  evaluatePolynomial,
  fitPolynomial,
  fiveDayGrid,
  seasonCurveEndDay,
  lintYieldLbsPerAcre,
  readYieldAccept,
  resolveHarvestedYields,
  TEXAS_NASS_CORN_LBS_PER_ACRE,
  TEXAS_NASS_SORGHUM_LBS_PER_ACRE,
  TEXAS_NASS_WHEAT_LBS_PER_ACRE,
  nassCropFor,
  type Observation,
  type SeasonInput,
} from "@/lib/yield";
import { logNormalNdvi } from "@/lib/log-normal";
import { VEGETATION_INDEXES } from "@/lib/vegetation";
import * as yieldMath from "@/lib/yield";

describe("2019 R Avg", () => {
  it("reproduces 0.4813 from the modeled NDVI on day 0 through day 140", () => {
    expect(LANDIVAR_2019_MODELED_NDVI).toHaveLength(29);
    expect(fiveDayGrid(140)).toHaveLength(29);
    const mean = average(LANDIVAR_2019_MODELED_NDVI);
    expect(mean).not.toBeNull();
    expect(mean).toBeCloseTo(13.96 / 29, 10);
    expect(mean).toBeCloseTo(0.4813, 3);
    expect(Math.abs((mean ?? 0) - 0.4813)).toBeLessThan(0.0001);
  });
});

describe("yield equation", () => {
  it("has no hardcoded video equation", () => {
    expect("VIDEO_EQUATION" in yieldMath).toBe(false);
    expect(REFERENCE_FIELD_LINT_LBS_PER_ACRE).toEqual({
      2019: 1380,
      2020: 1559,
      2021: 1628,
      2022: 640,
      2023: 912,
      2024: 1071,
      2025: 1410,
      2026: 957,
    });
    expect(REFERENCE_FIELD_MEAN_LBS_PER_ACRE).toBe(1195);
    expect(TEXAS_NASS_MEAN_LBS_PER_ACRE).toBe(685);
    expect(readYieldAccept(null)).toBe("json");
    expect(readYieldAccept("application/json")).toBe("json");
    expect(readYieldAccept("application/x-ndjson")).toBe("ndjson");
    expect(readYieldAccept("text/event-stream, application/json")).toBe("sse");
  });

  it("uses Texas NASS by default and Field when selected", () => {
    const years = [2025, 2024, 2023, 2014];
    const texas = resolveHarvestedYields(years, [], "texas_nass");
    expect(texas.map((row) => row.lbsPerAcre)).toEqual([
      TEXAS_NASS_LINT_LBS_PER_ACRE[2025],
      TEXAS_NASS_LINT_LBS_PER_ACRE[2024],
      TEXAS_NASS_LINT_LBS_PER_ACRE[2023],
      685,
    ]);
    expect(texas[3]?.source).toBe("texas_nass_mean");
    expect(defaultHarvestedYield(2024, "texas_nass").lbsPerAcre).toBe(656);
    expect(defaultHarvestedYield(2024, "reference_field")).toEqual({ lbsPerAcre: 1071, source: "reference_field" });
    expect(defaultHarvestedYield(2018, "reference_field")).toEqual({ lbsPerAcre: 1195, source: "reference_field_mean" });
    const examples = resolveHarvestedYields([2024, 2022, 2020, 2018, 2016, 2015, 2025], [{ year: 2022, lbsPerAcre: 1000 }], "reference_field");
    expect(examples.map((row) => row.lbsPerAcre)).toEqual([1071, 1000, 1559, 1195, 1195, 1195, 1410]);
    expect(examples[1]?.source).toBe("entered");
    expect(examples[3]?.source).toBe("reference_field_mean");
    expect(examples[6]?.source).toBe("reference_field");
  });

  it("uses the matching Texas NASS series for sorghum, wheat, and corn", () => {
    expect(nassCropFor("soybean")).toBeNull();
    expect(nassCropFor("custom")).toBeNull();
    expect(defaultHarvestedYield(2024, "texas_nass", "sorghum")).toEqual({ lbsPerAcre: 3472, source: "texas_nass" });
    expect(defaultHarvestedYield(2014, "texas_nass", "sorghum")).toEqual({ lbsPerAcre: 3248, source: "texas_nass_mean" });
    expect(defaultHarvestedYield(2026, "texas_nass", "winter_wheat")).toEqual({ lbsPerAcre: 1860, source: "texas_nass" });
    expect(defaultHarvestedYield(2014, "texas_nass", "winter_wheat")).toEqual({ lbsPerAcre: 1958, source: "texas_nass_mean" });
    expect(defaultHarvestedYield(2022, "texas_nass", "corn")).toEqual({ lbsPerAcre: 5320, source: "texas_nass" });
    expect(defaultHarvestedYield(2014, "texas_nass", "corn")).toEqual({ lbsPerAcre: 6939, source: "texas_nass_mean" });
    expect(TEXAS_NASS_SORGHUM_LBS_PER_ACRE[2015]).toBe(3416);
    expect(TEXAS_NASS_WHEAT_LBS_PER_ACRE[2025]).toBe(2220);
    expect(TEXAS_NASS_CORN_LBS_PER_ACRE[2018]).toBe(6048);
    const sorghum = estimateFromObservations({
      seasonDays: 150, todayDaysAfterPlanting: 150, yieldDefault: "texas_nass", crop: "sorghum",
      harvestedYieldsLbsPerAcre: [],
      seasons: [
        { year: 2025, kind: "prior", observations: [{ day: 0, ndvi: 0.2 }, { day: 40, ndvi: 0.5 }, { day: 80, ndvi: 0.4 }, { day: 120, ndvi: 0.2 }, { day: 20, ndvi: 0.3 }, { day: 60, ndvi: 0.55 }] },
        { year: 2024, kind: "prior", observations: [{ day: 0, ndvi: 0.2 }, { day: 40, ndvi: 0.6 }, { day: 80, ndvi: 0.45 }, { day: 120, ndvi: 0.2 }, { day: 20, ndvi: 0.35 }, { day: 60, ndvi: 0.62 }] },
        { year: 2026, kind: "current", observations: [{ day: 0, ndvi: 0.2 }, { day: 40, ndvi: 0.52 }, { day: 80, ndvi: 0.42 }, { day: 120, ndvi: 0.2 }, { day: 20, ndvi: 0.32 }, { day: 60, ndvi: 0.56 }] },
      ],
    });
    expect(sorghum.harvestedYields.map((row) => row.lbsPerAcre)).toEqual([2968, 3472]);
    if (sorghum.equation) expect(sorghum.fitNote).toContain("Sorghum Texas NASS");
  });

  it("fits a line from 2 or more earlier seasons", () => {
    const lineOfThree = variedSeasons({
      priors: [
        { year: 2025, ndvi: 0.4, yield: null },
        { year: 2024, ndvi: 0.55, yield: 1400 },
        { year: 2023, ndvi: 0.7, yield: null },
      ],
      currentNdvi: 0.5,
      yieldDefault: "texas_nass",
    });
    expect(lineOfThree.equation?.kind).toBe("linear");
    expect(lineOfThree.equation?.a).toBe(0);
    expect(lineOfThree.fitNote).toBe("Fit from 1 entered + 2 Cotton Texas NASS defaults.");
    expect(lineOfThree.equation?.b).toBeLessThan(0);
    expect(lineOfThree.slopeNote).toBe(NEGATIVE_SLOPE_NOTE);
    expect(lineOfThree.harvestedYields.map((row) => [row.year, row.source, row.lbsPerAcre])).toEqual([
      [2025, "texas_nass", 628],
      [2024, "entered", 1400],
      [2023, "texas_nass", 618],
    ]);
    expect(lineOfThree.predictedLbsPerAcre).not.toBeNull();
    expect(lineOfThree.predictedLbsPerAcre).toBeGreaterThanOrEqual(0);
    expect(lineOfThree.yieldComparison?.enteredCount).toBe(1);
    expect(lineOfThree.yieldComparison?.defaultCount).toBe(2);
    const onAPoint = lintYieldLbsPerAcre(lineOfThree.curves.find((curve) => curve.year === 2024)?.rAvg ?? 0, lineOfThree.equation ?? { a: 0, b: 0, c: 0 });
    expect(onAPoint).toBeGreaterThan(0);

    const linear = variedSeasons({
      priors: [
        { year: 2025, ndvi: 0.4, yield: 1000 },
        { year: 2024, ndvi: 0.6, yield: 2000 },
      ],
      currentNdvi: 0.5,
      yieldDefault: "reference_field",
    });
    expect(linear.equation?.kind).toBe("linear");
    expect(linear.equation?.a).toBe(0);
    expect(linear.predictedLbsPerAcre).toBeCloseTo(1500, 0);
    expect(linear.fitNote).toBe("Fit from 2 earlier seasons (entered).");
    expect(linear.slopeNote).toBeNull();
    expect(linear.predictedLbsPerAcre).toBeGreaterThanOrEqual(0);
    expect(linear.yieldComparison?.averageLbsPerAcre).toBe(1500);
    const landivarFit = variedSeasons({
      priors: [
        { year: 2024, ndvi: 0.4, yield: null },
        { year: 2022, ndvi: 0.5, yield: null },
        { year: 2020, ndvi: 0.6, yield: null },
      ],
      currentNdvi: 0.55,
      yieldDefault: "reference_field",
    });
    expect(landivarFit.harvestedYields.map((row) => row.lbsPerAcre)).toEqual([1071, 640, 1559]);
    expect(landivarFit.equation?.kind).toBe("linear");
    expect(landivarFit.fitNote).toBe("Fit from 3 earlier seasons (Field defaults).");
    expect(landivarFit.slopeNote).toBeNull();

    const texasLine = variedSeasons({
      priors: [
        { year: 2023, ndvi: 0.35, yield: null },
        { year: 2024, ndvi: 0.45, yield: null },
        { year: 2021, ndvi: 0.55, yield: null },
        { year: 2022, ndvi: 0.7, yield: null },
      ],
      currentNdvi: 0.5,
      yieldDefault: "texas_nass",
    });
    expect(texasLine.equation?.kind).toBe("linear");
    expect(texasLine.equation?.a).toBe(0);
    expect(texasLine.equation?.b).toBeGreaterThan(0);
    expect(texasLine.fitNote).toBe("Fit from 4 earlier seasons (Cotton Texas NASS defaults).");
    expect(texasLine.slopeNote).toBeNull();

    const short = variedSeasons({
      priors: [{ year: 2025, ndvi: 0.4, yield: 900 }],
      currentNdvi: 0.5,
      yieldDefault: "texas_nass",
    });
    expect(short.equation).toBeNull();
    expect(short.predictedLbsPerAcre).toBeNull();
    expect(short.fitNote).toBe("The yield equation could not be fit yet.");
    expect(short.slopeNote).toBeNull();
    expect(short.yieldComparison).toBeNull();

    const degenerate = variedSeasons({
      priors: [
        { year: 2025, ndvi: 0.5, yield: 800 },
        { year: 2024, ndvi: 0.5, yield: 1200 },
        { year: 2023, ndvi: 0.5, yield: 1600 },
      ],
      currentNdvi: 0.55,
      yieldDefault: "texas_nass",
    });
    expect(degenerate.equation).toBeNull();
    expect(degenerate.predictedLbsPerAcre).toBeNull();
    expect(degenerate.fitNote).toBe("The yield equation could not be fit yet.");
    expect(degenerate.slopeNote).toBeNull();
  });

  it("keeps every line at or above 0 and names a negative slope without replacing the fit summary", () => {
    const three = variedSeasons({
      priors: [
        { year: 2020, ndvi: 0.399, yield: 1559 },
        { year: 2022, ndvi: 0.296, yield: 640 },
        { year: 2024, ndvi: 0.407, yield: 1071 },
      ],
      currentNdvi: 0.469,
      yieldDefault: "texas_nass",
    });
    expect(three.curves.find((curve) => curve.year === 2020)?.rAvg).toBeGreaterThan(0);
    expect(three.curves.find((curve) => curve.year === 2020)?.rAvg).toBeLessThanOrEqual(1);
    expect(three.equation?.kind).toBe("linear");
    expect(three.equation?.a).toBe(0);
    expect(three.predictedLbsPerAcre).toBeGreaterThanOrEqual(0);
    expect(three.predictedLbsPerAcre).toBeCloseTo(
      Math.max(0, (three.equation?.b ?? 0) * (three.currentRAvg ?? 0) + (three.equation?.c ?? 0)),
      6,
    );
    expect(three.fitNote).toBe("Fit from 3 earlier seasons (entered).");
    expect(three.slopeNote).toBeNull();

    const four = variedSeasons({
      priors: [
        { year: 2021, ndvi: 0.3, yield: 750 },
        { year: 2022, ndvi: 0.4, yield: 1150 },
        { year: 2023, ndvi: 0.5, yield: 1150 },
        { year: 2024, ndvi: 0.6, yield: 750 },
      ],
      currentNdvi: 0.8,
      yieldDefault: "texas_nass",
    });
    expect(four.equation?.kind).toBe("linear");
    expect(four.equation?.a).toBe(0);
    expect(four.predictedLbsPerAcre).toBeGreaterThanOrEqual(0);
    expect(four.predictedLbsPerAcre).toBeCloseTo(
      Math.max(0, (four.equation?.b ?? 0) * (four.currentRAvg ?? 0) + (four.equation?.c ?? 0)),
      6,
    );
    expect(four.fitNote).toBe("Fit from 4 earlier seasons (entered).");
    expect(four.fitNote).not.toContain("Linear fit");

    const held = variedSeasons({
      priors: [
        { year: 2021, ndvi: 0.35, yield: 700 },
        { year: 2022, ndvi: 0.45, yield: 900 },
        { year: 2023, ndvi: 0.55, yield: 1100 },
        { year: 2024, ndvi: 0.65, yield: 1300 },
      ],
      currentNdvi: 0.5,
      yieldDefault: "texas_nass",
    });
    expect(held.equation?.kind).toBe("linear");
    expect(held.equation?.a).toBe(0);
    expect(held.predictedLbsPerAcre).toBeGreaterThanOrEqual(0);
    expect(held.predictedLbsPerAcre).toBeCloseTo(
      Math.max(0, (held.equation?.b ?? 0) * (held.currentRAvg ?? 0) + (held.equation?.c ?? 0)),
      6,
    );
    expect(held.slopeNote).toBeNull();
    expect(held.fitNote).toBe("Fit from 4 earlier seasons (entered).");

    const clamped = variedSeasons({
      priors: [
        { year: 2024, ndvi: 0.4, yield: 400 },
        { year: 2023, ndvi: 0.5, yield: 200 },
        { year: 2022, ndvi: 0.6, yield: 10 },
      ],
      currentNdvi: 1.1,
      yieldDefault: "texas_nass",
    });
    expect(clamped.equation?.kind).toBe("linear");
    expect(clamped.equation?.b).toBeLessThan(0);
    expect(clamped.predictedLbsPerAcre).toBe(0);
    expect(clamped.fitNote).toBe("Fit from 3 earlier seasons (entered).");
    expect(clamped.slopeNote).toBe(NEGATIVE_SLOPE_NOTE);
  });
});

describe("season curve", () => {
  it("recovers a 5th-degree curve and reports R²", () => {
    const coefficients = [0.2, 0.01, -0.0002, 1.5e-6, -4e-9, 3e-12];
    const days = [0, 10, 25, 40, 60, 80, 100, 120, 140];
    const points = days.map((day) => ({ x: day, y: evaluatePolynomial(coefficients, day) }));
    const fit = fitPolynomial(points, 5);
    expect(fit).not.toBeNull();
    expect(fit?.r2).toBeCloseTo(1, 8);
    coefficients.forEach((coefficient, index) => {
      expect(fit?.coefficients[index]).toBeCloseTo(coefficient, index < 3 ? 6 : 4);
    });
  });

  it("keeps a 3-parameter log-normal season curve inside 0 to 1", () => {
    expect(ndviChartTicks()).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
    expect(ndviChartTicks().every((tick) => tick >= 0 && tick <= 1)).toBe(true);
    expect(ndviChartTicks().length).toBeGreaterThanOrEqual(6);
    expect(ndviChartTicks().length).toBeLessThanOrEqual(10);

    const sparse = [
      { days: [20, 40, 60, 80, 100, 120], values: [0.25, 0.45, 0.7, 0.8, 0.6, 0.35] },
      { days: [15, 35, 55, 75, 95, 115, 135], values: [0.2, 0.4, 0.65, 0.85, 0.7, 0.45, 0.25] },
      { days: [10, 25, 40, 55, 70, 90, 110, 130], values: [0.18, 0.3, 0.5, 0.7, 0.82, 0.75, 0.5, 0.28] },
      { days: [10, 25, 40, 55, 70, 85, 100, 120, 140], values: [0.15, 0.28, 0.45, 0.62, 0.78, 0.8, 0.65, 0.4, 0.22] },
      { days: [5, 15, 30, 45, 60, 75, 90, 105, 120, 130, 140, 150], values: [0.12, 0.2, 0.35, 0.55, 0.72, 0.84, 0.8, 0.66, 0.48, 0.36, 0.24, 0.16] },
    ];
    for (const sample of sparse) {
      const observations = sample.days.map((day, index) => ({ day, ndvi: sample.values[index] ?? 0 }));
      const result = estimateFromObservations({
        seasonDays: 150,
        todayDaysAfterPlanting: 150,
        harvestedYieldsLbsPerAcre: [],
        seasons: [
          { year: 2026, kind: "current", observations },
          { year: 2024, kind: "prior", observations },
        ],
      });
      for (const curve of result.curves) {
        expect(curve.ok).toBe(true);
        expect(curve.r2).not.toBeNull();
        const kept = curve.grid.map((point) => point.ndvi).filter((value): value is number => value != null);
        expect(curve.rAvg).toBeCloseTo(average(kept) ?? 0, 6);
        expect(curve.grid.find((point) => point.day === 0)?.ndvi).toBe(0);
        for (const point of curve.grid) {
          expect(point.ndvi).toBeGreaterThanOrEqual(0);
          expect(point.ndvi).toBeLessThanOrEqual(1);
        }
        const series = result.series.find((point) => point.day === 40);
        expect(series?.currentNdvi).toBe(curve.grid.find((point) => point.day === 40)?.ndvi ?? null);
      }
    }
  });

  it("refuses a curve when fewer than 6 clear dates exist", () => {
    const result = estimateFromObservations({
      seasonDays: 150,
      todayDaysAfterPlanting: 40,
      harvestedYieldsLbsPerAcre: [],
      seasons: [
        { year: 2026, kind: "current", observations: [{ day: 0, ndvi: 0.2 }, { day: 10, ndvi: 0.3 }, { day: 20, ndvi: 0.4 }] },
        ...priorFlats(0.4),
      ],
    });
    const current = result.curves.find((curve) => curve.kind === "current");
    expect(current?.ok).toBe(false);
    expect(current?.reason).toMatch(/at least 6/);
    expect(result.predictedLbsPerAcre).toBeNull();
    expect(result.percent).toBeNull();
  });
});

describe("field average percent", () => {
  it.each(VEGETATION_INDEXES)("omits unstable ratios but preserves modeled %s values and the yield fit", (vegetationIndex) => {
    const observations = (peak: number, width: number) => fiveDayGrid(150).map(day => ({
      day, ndvi: logNormalNdvi(day, peak, 90, width),
    }));
    const input = {
      seasonDays: 150, vegetationIndex,
      harvestedYieldsLbsPerAcre: [{ year: 2020, lbsPerAcre: 800 }, { year: 2022, lbsPerAcre: 1200 }],
      seasons: [
        { year: 2024, kind: "current", observations: observations(0.55, 0.35) },
        { year: 2022, kind: "prior", observations: observations(0.8, 0.25) },
        { year: 2020, kind: "prior", observations: observations(0.4, 0.25) },
      ] satisfies SeasonInput[],
    };
    const early = estimateFromObservations({ ...input, todayDaysAfterPlanting: 15 });
    const full = estimateFromObservations({ ...input, todayDaysAfterPlanting: 150 });
    const tail = full.series.find(point => point.day === 15)!;
    expect(tail.currentNdvi! / tail.earlierMeanNdvi!).toBeGreaterThan(10000);
    expect(tail.ratio).toBeNull();
    expect(tail.includedInPercent).toBe(false);
    expect(early.percent).toBeNull();
    expect(early.percentThroughDay).toBeNull();
    expect(early.percentUnavailable).toMatch(/too low/);
    // Day 45 is above 0.001, but still below 5% of the historical peak.
    expect(full.series.find(point => point.day === 45)?.ratio).toBeNull();
    expect(full.series.find(point => point.day === 90)?.ratio).toBeCloseTo(0.55 / 0.6, 4);
    const valid = full.series.filter(point => point.earlierMeanNdvi! >= 0.03);
    expect(full.percent).toBeCloseTo(100 * (average(valid.map(p => p.currentNdvi! / p.earlierMeanNdvi!))! - 1), 6);
    expect(full.currentRAvg).toBeCloseTo(average(full.curves[0].grid.map(p => p.ndvi!))!, 9);
    expect(full.predictedLbsPerAcre).not.toBeNull();
    expect(early.predictedLbsPerAcre).toBe(full.predictedLbsPerAcre);
  });

  it("is the mean NDVI ratio through the latest usable day, not R Avg, and does not need yields", () => {
    const withYields = runFlat({ current: 0.55, prior: 0.5, today: 35, lastDay: 30, yields: [] });
    const withNumbers = runFlat({
      current: 0.55,
      prior: 0.5,
      today: 35,
      lastDay: 30,
      yields: [
        { year: 2025, lbsPerAcre: 1000 },
        { year: 2024, lbsPerAcre: 1100 },
        { year: 2023, lbsPerAcre: 1200 },
      ],
    });
    const usedRatios = withYields.series.filter((point) => point.includedInPercent).map((point) => point.ratio).filter((value): value is number => value != null);
    expect(withYields.percent).toBeCloseTo(((average(usedRatios) ?? 0) - 1) * 100, 6);
    expect(withYields.percentThroughDay).toBe(30);
    expect(withYields.currentRAvg).toBeGreaterThan(0);
    expect(withYields.currentRAvg).toBeLessThanOrEqual(1);
    expect(withYields.percent).not.toBeCloseTo((withYields.currentRAvg ?? 0) * 100, 0);
    expect(withNumbers.percent).toBeCloseTo(withYields.percent as number, 8);
    expect(withYields.equation).toBeNull();
    expect(withNumbers.equation).toBeNull();
    const through = withYields.series.filter((point) => point.includedInPercent);
    expect(through.every((point) => point.day <= 30)).toBe(true);
    expect(withYields.series.find((point) => point.day === 0)?.currentNdvi).toBe(0);
    expect(through.some((point) => point.day === 0)).toBe(false);
    expect(withYields.series.some((point) => point.day > 30 && point.includedInPercent)).toBe(false);
  });

  it("fits a line when at least two earlier seasons have both R Avg and a yield", () => {
    const result = estimateFromObservations({
      seasonDays: 150,
      todayDaysAfterPlanting: 150,
      harvestedYieldsLbsPerAcre: [
        { year: 2025, lbsPerAcre: 900 },
        { year: 2024, lbsPerAcre: 1400 },
        { year: 2023, lbsPerAcre: 1600 },
      ],
      seasons: [
        { year: 2026, kind: "current", observations: flat(0.6, 140) },
        { year: 2025, kind: "prior", observations: flat(0.4, 140) },
        { year: 2024, kind: "prior", observations: flat(0.55, 140) },
        { year: 2023, kind: "prior", observations: flat(0.7, 140) },
        { year: 2022, kind: "prior", observations: flat(0.45, 140) },
        { year: 2021, kind: "prior", observations: flat(0.5, 140) },
      ],
    });
    expect(result.equation?.kind).toBe("linear");
    expect(result.equation?.a).toBe(0);
    expect(result.predictedLbsPerAcre).toBeGreaterThanOrEqual(0);
    expect(result.fitNote).toBe("Fit from 3 entered + 2 Field defaults.");
    expect(result.fitNote).not.toContain("Linear fit");
    const blank = estimateFromObservations({
      seasonDays: 150,
      todayDaysAfterPlanting: 150,
      harvestedYieldsLbsPerAcre: [],
      seasons: [
        { year: 2026, kind: "current", observations: flat(0.6, 140) },
        { year: 2025, kind: "prior", observations: flat(0.4, 140) },
        { year: 2024, kind: "prior", observations: flat(0.55, 140) },
        { year: 2023, kind: "prior", observations: flat(0.7, 140) },
        { year: 2022, kind: "prior", observations: flat(0.45, 140) },
        { year: 2021, kind: "prior", observations: flat(0.5, 140) },
      ],
    });
    expect(blank.equation?.kind).toBe("linear");
    expect(blank.equation?.a).toBe(0);
    expect(blank.fitNote).toBe("Fit from 5 earlier seasons (Field defaults).");
    expect(blank.fitNote).not.toContain("Linear fit");
    expect(blank.percent).toBeCloseTo(result.percent as number, 6);
  });

  it("skips a day when the earlier-season mean NDVI is 0", () => {
    const result = runFlat({ current: 0.4, prior: 0, today: 150, lastDay: 140, yields: [] });
    const day0 = result.series.find((point) => point.day === 0);
    expect(day0?.earlierMeanNdvi).toBe(0);
    expect(day0?.currentNdvi).toBe(0);
    expect(day0?.ratio).toBeNull();
    expect(day0?.includedInPercent).toBe(false);
    expect(result.series.filter((point) => point.includedInPercent).every((point) => (point.earlierMeanNdvi ?? 0) > 0)).toBe(true);
    expect(result.series.filter((point) => point.includedInPercent).every((point) => (point.currentNdvi ?? 0) > 0)).toBe(true);
  });

  it("counts a negative modeled NDVI as 0 in the season average", () => {
    const coefficients = [-0.35, 0.028, -0.00012, 0, 0, 0];
    const days = [20, 40, 60, 80, 100, 120, 140];
    const observations = days.map((day) => ({ day, ndvi: evaluatePolynomial(coefficients, day) }));
    expect(observations.every((point) => point.ndvi > 0)).toBe(true);
    expect(evaluatePolynomial(coefficients, 0)).toBeLessThan(0);
    const result = estimateFromObservations({
      seasonDays: 150,
      todayDaysAfterPlanting: 150,
      harvestedYieldsLbsPerAcre: [],
      seasons: [
        { year: 2026, kind: "current", observations: observations.map((point) => ({ day: point.day, ndvi: point.ndvi * 1.25 })) },
        { year: 2024, kind: "prior", observations },
        { year: 2022, kind: "prior", observations },
        { year: 2020, kind: "prior", observations },
      ],
    });
    const day0 = result.series.find((point) => point.day === 0);
    expect(day0?.earlierMeanNdvi).toBe(0);
    expect(day0?.currentNdvi).toBe(0);
    expect(day0?.ratio).toBeNull();
    expect(day0?.includedInPercent).toBe(false);
    expect(result.series.filter((point) => point.includedInPercent).every((point) => (point.earlierMeanNdvi ?? 0) > 0)).toBe(true);
    expect(result.series.filter((point) => point.includedInPercent).every((point) => (point.currentNdvi ?? 0) > 0)).toBe(true);
    const prior = result.curves.find((curve) => curve.year === 2024);
    const modeled = prior?.grid ?? [];
    const kept = modeled.map((point) => point.ndvi).filter((value): value is number => value != null);
    expect(modeled.find((point) => point.day === 0)?.ndvi).toBe(0);
    expect(kept.some((value) => value === 0)).toBe(true);
    expect(kept.every((value) => value >= 0 && value <= 1)).toBe(true);
    expect(prior?.rAvg).toBeCloseTo(average(kept) ?? 0, 6);
    const withoutZeros = kept.filter((value) => value > 0);
    expect(prior?.rAvg).not.toBeCloseTo(average(withoutZeros) ?? 0, 6);
    expect(result.equation).toBeNull();
  });
});

describe("sentinel reflectance offset", () => {
  it("does not apply the Collection 1 offset to the older COGs", () => {
    expect(reflectanceOffset("sentinel-2-c1-l2a", -0.1)).toBe(-0.1);
    expect(reflectanceOffset("sentinel-2-l2a", -0.1)).toBe(0);
    expect(reflectanceOffset("sentinel-2-l2a", 0)).toBe(0);
    const red = 1132 * 0.0001;
    const nir = 1732 * 0.0001;
    const withOffset = ((nir - 0.1) - (red - 0.1)) / ((nir - 0.1) + (red - 0.1));
    const withoutOffset = (nir - red) / (nir + red);
    expect(withoutOffset).toBeCloseTo(0.209, 2);
    expect(withOffset).toBeGreaterThan(0.6);
  });
});

describe("season length and double-crop cutoff", () => {
  it("allows a 300-day season grid", () => {
    expect(fiveDayGrid(300).at(-1)).toBe(300);
    expect(fiveDayGrid(270)).toContain(270);
  });

  it("cuts the curve at the post-peak low before a second crop rises", () => {
    const observations = [
      { day: 0, ndvi: 0.2 },
      { day: 40, ndvi: 0.45 },
      { day: 80, ndvi: 0.7 },
      { day: 110, ndvi: 0.4 },
      { day: 130, ndvi: 0.28 },
      { day: 150, ndvi: 0.46 },
      { day: 170, ndvi: 0.62 },
    ];
    expect(seasonCurveEndDay(observations, 180)).toBe(130);
    const curve = estimateFromObservations({
      seasonDays: 180,
      todayDaysAfterPlanting: 180,
      harvestedYieldsLbsPerAcre: [],
      seasons: [{ year: 2026, kind: "current", observations }],
    }).curves[0];
    expect(curve?.lastObservationDay).toBe(130);
  });

  it("does not truncate a single-crop curve after a 15 to 20 percent stress dip and recovery", () => {
    const stressed = [
      { day: 0, ndvi: 0.18 },
      { day: 40, ndvi: 0.48 },
      { day: 80, ndvi: 0.72 },
      { day: 100, ndvi: 0.59 },
      { day: 120, ndvi: 0.7 },
      { day: 150, ndvi: 0.52 },
    ];
    expect((0.72 - 0.59) / 0.72).toBeGreaterThan(0.15);
    expect((0.72 - 0.59) / 0.72).toBeLessThan(0.2);
    expect(seasonCurveEndDay(stressed, 150)).toBe(150);
  });

  it("truncates a double-crop curve at a deep harvest trough before the second green-up", () => {
    const doubleCrop = [
      { day: 0, ndvi: 0.16 },
      { day: 45, ndvi: 0.5 },
      { day: 85, ndvi: 0.74 },
      { day: 115, ndvi: 0.36 },
      { day: 130, ndvi: 0.22 },
      { day: 150, ndvi: 0.4 },
      { day: 170, ndvi: 0.58 },
    ];
    expect(0.74 - 0.22).toBeGreaterThanOrEqual(0.4 * 0.74);
    expect(0.4 - 0.22).toBeGreaterThanOrEqual(0.1);
    expect(seasonCurveEndDay(doubleCrop, 180)).toBe(130);
  });

  it("keeps a mid-season dip and a defoliation decline that does not rise again", () => {
    const dip = [
      { day: 0, ndvi: 0.2 },
      { day: 30, ndvi: 0.5 },
      { day: 50, ndvi: 0.32 },
      { day: 70, ndvi: 0.55 },
      { day: 100, ndvi: 0.72 },
      { day: 140, ndvi: 0.5 },
    ];
    expect(seasonCurveEndDay(dip, 150)).toBe(150);
    const defoliated = [
      { day: 0, ndvi: 0.18 },
      { day: 50, ndvi: 0.6 },
      { day: 90, ndvi: 0.75 },
      { day: 120, ndvi: 0.4 },
      { day: 150, ndvi: 0.22 },
    ];
    expect(seasonCurveEndDay(defoliated, 150)).toBe(150);
  });
});

describe("units", () => {
  it("keeps a unit on every displayed value", () => {
    expect(formatLbsPerAcre(1489)).toBe("1,489 lbs/acre");
    expect(formatDays(1)).toBe("1 day");
    expect(formatDays(35)).toBe("35 days");
    expect(DEFAULT_CLOUD_PERCENT).toBe(25);
    expect(formatCloudPercent(DEFAULT_CLOUD_PERCENT)).toBe("25 percent");
    expect(formatNdvi(0.4813)).toBe("0.481");
    expect(formatFitR2(0.966)).toBe("0.966");
    expect(formatClearDates(13)).toBe("13 clear dates");
    expect(formatAcres(120.4)).toContain("acres");
    expect(formatVersusFieldAverage(12)).toBe("12% above the field average");
    expect(formatVersusFieldAverage(-8)).toBe("8% below the field average");
    expect(formatVersusFieldAverage(0)).toBe("0% from the field average");
  });
});

describe("planting date assumption", () => {
  it("uses the entered date only for that year, and moves February 29 to February 28 on fallback", () => {
    expect(sameMonthDay("2024-02-29", 2025)).toBe("2025-02-28");
    const plantings: YearPlanting[] = [
      { year: 2026, date: "2026-03-19", source: "entered" },
      { year: 2024, date: "2024-04-02", source: "estimated" },
      { year: 2022, date: "2022-03-19", source: "fallback" },
    ];
    const windows = windowsFromPlantings(plantings, 150, 2026);
    expect(windows.map((window) => [window.year, window.kind, window.start])).toEqual([
      [2026, "current", "2026-03-19"],
      [2024, "prior", "2024-04-02"],
      [2022, "prior", "2022-03-19"],
    ]);
    expect(windows[1]?.end).toBe(addDays("2024-04-02", 150));
    expect(windows.map((window) => window.start)).not.toContain("2024-03-19");
  });

  it("downloads and models only the listed years, and keeps the previous five when blank", () => {
    expect(parseIncludedYears("")).toBeNull();
    expect(parseIncludedYears("  ")).toBeNull();
    const listed = parseIncludedYears("2020, 2022, 2024, 2026");
    expect(listed).toEqual([2020, 2022, 2024, 2026]);
    const years = seasonYears("2026-05-01", listed);
    expect(years.map((row) => [row.year, row.kind])).toEqual([
      [2026, "current"],
      [2024, "prior"],
      [2022, "prior"],
      [2020, "prior"],
    ]);
    expect(years.map((row) => row.year)).not.toContain(2025);
    expect(years.map((row) => row.year)).not.toContain(2023);
    expect(years.map((row) => row.year)).not.toContain(2021);
    const baseline = parseIncludedYears("2020, 2022, 2024");
    expect(baseline).toEqual([2020, 2022, 2024]);
    const withoutPlantingYear = seasonYears("2026-03-19", baseline);
    expect(withoutPlantingYear.map((row) => [row.year, row.kind])).toEqual([
      [2026, "current"],
      [2024, "prior"],
      [2022, "prior"],
      [2020, "prior"],
    ]);
    expect(pastYieldYears("2026-03-19", "")).toEqual([2025, 2024, 2023, 2022, 2021]);
    expect(pastYieldYears("2026-03-19", "2020, 2022, 2024")).toEqual([2024, 2022, 2020]);
    expect(pastYieldYears("2026-03-19", "2020, 2022, 2024, 2026")).toEqual([2024, 2022, 2020]);
    expect(pastYieldYears("2026-03-19", "2020, 20")).toEqual([2020]);
    expect(pastYieldYears("2026-03-19", "20")).toEqual([]);
  });

  it("uses the latest listed year when the planting date is blank, and the Chicago year when both are blank", () => {
    const today = "2026-12-17";
    const listed = seasonYears("", [2025, 2023, 2021, 2019], today);
    expect(listed.map((row) => [row.year, row.kind])).toEqual([
      [2025, "current"],
      [2023, "prior"],
      [2021, "prior"],
      [2019, "prior"],
    ]);
    expect(listed.map((row) => row.year)).not.toContain(2026);
    expect(pastYieldYears("", "2025, 2023, 2021, 2019", today)).toEqual([2023, 2021, 2019]);
    const bothBlank = seasonYears("", null, today);
    expect(bothBlank.map((row) => [row.year, row.kind])).toEqual([
      [2026, "current"],
      [2025, "prior"],
      [2024, "prior"],
      [2023, "prior"],
      [2022, "prior"],
      [2021, "prior"],
    ]);
    expect(pastYieldYears("", "", today)).toEqual([2025, 2024, 2023, 2022, 2021]);
    expect(seasonYears("2026-03-19", [2020, 2022, 2024], today).map((row) => [row.year, row.kind])).toEqual([
      [2026, "current"],
      [2024, "prior"],
      [2022, "prior"],
      [2020, "prior"],
    ]);
  });

  it("keeps the last complete planting date while the field is empty or partial", () => {
    for (const partial of ["", "2026", "2026-03"]) {
      expect(effectivePlantingDate(partial, "2026-03-19")).toBe("2026-03-19");
      expect(() => seasonYears(partial, null, "2026-12-17")).not.toThrow();
      expect(() => sameMonthDay(partial, 2025)).not.toThrow();
      expect(() => addDays(partial, 150)).not.toThrow();
    }
    expect(seasonYears("2026", null, "2026-12-17")).toEqual([]);
    expect(seasonYears("2026-03", null, "2026-12-17")).toEqual([]);
    expect(effectivePlantingDate("2026-03-19", "2026-05-01")).toBe("2026-03-19");
    expect(seasonYears("2026-03-19", [2026, 2024, 2022, 2020]).map((row) => row.year)).toEqual([2026, 2024, 2022, 2020]);
  });
});

function flat(value: number, lastDay: number): Observation[] {
  const days = [0, 5, 10, 15, 20, 25, 30, 45, 60, 80, 100, 120, 140].filter((day) => day <= lastDay);
  return days.map((day) => ({ day, ndvi: value }));
}

function priorFlats(value: number): SeasonInput[] {
  return [2025, 2024, 2023, 2022, 2021].map((year) => ({
    year,
    kind: "prior" as const,
    observations: flat(value, 140),
  }));
}

function variedSeasons(options: {
  priors: { year: number; ndvi: number; yield: number | null }[];
  currentNdvi: number;
  yieldDefault: "texas_nass" | "reference_field";
}) {
  return estimateFromObservations({
    seasonDays: 150,
    todayDaysAfterPlanting: 150,
    yieldDefault: options.yieldDefault,
    harvestedYieldsLbsPerAcre: options.priors.flatMap((row) => (row.yield == null ? [] : [{ year: row.year, lbsPerAcre: row.yield }])),
    seasons: [
      { year: 2026, kind: "current", observations: flat(options.currentNdvi, 140) },
      ...options.priors.map((row) => ({ year: row.year, kind: "prior" as const, observations: flat(row.ndvi, 140) })),
    ],
  });
}

function runFlat(options: { current: number; prior: number; today: number; lastDay: number; yields: { year: number; lbsPerAcre: number }[] }) {
  return estimateFromObservations({
    seasonDays: 150,
    todayDaysAfterPlanting: options.today,
    harvestedYieldsLbsPerAcre: options.yields,
    seasons: [
      { year: 2026, kind: "current", observations: flat(options.current, options.lastDay) },
      ...priorFlats(options.prior),
    ],
  });
}
