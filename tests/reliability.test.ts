import { expect, it } from "vitest";
import { predictionReliability } from "@/lib/reliability";
import { estimateFromObservations } from "@/lib/yield";
import { countySeasons, countyYields } from "./calhoun";

function fixture(count = 5) {
  const years = Array.from({ length: count }, (_, i) => 2024 - i);
  const estimate = estimateFromObservations({
    seasonDays: 150, todayDaysAfterPlanting: 150,
    seasons: countySeasons([2025, ...years]),
    harvestedYieldsLbsPerAcre: countyYields(years),
  });
  // Exercise the exact-fit branch algebraically using the published yields.
  estimate.curves.slice(1).forEach(curve => {
    curve.rAvg = countyYields([curve.year])[0].lbsPerAcre / 2000;
  });
  estimate.currentRAvg = 0.5;
  Object.assign(estimate.curves[0], { rAvg: 0.5, r2: 0.95, clearDates: 12, postPeakDates: 3 });
  estimate.equation = { a: 0, b: 2000, c: 0, kind: "linear" };
  return estimate;
}

it("requires sufficient historical seasons, field yields and coverage for a strong rating", () => {
  const estimate = fixture();
  expect(predictionReliability(estimate)).toMatchObject({ level: "strong", seasons: 5 });
  expect(predictionReliability(estimate)?.r2).toBeCloseTo(1);
  expect(predictionReliability(fixture(4))?.level).toBe("moderate");
  estimate.yieldComparison!.defaultCount = 1;
  expect(predictionReliability(estimate)?.level).toBe("moderate");
  estimate.curves[0].lastObservationDay = 65;
  expect(predictionReliability(estimate)).toMatchObject({ level: "limited", sparse: true });
});

it("limits two-point fits, unreliable histories, extrapolation and sparse or poorly fitted imagery", () => {
  expect(predictionReliability(fixture(2))).toMatchObject({ level: "limited", r2: null });
  const estimate = fixture();
  expect(predictionReliability({ ...estimate, currentRAvg: 1 })?.level).toBe("limited");
  expect(predictionReliability({ ...estimate, predictedLbsPerAcre: null })).toBeNull();
  estimate.curves[0].clearDates = 6;
  expect(predictionReliability(estimate)?.level).toBe("limited");
  Object.assign(estimate.curves[0], { clearDates: 15, r2: 0.2 });
  expect(predictionReliability(estimate)?.level).toBe("limited");
  estimate.curves[0].r2 = 0.9;
  estimate.equation!.b = -200;
  expect(predictionReliability(estimate)).toMatchObject({ level: "limited", weakHistory: true });
  estimate.harvestedYields.forEach(y => { y.lbsPerAcre = estimate.harvestedYields[0].lbsPerAcre; });
  estimate.yieldComparison!.averageLbsPerAcre = estimate.harvestedYields[0].lbsPerAcre;
  expect(predictionReliability(estimate)?.r2).toBeNull();
});

it("projects a 150-day 2025 season with partial observations", () => {
  const seasons = countySeasons([2025, 2024, 2022, 2020]);
  seasons[0].observations = seasons[0].observations.filter(o => o.day <= 75);
  const early = seasons[0].observations;
  expect(early.length).toBeGreaterThanOrEqual(6);
  const estimate = estimateFromObservations({
    seasonDays: 150, todayDaysAfterPlanting: 75, seasons,
    harvestedYieldsLbsPerAcre: countyYields([2024, 2022, 2020]),
  });
  expect(estimate.predictedLbsPerAcre).toBeGreaterThan(0);
  expect(estimate.extrapolated).toBe(true);
  expect(estimate.percentThroughDay).toBe(5 * Math.floor(early.at(-1)!.day / 5));
  expect(estimate.curves[0].grid.at(-1)?.day).toBe(150);
  expect(predictionReliability(estimate)).toMatchObject({ level: "limited", lastDay: early.at(-1)!.day, dates: early.length });
});

it("limits even a strong estimate until two clear dates follow peak canopy", () => {
  const estimate = fixture();
  for (const postPeakDates of [0, 1, 2]) {
    estimate.curves[0].postPeakDates = postPeakDates;
    expect(predictionReliability(estimate)).toMatchObject({
      level: postPeakDates < 2 ? "limited" : "strong", insufficientPostPeak: postPeakDates < 2, postPeakDates,
    });
  }
});
