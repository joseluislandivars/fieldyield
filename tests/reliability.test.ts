import { expect, it } from "vitest";
import { predictionReliability } from "@/lib/reliability";
import { estimateFromObservations } from "@/lib/yield";
import { sampleSeasons } from "@/lib/sample";

function fixture(count = 5) {
  const years = Array.from({ length: count }, (_, i) => 2025 - i);
  const estimate = estimateFromObservations({
    seasonDays: 150, todayDaysAfterPlanting: 150,
    seasons: sampleSeasons([2026, ...years].map(year => ({ year, kind: year === 2026 ? "current" : "prior" }))),
    harvestedYieldsLbsPerAcre: years.map((year, i) => ({ year, lbsPerAcre: 500 + 100 * i })),
  });
  estimate.curves.slice(1).forEach((curve, i) => { curve.rAvg = 0.5 + i / 10; });
  estimate.currentRAvg = 0.55;
  Object.assign(estimate.curves[0], { rAvg: 0.55, r2: 0.95, clearDates: 12 });
  estimate.equation = { a: 0, b: 1000, c: 0, kind: "linear" };
  return estimate;
}

it("requires sufficient historical seasons, field yields and coverage for a strong rating", () => {
  const estimate = fixture();
  expect(predictionReliability(estimate)).toMatchObject({ level: "strong", r2: 1, seasons: 5 });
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
  estimate.harvestedYields.forEach(y => { y.lbsPerAcre = 700; });
  expect(predictionReliability(estimate)?.r2).toBeNull();
});

it("projects a 150-day 2026 season from six usable dates through day 75", () => {
  const seasons = sampleSeasons([2026, 2024, 2022, 2020].map(year =>
    ({ year, kind: year === 2026 ? "current" : "prior" })));
  seasons[0].observations = seasons[0].observations.filter(o => o.day <= 75);
  expect(seasons[0].observations).toHaveLength(6);
  const estimate = estimateFromObservations({
    seasonDays: 150, todayDaysAfterPlanting: 75, seasons,
    harvestedYieldsLbsPerAcre: [
      { year: 2024, lbsPerAcre: 950 }, { year: 2022, lbsPerAcre: 1000 }, { year: 2020, lbsPerAcre: 1050 },
    ],
  });
  expect(estimate.predictedLbsPerAcre).toBeGreaterThan(0);
  expect(estimate.extrapolated).toBe(true);
  expect(estimate.percentThroughDay).toBe(75);
  expect(estimate.curves[0].grid.at(-1)?.day).toBe(150);
  expect(predictionReliability(estimate)).toMatchObject({ level: "limited", lastDay: 75, dates: 6 });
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
