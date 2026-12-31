import { expect, it } from "vitest";
import { predictionReliability } from "@/lib/reliability";
import { estimateFromObservations } from "@/lib/yield";
import { countySeasons, countyYields } from "./calhoun";

function countyEstimate(priorYears: number[]) {
  return estimateFromObservations({
    seasonDays: 150, todayDaysAfterPlanting: 150,
    seasons: countySeasons([2025, ...priorYears]),
    harvestedYieldsLbsPerAcre: countyYields(priorYears),
  });
}

it("rates the published county seasons from the real fit", () => {
  const estimate = countyEstimate([2024, 2023, 2022, 2021]);
  const reliability = predictionReliability(estimate);
  expect(estimate.predictedLbsPerAcre).not.toBeNull();
  expect(reliability).toMatchObject({
    seasons: 4,
    dates: estimate.curves[0].clearDates,
    lastDay: estimate.curves[0].lastObservationDay,
    postPeakDates: estimate.curves[0].postPeakDates,
  });
  expect(reliability?.level).toBe("moderate");
  expect(predictionReliability(countyEstimate([2024, 2023]))?.seasons).toBe(2);
});

it("returns no rating when the county estimate has no prediction", () => {
  const estimate = countyEstimate([2024, 2023, 2022, 2021]);
  expect(predictionReliability({ ...estimate, predictedLbsPerAcre: null })).toBeNull();
});

it("projects a 150-day 2025 season with the published partial observations", () => {
  const seasons = countySeasons([2025, 2024, 2022, 2020]);
  seasons[0].observations = seasons[0].observations.filter((row) => row.day <= 75);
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

it("limits the county estimate when the published season is cut before two post-peak dates", () => {
  const seasons = countySeasons([2025, 2024, 2023, 2022, 2021]);
  const peakDay = estimateFromObservations({
    seasonDays: 150, todayDaysAfterPlanting: 150, seasons,
    harvestedYieldsLbsPerAcre: countyYields([2024, 2023, 2022, 2021]),
  }).curves[0].peakDay;
  expect(peakDay).not.toBeNull();
  seasons[0].observations = seasons[0].observations.filter((row) => row.day <= peakDay!);
  const estimate = estimateFromObservations({
    seasonDays: 150, todayDaysAfterPlanting: Math.round(peakDay!), seasons,
    harvestedYieldsLbsPerAcre: countyYields([2024, 2023, 2022, 2021]),
  });
  expect(estimate.curves[0].postPeakDates).toBeLessThan(2);
  expect(predictionReliability(estimate)).toMatchObject({ level: "limited", insufficientPostPeak: true });
});
