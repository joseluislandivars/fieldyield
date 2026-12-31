import { describe, expect, it } from "vitest";
import { plantingForYear, plantingsFromDetections, withEnteredTargetDate } from "@/lib/planting";
import {
  CROP_LAGS,
  FIELD_BUFFER_METERS,
  GREENUP_DELTA,
  PLANTING_CLOUD_CAP,
  PLANTING_LAG_DAYS,
  dateFromDayOfYear,
  dateInPlantingCycle,
  dateInPlantingWindow,
  detectPlantingDate,
  blendPlantingDate,
  detectPlanting,
  plantingConfidenceWeight,
  insetPolygon,
  keepNewestBaseline,
  medianMsavi,
  msavi2,
  plantingLagForCrop,
  plantingSearchWindow,
  readPlantingLag,
  searchDaysAfter,
  surfaceReflectance,
} from "@/lib/planting";
import { addDays } from "@/lib/dates";
import { countyRing, insetCountyRing, sentinelCounty } from "./real-data";

const ENTERED = "2025-03-15";

describe("planting date detection", () => {
  it("anchors every cycle to 30 days before and 85 days after the entered month and day", () => {
    expect(plantingSearchWindow(2025, ENTERED)).toEqual({ start: "2025-02-13", end: "2025-06-08" });
    expect(plantingSearchWindow(2024, ENTERED)).toEqual({ start: "2024-02-14", end: "2024-06-08" });
    expect(dateInPlantingWindow(2025, ENTERED, "2025-03-11")).toBe(true);
    expect(dateInPlantingWindow(2025, ENTERED, "2025-06-08")).toBe(true);
    expect(dateInPlantingWindow(2025, ENTERED, "2025-06-09")).toBe(false);
    expect(searchDaysAfter(40)).toBe(85);
    expect(searchDaysAfter(60)).toBe(85);
    expect(searchDaysAfter(61)).toBe(86);
    expect(plantingSearchWindow(2025, ENTERED, 60)).toEqual({ start: "2025-02-13", end: "2025-06-08" });
    expect(plantingSearchWindow(2025, ENTERED, 90)).toEqual({ start: "2025-02-13", end: "2025-07-08" });
  });

  it("keeps a real detection and falls back to the entered month and day", () => {
    expect(plantingForYear(2025, ENTERED, "2025-02-25")).toEqual({ year: 2025, date: "2025-02-25", source: "estimated" });
    expect(plantingForYear(2025, ENTERED, null)).toEqual({ year: 2025, date: ENTERED, source: "entered" });
    expect(plantingForYear(2024, ENTERED, "2024-04-10")).toEqual({ year: 2024, date: "2024-04-10", source: "estimated" });
    expect(plantingForYear(2023, ENTERED, null)).toEqual({ year: 2023, date: "2023-03-15", source: "fallback" });
    expect(plantingForYear(2025, "2024-02-29", null).date).toBe("2025-02-28");
    expect(plantingForYear(2024, ENTERED, "2025-04-10").source).toBe("fallback");
  });

  it("requires an entered date and never falls back to April 1", () => {
    const detected = new Map<number, string | null>([
      [2025, null],
      [2024, "2024-04-10"],
    ]);
    expect(plantingsFromDetections([2025, 2024], "", detected)).toEqual([]);
    expect(plantingsFromDetections([2025, 2024, 2023], ENTERED, new Map([
      [2025, "2025-02-25"],
      [2024, "2024-04-10"],
      [2023, null],
    ]))).toEqual([
      { year: 2025, date: "2025-02-25", source: "estimated" },
      { year: 2024, date: "2024-04-10", source: "estimated" },
      { year: 2023, date: "2023-03-15", source: "fallback" },
    ]);
  });

  it("reads planting from the real Sentinel series over the published county outline", () => {
    expect(PLANTING_LAG_DAYS).toBe(40);
    expect(GREENUP_DELTA).toBeCloseTo(0.05, 6);
    expect(PLANTING_CLOUD_CAP).toBe(90);
    const samples = sentinelCounty.plantingSeries
      .filter((row) => row.medianMsavi != null)
      .map((row) => ({ date: row.date, msavi2: row.medianMsavi! }));
    expect(samples.length).toBeGreaterThanOrEqual(4);
    const detected = detectPlanting(2025, samples, "2025-03-15");
    expect(detected).toEqual({ date: "2025-02-15", gapDays: 20 });
    expect(detectPlantingDate(2025, samples, "2025-03-15")).toBe("2025-02-25");
    expect(dateFromDayOfYear(2025, 60)).toBe("2025-03-01");
  });

  it("uses the selected crop lag", () => {
    expect(CROP_LAGS).toEqual({ cotton: 40, corn: 27, soybean: 30, winter_wheat: 22, sorghum: 25 });
    expect(plantingLagForCrop("cotton")).toBe(40);
    expect(plantingLagForCrop("corn")).toBe(27);
    expect(plantingLagForCrop("soybean")).toBe(30);
    expect(plantingLagForCrop("winter_wheat")).toBe(22);
    expect(plantingLagForCrop("sorghum")).toBe(25);
    expect(plantingLagForCrop("rice")).toBeNull();
    expect(readPlantingLag("custom", 60)).toBe(60);
    expect(readPlantingLag("custom", 0)).toBeNull();
    expect(readPlantingLag("custom", 121)).toBeNull();
    expect(readPlantingLag("custom", 40.5)).toBeNull();
    const samples = sentinelCounty.plantingSeries
      .filter((row) => row.medianMsavi != null)
      .map((row) => ({ date: row.date, msavi2: row.medianMsavi! }));
    expect(detectPlanting(2025, samples, "2025-03-15", CROP_LAGS.cotton)!.date)
      .toBe(addDays(detectPlanting(2025, samples, "2025-03-15", CROP_LAGS.corn)!.date, -(40 - 27)));
  });

  it("passes the crop lag into the planting-cycle check", () => {
    expect(dateInPlantingCycle(2024, ENTERED, "2023-12-27", 40)).toBe(false);
    expect(dateInPlantingCycle(2024, ENTERED, "2023-12-27", 50)).toBe(true);
    expect(plantingForYear(2024, ENTERED, "2023-12-27", 40).source).toBe("fallback");
    expect(plantingForYear(2024, ENTERED, "2023-12-27", 50)).toEqual({ year: 2024, date: "2023-12-27", source: "estimated" });
    expect(plantingsFromDetections([2024], ENTERED, new Map([[2024, "2023-12-27"]]), 50)).toEqual([
      { year: 2024, date: "2023-12-27", source: "estimated" },
    ]);
  });

  it("falls back when the real series is cut to one clear date", () => {
    const sample = sentinelCounty.plantingSeries.find((row) => row.medianMsavi != null)!;
    expect(detectPlantingDate(2025, [{ date: sample.date, msavi2: sample.medianMsavi! }], "2025-03-15")).toBeNull();
  });
});

