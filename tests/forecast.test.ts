import { expect, it } from "vitest";
import { sampleSeasons } from "@/lib/sample";
import { estimateFromObservations, forecastEstimates, type EstimateInput } from "@/lib/yield";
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
  const { estimate, experimental } = forecastEstimates(input);
  expect(estimate.model).toBe("3P");
  expect(experimental?.model).toBe("4P");
  expect(estimate.currentRAvg).toBeCloseTo(0.3879605713272039, 8);
  expect(experimental?.currentRAvg).toBeCloseTo(0.44802765239666853, 8);
  expect(estimate.curves[0]).toMatchObject({ clearDates: 8, postPeakDates: 1, peakDay: 105.367431640625 });
  expect(experimental?.curves[0]).toMatchObject({ clearDates: 8, postPeakDates: 2, peakDay: 99.625244140625 });
  expect(predictionReliability(estimate)?.insufficientPostPeak).toBe(true);
  expect(predictionReliability(experimental!)?.insufficientPostPeak).toBe(false);
  expect(experimental?.harvestedYields).toEqual(estimate.harvestedYields);
  expect(experimental?.curves[1].rAvg).not.toEqual(estimate.curves[1].rAvg);
  expect(experimental?.equation).not.toEqual(estimate.equation);
  input.seasons[0].observations.splice(8);
  expect(forecastEstimates(input)).toEqual({ estimate, experimental });
});

it("keeps the original 3P result at season end even with a gap before harvest", () => {
  const input = { ...trial(), todayDaysAfterPlanting: 150 };
  const { estimate, experimental } = forecastEstimates(input);
  expect(experimental).toBeNull();
  expect(estimate).toEqual(estimateFromObservations(input));
  expect(estimate.currentRAvg).toBeCloseTo(0.2823258584143498, 8);
  expect(estimate.lastObservationDay).toBe(142);
});

it("limits the split-width comparison to in-season cotton canopy with a usable fit", () => {
  for (const changes of [{ crop: "corn" }, { vegetationIndex: "ndvi" as const }, { todayDaysAfterPlanting: 72 }]) {
    expect(forecastEstimates({ ...trial(), ...changes }).experimental).toBeNull();
  }
});

it("counts distinct dates instead of multiple images on the same day", () => {
  const input = trial();
  input.todayDaysAfterPlanting = 150;
  input.seasons[0].observations.push(input.seasons[0].observations[10]);
  const { estimate } = forecastEstimates(input);
  expect(estimate.curves[0].postPeakDates).toBe(5);
});
