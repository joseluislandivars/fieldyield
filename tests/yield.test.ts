import { describe, expect, it } from "vitest";
import { addDays, capCurrentSeason, effectivePlantingDate, parseIncludedYears, pastYieldYears, seasonInputError, sameMonthDay, seasonYears, windowsFromPlantings, type YearPlanting } from "@/lib/dates";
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
  LANDIVAR_2019_MODELED_NDVI,
  NEGATIVE_SLOPE_NOTE,
  TEXAS_NASS_LINT_LBS_PER_ACRE,
  TEXAS_NASS_MEAN_LBS_PER_ACRE,
  average,
  defaultHarvestedYield,
  estimateFromObservations,
  fiveDayGrid,
  seasonCurveEndDay,
  lintYieldLbsPerAcre,
  readYieldAccept,
  resolveHarvestedYields,
  TEXAS_NASS_CORN_LBS_PER_ACRE,
  TEXAS_NASS_SORGHUM_LBS_PER_ACRE,
  TEXAS_NASS_WHEAT_LBS_PER_ACRE,
  nassCropFor,
} from "@/lib/yield";
import { VEGETATION_INDEXES } from "@/lib/vegetation";
import * as yieldMath from "@/lib/yield";
import { countySeasons, countyYields } from "./calhoun";
import { sentinelCounty } from "./real-data";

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
    expect(TEXAS_NASS_MEAN_LBS_PER_ACRE).toBe(685);
    expect(readYieldAccept(null)).toBe("json");
    expect(readYieldAccept("application/json")).toBe("json");
    expect(readYieldAccept("application/x-ndjson")).toBe("ndjson");
    expect(readYieldAccept("text/event-stream, application/json")).toBe("sse");
  });

  it("only uses listed Texas yields for explicit selections", () => {
    const years = [2025, 2024, 2023, 2014];
    const texas = resolveHarvestedYields(years, [], "texas_nass");
    expect(texas.map((row) => row.lbsPerAcre)).toEqual([
      TEXAS_NASS_LINT_LBS_PER_ACRE[2025],
      TEXAS_NASS_LINT_LBS_PER_ACRE[2024],
      TEXAS_NASS_LINT_LBS_PER_ACRE[2023],
    ]);
    expect(resolveHarvestedYields(years, [], "field")).toEqual([]);
    expect(defaultHarvestedYield(2024, "texas_nass")?.lbsPerAcre).toBe(656);
    const countyLbs = countyYields([2022])[0].lbsPerAcre;
    const examples = resolveHarvestedYields([2024, 2022, 2020, 2018, 2016, 2015, 2025], [{ year: 2022, lbsPerAcre: countyLbs }], "texas_nass");
    expect(examples.map((row) => row.lbsPerAcre)).toEqual([656, countyLbs, 696, 783, 748, 610, 628]);
    expect(examples[1]?.source).toBe("entered");
    expect(examples[3]?.source).toBe("texas_nass");
  });

  it("uses the matching Texas NASS series for sorghum, wheat, and corn", () => {
    expect(nassCropFor("soybean")).toBe("soybean");
    expect(defaultHarvestedYield(2023, "texas_nass", "soybean")?.lbsPerAcre).toBe(1500);
    expect(defaultHarvestedYield(2024, "texas_nass", "soybean")?.lbsPerAcre).toBe(1920);
    expect(nassCropFor("custom")).toBeNull();
    expect(defaultHarvestedYield(2024, "texas_nass", "sorghum")).toEqual({ lbsPerAcre: 3472, source: "texas_nass" });
    expect(defaultHarvestedYield(2014, "texas_nass", "sorghum")).toBeNull();
    expect(defaultHarvestedYield(2026, "texas_nass", "winter_wheat")).toEqual({ lbsPerAcre: 1860, source: "texas_nass" });
    expect(defaultHarvestedYield(2014, "texas_nass", "winter_wheat")).toBeNull();
    expect(defaultHarvestedYield(2022, "texas_nass", "corn")).toEqual({ lbsPerAcre: 5320, source: "texas_nass" });
    expect(defaultHarvestedYield(2014, "texas_nass", "corn")).toBeNull();
    expect(TEXAS_NASS_SORGHUM_LBS_PER_ACRE[2015]).toBe(3416);
    expect(TEXAS_NASS_WHEAT_LBS_PER_ACRE[2025]).toBe(2220);
    expect(TEXAS_NASS_CORN_LBS_PER_ACRE[2018]).toBe(6048);
    const sorghum = estimateFromObservations({
      seasonDays: 150, todayDaysAfterPlanting: 150, yieldDefault: "texas_nass", crop: "sorghum",
      harvestedYieldsLbsPerAcre: [],
      seasons: countySeasons([2025, 2024]),
    });
    expect(sorghum.harvestedYields.map((row) => row.lbsPerAcre)).toEqual([3472]);
    if (sorghum.equation) expect(sorghum.fitNote).toContain("Sorghum Texas NASS");
  });

  it("fits a line from the published county seasons", () => {
    const estimate = estimateFromObservations({
      seasonDays: 150, todayDaysAfterPlanting: 150, yieldDefault: "field",
      harvestedYieldsLbsPerAcre: countyYields([2023, 2021, 2019]),
      seasons: countySeasons([2025, 2023, 2021, 2019]),
    });
    expect(estimate.equation?.kind).toBe("linear");
    expect(estimate.equation?.a).toBe(0);
    expect(estimate.fitNote).toBe("Fit from 3 earlier seasons (entered).");
    expect(estimate.predictedLbsPerAcre).toBeGreaterThanOrEqual(0);
    expect(estimate.harvestedYields.map((row) => [row.year, row.source, row.lbsPerAcre])).toEqual([
      [2023, "entered", 752],
      [2021, "entered", 1048],
      [2019, "entered", 895],
    ]);

    const texasLine = estimateFromObservations({
      seasonDays: 150, todayDaysAfterPlanting: 150, yieldDefault: "texas_nass",
      harvestedYieldsLbsPerAcre: [],
      seasons: countySeasons([2025, 2023, 2021, 2019]),
    });
    expect(texasLine.equation?.kind).toBe("linear");
    expect(texasLine.fitNote).toContain("Cotton Texas NASS");

    const short = estimateFromObservations({
      seasonDays: 150, todayDaysAfterPlanting: 150, yieldDefault: "field",
      harvestedYieldsLbsPerAcre: countyYields([2023]),
      seasons: countySeasons([2025, 2023]),
    });
    expect(short.equation).toBeNull();
    expect(short.predictedLbsPerAcre).toBeNull();
  });

  it("keeps the county prediction at or above 0", () => {
    const estimate = estimateFromObservations({
      seasonDays: 150, todayDaysAfterPlanting: 150,
      harvestedYieldsLbsPerAcre: countyYields([2023, 2021, 2019]),
      seasons: countySeasons([2025, 2023, 2021, 2019]),
    });
    expect(estimate.predictedLbsPerAcre).toBeGreaterThanOrEqual(0);
    expect(estimate.predictedLbsPerAcre).toBeCloseTo(
      Math.max(0, (estimate.equation?.b ?? 0) * (estimate.currentRAvg ?? 0) + (estimate.equation?.c ?? 0)),
      6,
    );
  });
});

