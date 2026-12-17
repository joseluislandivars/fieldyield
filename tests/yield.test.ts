import { describe, expect, it } from "vitest";
import { addDays, effectivePlantingDate, parseIncludedYears, pastYieldYears, sameMonthDay, seasonYears, windowsFromPlantings, type YearPlanting } from "@/lib/dates";
import { reflectanceOffset } from "@/lib/sentinel";
import {
  formatAcres,
  formatClearDates,
  formatCloudPercent,
  formatDays,
  formatFitR2,
  formatLbsPerAcre,
  formatNdvi,
  formatVersusFieldAverage,
} from "@/lib/format";
import {
  LANDIVAR_2019_MODELED_NDVI,
  LANDIVAR_EXAMPLE_YIELDS_LBS_PER_ACRE,
  VIDEO_EQUATION,
  average,
  estimateFromObservations,
  evaluatePolynomial,
  fitPolynomial,
  fiveDayGrid,
  lintYieldLbsPerAcre,
  type Observation,
  type SeasonInput,
} from "@/lib/yield";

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
  it("uses the video quadratic and does not turn R Avg 0.5233 into 1489", () => {
    const atPrinted = lintYieldLbsPerAcre(0.4813, VIDEO_EQUATION);
    const atExactMean = lintYieldLbsPerAcre(average(LANDIVAR_2019_MODELED_NDVI) ?? 0, VIDEO_EQUATION);
    const at2024 = lintYieldLbsPerAcre(0.5233, VIDEO_EQUATION);
    expect(atPrinted).toBeCloseTo(-7644.7 * 0.4813 ** 2 + 10613 * 0.4813 - 1989.4, 6);
    expect(atExactMean).toBeCloseTo(1348.002559, 3);
    expect(at2024).toBeCloseTo(1470.936158817, 6);
    expect(Math.round(at2024)).toBe(1471);
    expect(Math.round(at2024)).not.toBe(1489);
    expect([...LANDIVAR_EXAMPLE_YIELDS_LBS_PER_ACRE]).toEqual([1380, 1559, 1628, 640, 912, 1224]);
    expect(average(LANDIVAR_EXAMPLE_YIELDS_LBS_PER_ACRE)).toBeCloseTo(1223.8333333333, 4);
    expect(Math.round((average(LANDIVAR_EXAMPLE_YIELDS_LBS_PER_ACRE) ?? 0) * 10) / 10).toBe(1223.8);
  });
});

describe("polynomial", () => {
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

  it("refuses a 5th-degree fit when fewer than 6 clear dates exist", () => {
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
    expect(withYields.percent).toBeCloseTo(10, 4);
    expect(withYields.percentThroughDay).toBe(30);
    expect(withYields.currentRAvg).toBeCloseTo(0.55, 2);
    expect(withYields.percent).not.toBeCloseTo((withYields.currentRAvg ?? 0) * 100, 0);
    expect(withNumbers.percent).toBeCloseTo(withYields.percent as number, 8);
    expect(withYields.yieldComparison).toBeNull();
    expect(withNumbers.yieldComparison?.enteredCount).toBe(3);
    expect(withNumbers.yieldComparison?.averageLbsPerAcre).toBe(1100);
    expect(withNumbers.equation.source).toBe("video");
    const through = withYields.series.filter((point) => point.includedInPercent);
    expect(through.every((point) => point.day <= 30)).toBe(true);
    expect(through.some((point) => point.day === 0)).toBe(true);
    expect(withYields.series.some((point) => point.day > 30 && point.includedInPercent)).toBe(false);
  });

  it("refits the quadratic only when at least three earlier seasons have both R Avg and a yield", () => {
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
    expect(result.equation.source).toBe("refit");
    expect(result.predictedLbsPerAcre).not.toBeCloseTo(lintYieldLbsPerAcre(result.currentRAvg ?? 0), 0);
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
    expect(blank.equation.source).toBe("video");
    expect(blank.percent).toBeCloseTo(result.percent as number, 6);
  });

  it("skips a day when the earlier-season mean NDVI is 0", () => {
    const result = runFlat({ current: 0.4, prior: 0, today: 150, lastDay: 140, yields: [] });
    expect(result.percent).toBeNull();
    expect(result.series.every((point) => point.ratio == null)).toBe(true);
  });

  it("drops extrapolated negative baseline NDVI from the percent and the season average", () => {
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
    expect(day0?.earlierMeanNdvi).toBeNull();
    expect(day0?.ratio).toBeNull();
    expect(day0?.includedInPercent).toBe(false);
    expect(result.series.filter((point) => point.includedInPercent).every((point) => (point.earlierMeanNdvi ?? 0) > 0)).toBe(true);
    expect(result.series.filter((point) => point.includedInPercent).every((point) => (point.currentNdvi ?? 0) > 0)).toBe(true);
    const prior = result.curves.find((curve) => curve.year === 2024);
    const modeled = prior?.grid.map((point) => point.ndvi).filter((value): value is number => value != null) ?? [];
    const nonnegative = modeled.filter((value) => value >= 0);
    expect(modeled.some((value) => value < 0)).toBe(true);
    expect(prior?.rAvg).toBeCloseTo(average(nonnegative) ?? 0, 6);
    expect(prior?.rAvg ?? 0).toBeGreaterThan(average(modeled) ?? 0);
    expect(result.equation.source).toBe("video");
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

describe("units", () => {
  it("keeps a unit on every displayed value", () => {
    expect(formatLbsPerAcre(1489)).toBe("1,489 lbs/acre");
    expect(formatDays(1)).toBe("1 day");
    expect(formatDays(35)).toBe("35 days");
    expect(formatCloudPercent(25)).toBe("25 percent");
    expect(formatNdvi(0.4813)).toBe("0.481");
    expect(formatFitR2(0.966)).toBe("0.966");
    expect(formatNdvi(0.4813)).not.toMatch(/unitless/i);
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

  it("keeps the last complete planting date while the field is empty or partial", () => {
    for (const partial of ["", "2026", "2026-03"]) {
      expect(effectivePlantingDate(partial, "2026-03-19")).toBe("2026-03-19");
      expect(() => seasonYears(partial, null)).not.toThrow();
      expect(seasonYears(partial, null)).toEqual([]);
      expect(() => sameMonthDay(partial, 2025)).not.toThrow();
      expect(() => addDays(partial, 150)).not.toThrow();
    }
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