describe("MSAVI2 pixels", () => {
  it("clamps baseline reflectance and keeps only vegetation and bare soil", () => {
    const pixel = sentinelCounty.spring.pixels.find((row) => row.scl === 4 && row.red > 0 && row.nir > 0)!;
    expect(surfaceReflectance(0, sentinelCounty.spring.offset)).toBeNull();
    const red = surfaceReflectance(pixel.red, sentinelCounty.spring.offset)!;
    const nir = surfaceReflectance(pixel.nir, sentinelCounty.spring.offset)!;
    const slope = 2 * nir + 1;
    expect(msavi2(nir, red)).toBeCloseTo((slope - Math.sqrt(Math.max(0, slope * slope - 8 * (nir - red)))) / 2, 8);
    const kept = medianMsavi(
      sentinelCounty.spring.pixels.map((row) => row.red),
      sentinelCounty.spring.pixels.map((row) => row.nir),
      sentinelCounty.spring.pixels.map((row) => row.scl),
      sentinelCounty.spring.offset,
    );
    expect(kept?.validFraction).toBeGreaterThanOrEqual(0.7);
    expect(kept?.median).toBeCloseTo(sentinelCounty.plantingSeries.find((row) => row.date === sentinelCounty.spring.date)!.medianMsavi!, 3);
    expect(medianMsavi(
      sentinelCounty.cloudy.pixels.map((row) => row.red),
      sentinelCounty.cloudy.pixels.map((row) => row.nir),
      sentinelCounty.cloudy.pixels.map((row) => row.scl),
      sentinelCounty.offset,
    )).toBeNull();
  });

  it("keeps the newest processing baseline for a repeated date", () => {
    const kept = keepNewestBaseline([
      { date: "2024-12-16", baseline: 5.11, processed: "2024-12-17T00:46:05.382Z", cloud: 23.494, id: "S2A_14RQS_20241216_0_L2A" },
      { date: "2024-12-16", baseline: 5.11, processed: "2026-08-17T05:38:25.517Z", cloud: 23.685, id: "S2C_14RQS_20241216_1_L2A" },
      { date: "2024-12-21", baseline: 5.11, processed: "2024-12-22T00:05:05.086Z", cloud: 0.204, id: "S2B_14RQS_20241221_0_L2A" },
    ]);
    expect(kept.map((scene) => scene.id)).toEqual(["S2C_14RQS_20241216_1_L2A", "S2B_14RQS_20241221_0_L2A"]);
  });
});

