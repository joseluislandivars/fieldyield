import { expect, it } from "vitest";
import { fitSplitCanopy } from "@/lib/split-log-normal";
import { countySeasons, countyYields } from "./calhoun";
import { estimateFromObservations, forecastEstimate, type EstimateInput } from "@/lib/yield";
import { predictionReliability } from "@/lib/reliability";

function trial(): EstimateInput {
  return {
    seasonDays: 150, todayDaysAfterPlanting: 107,
    seasons: countySeasons([2022, 2021, 2020, 2019]),
    crop: "cotton", vegetationIndex: "canopeo",
    harvestedYieldsLbsPerAcre: countyYields([2021, 2020, 2019]),
  };
}

it("replays the published county season through the forecast date", () => {
  const input = trial();
  const experimental = forecastEstimate(input);
  const observed = input.seasons[0].observations.filter((row) => row.day <= input.todayDaysAfterPlanting);
  const estimate = estimateFromObservations({
    ...input,
    seasons: input.seasons.map((season) => season.kind === "prior" ? season : { ...season, observations: observed }),
  });
  expect(experimental.model).toBe("4P");
  expect(estimate.model).toBe("3P");
  expect(experimental.currentRAvg).not.toBeNull();
  expect(estimate.currentRAvg).not.toBeNull();
  expect(experimental.harvestedYields).toEqual(estimate.harvestedYields);
  expect(experimental.curves[0].clearDates).toBe(observed.length);
  expect(predictionReliability(estimate)?.postPeakDates).toBe(estimate.curves[0].postPeakDates);
});

it("keeps the original 3P result at season end", () => {
  const input = { ...trial(), todayDaysAfterPlanting: 150 };
  const estimate = forecastEstimate(input);
  expect(estimate).toEqual(estimateFromObservations(input));
  expect(estimate.lastObservationDay).toBe(117);
});

it("limits the split-width comparison to in-season cotton canopy with a usable fit", () => {
  for (const changes of [{ crop: "corn" }, { vegetationIndex: "ndvi" as const }, { todayDaysAfterPlanting: 72 }]) {
    expect(forecastEstimate({ ...trial(), ...changes }).model).toBe("3P");
  }
});

it("counts distinct dates instead of multiple images on the same day", () => {
  const input = trial();
  input.todayDaysAfterPlanting = 150;
  const last = input.seasons[0].observations.at(-1)!;
  const before = forecastEstimate(input).curves[0].postPeakDates;
  input.seasons[0].observations.push({ ...last });
  expect(forecastEstimate(input).curves[0].postPeakDates).toBe(before);
});

it("falls back to a shared width when the forecast date is still early", () => {
  const input = trial();
  input.todayDaysAfterPlanting = 72;
  input.seasons[0].observations = input.seasons[0].observations.filter((row) => row.day <= 72);
  const result = forecastEstimate(input);
  expect(result.model).toBe("3P");
});

it("fits the split canopy to the published county observations", () => {
  const observations = trial().seasons[0].observations;
  const fit = fitSplitCanopy(observations.map((row) => ({ x: row.day, y: row.ndvi })), { a: 0.94, x0: 94.5, b: 0.196 });
  expect(fit.x0).toBeGreaterThan(0);
  expect(fit.predict(fit.x0)).toBeGreaterThan(fit.predict(0));
});
