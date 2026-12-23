import { expect, it } from "vitest";
import { fitSplitCanopy } from "@/lib/split-log-normal";
import { sampleSeasons } from "@/lib/sample";
import { estimateFromObservations, forecastEstimate, type EstimateInput } from "@/lib/yield";
import { predictionReliability } from "@/lib/reliability";

// Calhoun County 2022, 15 March anchor. Retain the July and August observations
// here to verify that the June 30 replay only fits the first eight readings.
function trial(): EstimateInput {
  const seasons = sampleSeasons([2022, 2021, 2020, 2019].map(year =>
    ({ year, kind: year === 2022 ? "current" : "prior" })));
  seasons[0].observations = [
    [7, 0.009979925437338687], [12, 0.008031088082901554], [22, 0.010725552050473186],
    [62, 0.14051538514968395], [72, 0.39202753082879266], [92, 0.8424335137679454],
    [102, 0.7994721441276034], [107, 0.9615740411300078], [112, 0.7363749102538999],
    [117, 0.36730714080871807], [142, 0.008205796157603387],
  ].map(([day, ndvi]) => ({ day, ndvi }));
  return {
    seasonDays: 150, todayDaysAfterPlanting: 107, seasons, crop: "cotton", vegetationIndex: "canopeo",
    harvestedYieldsLbsPerAcre: [2021, 2020, 2019].map((year, i) => ({ year, lbsPerAcre: 750 + i * 20 })),
  };
}

it("reproduces the two June fits, post-peak counts and separate calibrations", () => {
  const input = trial();
  const experimental = forecastEstimate(input);
  const estimate = estimateFromObservations({ ...input, seasons: input.seasons.map(season =>
    season.kind === "prior" ? season : { ...season, observations: season.observations.slice(0, 8) }) });
  expect(estimate.model).toBe("3P");
  expect(experimental.model).toBe("4P");
  expect(estimate.currentRAvg).toBeCloseTo(0.3879605713272039, 8);
  expect(experimental.currentRAvg).toBeCloseTo(0.44802765239666853, 8);
  expect(estimate.curves[0]).toMatchObject({ clearDates: 8, postPeakDates: 1, peakDay: 105.367431640625 });
  expect(experimental.curves[0]).toMatchObject({ clearDates: 8, postPeakDates: 2, peakDay: 99.625244140625 });
  expect(predictionReliability(estimate)?.insufficientPostPeak).toBe(true);
  expect(predictionReliability(experimental)?.insufficientPostPeak).toBe(false);
  expect(experimental.harvestedYields).toEqual(estimate.harvestedYields);
  expect(experimental.curves[1].rAvg).not.toEqual(estimate.curves[1].rAvg);
  expect(experimental.equation).not.toEqual(estimate.equation);
  input.seasons[0].observations.splice(8);
  expect(forecastEstimate(input)).toEqual(experimental);
});

it("keeps the original 3P result at season end even with a gap before harvest", () => {
  const input = { ...trial(), todayDaysAfterPlanting: 150 };
  const estimate = forecastEstimate(input);
  expect(estimate).toEqual(estimateFromObservations(input));
  expect(estimate.currentRAvg).toBeCloseTo(0.2823258584143498, 8);
  expect(estimate.lastObservationDay).toBe(142);
});

it("limits the split-width comparison to in-season cotton canopy with a usable fit", () => {
  for (const changes of [{ crop: "corn" }, { vegetationIndex: "ndvi" as const }, { todayDaysAfterPlanting: 72 }]) {
    expect(forecastEstimate({ ...trial(), ...changes }).model).toBe("3P");
  }
});

it("counts distinct dates instead of multiple images on the same day", () => {
  const input = trial();
  input.todayDaysAfterPlanting = 150;
  input.seasons[0].observations.push(input.seasons[0].observations[10]);
  const estimate = forecastEstimate(input);
  expect(estimate.curves[0].postPeakDates).toBe(5);
});

it("falls back to a shared width when growth is still rising at the forecast date", () => {
  const input = trial();
  input.seasons[0].observations = [20, 35, 50, 65, 80, 95, 105].map(day =>
    ({ day, ndvi: 0.9 * Math.exp(-0.5 * (Math.log(day / 130) / 0.4) ** 2) }));
  const result = forecastEstimate(input);
  expect(result.model).toBe("3P");
  expect(result.curves[0].postPeakDates).toBe(0);
  expect(predictionReliability(result)?.insufficientPostPeak).toBe(true);
});

it("allows a gradual expansion and a much faster loss of green cover on the day scale", () => {
  const fit = fitSplitCanopy(trial().seasons[0].observations.map(o => ({ x: o.day, y: o.ndvi })),
    { a: 0.94, x0: 94.5, b: 0.196 });
  const rate = (day: number) => (fit.predict(day + 0.01) - fit.predict(day - 0.01)) / 0.02;
  expect(fit.x0).toBeCloseTo(107.46, 2);
  expect(rate(fit.x0 - 5)).toBeGreaterThan(0);
  expect(rate(fit.x0 + 5)).toBeLessThan(-2 * rate(fit.x0 - 5));
  expect(fit.predict(fit.x0 + 15)).toBeLessThan(fit.predict(fit.x0 - 15));
});