describe("field buffer", () => {
  it("pulls a field inward and gives up on a strip thinner than the buffer", () => {
    const inset = insetPolygon(insetCountyRing, FIELD_BUFFER_METERS);
    expect(inset).not.toBeNull();
    expect(inset?.[0]).toEqual(inset?.[inset.length - 1]);
    const width = Math.max(...(inset ?? []).map((point) => point[0])) - Math.min(...(inset ?? []).map((point) => point[0]));
    const original = Math.max(...insetCountyRing.map((point) => point[0])) - Math.min(...insetCountyRing.map((point) => point[0]));
    expect(width).toBeLessThan(original);
    expect(width).toBeGreaterThan(0);
    expect(insetPolygon(countyRing, FIELD_BUFFER_METERS)).toBeNull();
  });
});

describe("entered planting dates", () => {
  it("replaces only the target year and leaves earlier satellite dates unchanged", () => {
    expect(withEnteredTargetDate([
      { year: 2025, date: "2025-02-25", source: "estimated" },
      { year: 2024, date: "2024-04-10", source: "estimated" },
      { year: 2023, date: "2023-03-15", source: "fallback" },
    ], "2025-03-15")).toEqual([
      { year: 2025, date: "2025-03-15", source: "entered" },
      { year: 2024, date: "2024-04-10", source: "estimated" },
      { year: 2023, date: "2023-03-15", source: "fallback" },
    ]);
  });
});

function close(ring: [number, number][]): [number, number][] {
  const first = ring[0];
  if (!first) return ring;
  return [...ring, first];
}

describe("confidence-weighted planting-date blending", () => {
  it("keeps the satellite date when the gap around green-up is 7 days or less", () => {
    for (const gap of [1, 5, 7]) {
      expect(plantingConfidenceWeight(gap)).toBe(1);
      expect(blendPlantingDate("2025-02-15", gap, "2025-03-15")).toBe("2025-02-15");
    }
  });

  it("shrinks toward the entered date as the gap widens", () => {
    expect(plantingConfidenceWeight(15)).toBeCloseTo(0.835, 3);
    expect(plantingConfidenceWeight(25)).toBeCloseTo(0.5, 6);
    expect(plantingConfidenceWeight(35)).toBeCloseTo(0.292, 3);
    expect(plantingConfidenceWeight(90)).toBe(0.2);
    // Real county detection: satellite 2025-02-15, entered 2025-03-15, gap 20 days.
    expect(plantingConfidenceWeight(20)).toBeCloseTo(0.657, 3);
    expect(blendPlantingDate("2025-02-15", 20, "2025-03-15")).toBe("2025-02-25");
  });

  it("falls back to the entered date when no crossing is found, and keeps Use entered date on the target year only", () => {
    const only = sentinelCounty.plantingSeries.find((row) => row.medianMsavi != null)!;
    expect(detectPlantingDate(2025, [{ date: only.date, msavi2: only.medianMsavi! }], "2025-03-15")).toBeNull();
    const rows = plantingsFromDetections([2025, 2024], ENTERED, new Map([[2025, null], [2024, null]]));
    expect(rows.find((row) => row.year === 2025)).toEqual({ year: 2025, date: ENTERED, source: "entered" });
    const forced = withEnteredTargetDate([
      { year: 2025, date: "2025-02-25", source: "estimated" },
      { year: 2024, date: "2024-04-10", source: "estimated" },
    ], "2025-03-15");
    expect(forced[0]).toEqual({ year: 2025, date: "2025-03-15", source: "entered" });
    expect(forced[1]).toEqual({ year: 2024, date: "2024-04-10", source: "estimated" });
  });
});

it("limits the planting search to imagery available as of the forecast", () => {
  expect(plantingSearchWindow(2025, "2025-03-15", 40, "2025-04-20"))
    .toEqual({ start: "2025-02-13", end: "2025-04-20" });
  expect(plantingSearchWindow(2025, "2025-03-15", 40, "2025-01-20")).toBeNull();
});