describe("season curve", () => {
  it("fits the published county season and reports R²", () => {
    const seasons = countySeasons([2025, 2023]);
    const result = estimateFromObservations({
      seasonDays: 150, todayDaysAfterPlanting: 150,
      harvestedYieldsLbsPerAcre: countyYields([2023]),
      seasons,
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
    }
  });

  it("refuses a curve when the published season is cut below 6 clear dates", () => {
    const seasons = countySeasons([2025, 2023, 2021, 2019]);
    seasons[0].observations = seasons[0].observations.slice(0, 3);
    const result = estimateFromObservations({
      seasonDays: 150, todayDaysAfterPlanting: 40,
      harvestedYieldsLbsPerAcre: countyYields([2023, 2021, 2019]),
      seasons,
    });
    const current = result.curves.find((curve) => curve.kind === "current");
    expect(current?.ok).toBe(false);
    expect(current?.reason).toMatch(/at least 6/);
    expect(result.predictedLbsPerAcre).toBeNull();
  });
});

describe("field average percent", () => {
  it.each(VEGETATION_INDEXES)("keeps the published county percent for %s", (vegetationIndex) => {
    const input = {
      seasonDays: 150, vegetationIndex,
      harvestedYieldsLbsPerAcre: countyYields([2023, 2021, 2019]),
      seasons: countySeasons([2025, 2023, 2021, 2019]),
    };
    const full = estimateFromObservations({ ...input, todayDaysAfterPlanting: 150 });
    expect(full.percent).not.toBeNull();
    expect(full.currentRAvg).toBeCloseTo(average(full.curves[0].grid.map((point) => point.ndvi!))!, 9);
    expect(full.predictedLbsPerAcre).not.toBeNull();
  });

  it("is the mean canopy ratio through the latest usable day, and does not need yields", () => {
    const seasons = countySeasons([2025, 2023, 2021, 2019]);
    const withYields = estimateFromObservations({
      seasonDays: 150, todayDaysAfterPlanting: 150,
      harvestedYieldsLbsPerAcre: [],
      seasons,
    });
    const withNumbers = estimateFromObservations({
      seasonDays: 150, todayDaysAfterPlanting: 150,
      harvestedYieldsLbsPerAcre: countyYields([2023, 2021, 2019]),
      seasons: countySeasons([2025, 2023, 2021, 2019]),
    });
    const usedRatios = withYields.series.filter((point) => point.includedInPercent).map((point) => point.ratio).filter((value): value is number => value != null);
    expect(withYields.percent).toBeCloseTo(((average(usedRatios) ?? 0) - 1) * 100, 6);
    expect(withNumbers.percent).toBeCloseTo(withYields.percent as number, 8);
    expect(withYields.equation).toBeNull();
    expect(withNumbers.equation?.kind).toBe("linear");
  });
});

describe("sentinel reflectance offset", () => {
  it("does not apply the Collection 1 offset to the older COGs", () => {
    expect(reflectanceOffset("sentinel-2-c1-l2a", -0.1)).toBe(-0.1);
    expect(reflectanceOffset("sentinel-2-l2a", -0.1)).toBe(0);
    expect(reflectanceOffset("sentinel-2-l2a", 0)).toBe(0);
    const pixel = sentinelCounty.june.pixels.find((row) => row.scl === 4)!;
    const red = pixel.red * 0.0001;
    const nir = pixel.nir * 0.0001;
    const withOffset = ((nir - 0.1) - (red - 0.1)) / ((nir - 0.1) + (red - 0.1));
    const withoutOffset = (nir - red) / (nir + red);
    expect(withoutOffset).toBeGreaterThan(-1);
    expect(withOffset).not.toBeCloseTo(withoutOffset, 3);
  });
});

describe("season length and double-crop cutoff", () => {
  it("allows a 300-day season grid", () => {
    expect(fiveDayGrid(300).at(-1)).toBe(300);
    expect(fiveDayGrid(270)).toContain(270);
  });

  it("ends the published 2022 county curve at the observed post-peak low", () => {
    const observations = countySeasons([2022])[0].observations;
    expect(seasonCurveEndDay(observations, 150)).toBe(117);
    const curve = estimateFromObservations({
      seasonDays: 150,
      todayDaysAfterPlanting: 150,
      harvestedYieldsLbsPerAcre: [],
      seasons: [{ year: 2022, kind: "current", observations }],
    }).curves[0];
    expect(curve?.lastObservationDay).toBe(117);
  });

  it("keeps the published 2025 county curve through the season", () => {
    const observations = countySeasons([2025])[0].observations;
    expect(seasonCurveEndDay(observations, 150)).toBe(150);
  });
});

describe("units", () => {
  it("keeps a unit on every displayed value", () => {
    expect(formatLbsPerAcre(countyYields([2024])[0].lbsPerAcre)).toBe("1,201 lbs/acre");
    expect(formatDays(1)).toBe("1 day");
    expect(formatDays(35)).toBe("35 days");
    expect(DEFAULT_CLOUD_PERCENT).toBe(25);
    expect(formatCloudPercent(DEFAULT_CLOUD_PERCENT)).toBe("25 percent");
    expect(formatNdvi(0.4813)).toBe("0.481");
    expect(formatFitR2(0.966)).toBe("0.966");
    expect(formatClearDates(countySeasons([2025])[0].observations.length)).toBe("26 clear dates");
    expect(formatAcres(2092.461860006289)).toBe("2092 acres");
    expect(formatVersusFieldAverage(12)).toBe("12% above the field average");
    expect(formatVersusFieldAverage(-8)).toBe("8% below the field average");
    expect(formatVersusFieldAverage(0)).toBe("0% from the field average");
  });
});

describe("planting date assumption", () => {
  it("uses the entered date only for that year, and moves February 29 to February 28 on fallback", () => {
    expect(sameMonthDay("2024-02-29", 2025)).toBe("2025-02-28");
    const plantings: YearPlanting[] = [
      { year: 2025, date: "2025-03-15", source: "entered" },
      { year: 2024, date: "2024-04-10", source: "estimated" },
      { year: 2022, date: "2022-03-15", source: "fallback" },
    ];
    const windows = windowsFromPlantings(plantings, 150, 2025);
    expect(windows.map((window) => [window.year, window.kind, window.start])).toEqual([
      [2025, "current", "2025-03-15"],
      [2024, "prior", "2024-04-10"],
      [2022, "prior", "2022-03-15"],
    ]);
    expect(windows[1]?.end).toBe(addDays("2024-04-10", 150));
    expect(windows.map((window) => window.start)).not.toContain("2024-03-15");
  });

  it("caps only the current season when an as-of date is set", () => {
    const plantings: YearPlanting[] = [
      { year: 2025, date: "2025-03-15", source: "entered" },
      { year: 2024, date: "2024-04-10", source: "estimated" },
    ];
    const windows = capCurrentSeason(windowsFromPlantings(plantings, 150, 2025), "2025-06-19");
    expect(windows.find((window) => window.kind === "current")?.end).toBe("2025-06-19");
    expect(windows.find((window) => window.year === 2024)?.end).toBe(addDays("2024-04-10", 150));
  });

  it("downloads and models only the listed years, and keeps the previous five when blank", () => {
    expect(parseIncludedYears("")).toBeNull();
    expect(parseIncludedYears("  ")).toBeNull();
    const listed = parseIncludedYears("2020, 2022, 2024, 2025");
    expect(listed).toEqual([2020, 2022, 2024, 2025]);
    const years = seasonYears("2025-06-19", listed);
    expect(years.map((row) => [row.year, row.kind])).toEqual([
      [2025, "current"],
      [2024, "prior"],
      [2022, "prior"],
      [2020, "prior"],
    ]);
    expect(years.map((row) => row.year)).not.toContain(2023);
    expect(years.map((row) => row.year)).not.toContain(2021);
    expect(years.map((row) => row.year)).not.toContain(2019);
    const baseline = parseIncludedYears("2020, 2022, 2024");
    expect(baseline).toEqual([2020, 2022, 2024]);
    const withoutPlantingYear = seasonYears("2025-03-15", baseline);
    expect(withoutPlantingYear.map((row) => [row.year, row.kind])).toEqual([
      [2025, "current"],
      [2024, "prior"],
      [2022, "prior"],
      [2020, "prior"],
    ]);
    expect(pastYieldYears("2024-03-15", "2020,2022,2024,2025")).toEqual([2022, 2020]);
    expect(seasonInputError("2024-03-15", "2020,2025", "150")).toMatch(/planting year/);
    for (const days of ["0", "999", "", "abc"]) expect(seasonInputError("2024-03-15", "", days)).toMatch(/300 days/);
    for (const days of ["30", "300"]) expect(seasonInputError("2024-03-15", "2020,2024", days)).toBe("");
    expect(pastYieldYears("2025-03-15", "")).toEqual([2024, 2023, 2022, 2021, 2020]);
    expect(pastYieldYears("2025-03-15", "2020, 2022, 2024")).toEqual([2024, 2022, 2020]);
    expect(pastYieldYears("2025-03-15", "2020, 2022, 2024, 2025")).toEqual([2024, 2022, 2020]);
    expect(pastYieldYears("2025-03-15", "2020, 20")).toEqual([2020]);
    expect(pastYieldYears("2025-03-15", "20")).toEqual([]);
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
    expect(seasonYears("2025-03-15", [2020, 2022, 2024], today).map((row) => [row.year, row.kind])).toEqual([
      [2025, "current"],
      [2024, "prior"],
      [2022, "prior"],
      [2020, "prior"],
    ]);
  });

  it("keeps the last complete planting date while the field is empty or partial", () => {
    for (const partial of ["", "2025", "2025-03"]) {
      expect(effectivePlantingDate(partial, "2025-03-15")).toBe("2025-03-15");
      expect(() => seasonYears(partial, null, "2026-12-17")).not.toThrow();
      expect(() => sameMonthDay(partial, 2025)).not.toThrow();
      expect(() => addDays(partial, 150)).not.toThrow();
    }
    expect(seasonYears("2025", null, "2026-12-17")).toEqual([]);
    expect(seasonYears("2025-03", null, "2026-12-17")).toEqual([]);
    expect(effectivePlantingDate("2025-03-15", "2025-06-19")).toBe("2025-03-15");
    expect(seasonYears("2025-03-15", [2025, 2024, 2022, 2020]).map((row) => row.year)).toEqual([2025, 2024, 2022, 2020]);
  });
});
