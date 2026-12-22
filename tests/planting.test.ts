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

const ENTERED = "2021-03-19";

describe("planting date detection", () => {
  it("anchors every cycle to 30 days before and 85 days after the entered month and day", () => {
    expect(plantingSearchWindow(2026, "2026-03-19")).toEqual({ start: "2026-02-17", end: "2026-06-12" });
    expect(plantingSearchWindow(2024, "2026-03-19")).toEqual({ start: "2024-02-18", end: "2024-06-12" });
    expect(plantingSearchWindow(2026, "2026-12-31")).toEqual({ start: "2026-12-01", end: "2027-03-26" });
    expect(dateInPlantingWindow(2026, "2026-12-31", "2027-01-08")).toBe(true);
    expect(dateInPlantingWindow(2026, "2026-12-31", "2027-03-26")).toBe(true);
    expect(dateInPlantingWindow(2026, "2026-12-31", "2026-11-20")).toBe(false);
    expect(searchDaysAfter(40)).toBe(85);
    expect(searchDaysAfter(60)).toBe(85);
    expect(searchDaysAfter(61)).toBe(86);
    expect(plantingSearchWindow(2026, "2026-03-19", 60)).toEqual({ start: "2026-02-17", end: "2026-06-12" });
    expect(plantingSearchWindow(2026, "2026-03-19", 90)).toEqual({ start: "2026-02-17", end: "2026-07-12" });
    expect(plantingSearchWindow(2026, "2026-12-31", 90)).toEqual({ start: "2026-12-01", end: "2027-04-25" });
  });

  it("keeps a detection that crosses January 1 and falls back to the entered month and day", () => {
    expect(plantingForYear(2026, "2026-12-31", "2027-01-08")).toEqual({ year: 2026, date: "2027-01-08", source: "estimated" });
    expect(plantingForYear(2026, "2026-03-19", null)).toEqual({ year: 2026, date: "2026-03-19", source: "entered" });
    expect(plantingForYear(2024, "2026-03-19", "2024-04-02")).toEqual({ year: 2024, date: "2024-04-02", source: "estimated" });
    expect(plantingForYear(2022, "2026-03-19", null)).toEqual({ year: 2022, date: "2022-03-19", source: "fallback" });
    expect(plantingForYear(2025, "2024-02-29", null).date).toBe("2025-02-28");
    expect(plantingForYear(2024, "2026-03-19", "2025-04-02").source).toBe("fallback");
  });

  it("requires an entered date and never falls back to April 1", () => {
    const detected = new Map<number, string | null>([
      [2025, null],
      [2023, "2023-03-20"],
    ]);
    expect(plantingsFromDetections([2025, 2023], "", detected)).toEqual([]);
    expect(plantingsFromDetections([2026, 2024, 2022], "2026-03-19", new Map([
      [2026, "2026-04-01"],
      [2024, "2024-04-02"],
      [2022, null],
    ]))).toEqual([
      { year: 2026, date: "2026-04-01", source: "estimated" },
      { year: 2024, date: "2024-04-02", source: "estimated" },
      { year: 2022, date: "2022-03-19", source: "fallback" },
    ]);
  });

  it("keeps the entered current-year date when green-up has not crossed yet", () => {
    expect(detectPlantingDate(2026, [
      { date: "2026-03-01", msavi2: 0.11 },
      { date: "2026-03-12", msavi2: 0.12 },
      { date: "2026-03-22", msavi2: 0.13 },
    ], "2026-03-19")).toBeNull();
    expect(plantingForYear(2026, "2026-03-19", null)).toEqual({ year: 2026, date: "2026-03-19", source: "entered" });
  });

  it("requires two consecutive observations above the local minimum plus 0.05", () => {
    expect(PLANTING_LAG_DAYS).toBe(40);
    expect(GREENUP_DELTA).toBeCloseTo(0.05, 6);
    expect(PLANTING_CLOUD_CAP).toBe(90);
    const spike = detectPlantingDate(2021, [
      { date: "2021-03-01", msavi2: 0.1 },
      { date: "2021-03-21", msavi2: 0.12 },
      { date: "2021-04-10", msavi2: 0.2 },
      { date: "2021-04-20", msavi2: 0.13 },
    ], ENTERED);
    expect(spike).toBeNull();
    const sustained = detectPlantingDate(2021, [
      { date: "2021-03-01", msavi2: 0.1 },
      { date: "2021-03-21", msavi2: 0.12 },
      { date: "2021-04-10", msavi2: 0.2 },
      { date: "2021-04-20", msavi2: 0.24 },
    ], ENTERED);
    expect(dateFromDayOfYear(2021, 60)).toBe("2021-03-01");
    // The 20-day gap around green-up blends the satellite date toward the entered date.
    expect(detectPlanting(2021, [
      { date: "2021-03-01", msavi2: 0.1 },
      { date: "2021-03-21", msavi2: 0.12 },
      { date: "2021-04-10", msavi2: 0.2 },
      { date: "2021-04-20", msavi2: 0.24 },
    ], ENTERED)).toEqual({ date: addDays("2021-03-29", -40), gapDays: 20 });
    expect(sustained).toBe(blendPlantingDate(addDays("2021-03-29", -40), 20, ENTERED));
  });

  it("detects a winter crop whose green-up crosses January 1", () => {
    const date = detectPlantingDate(2026, [
      { date: "2026-12-10", msavi2: 0.18 },
      { date: "2026-12-22", msavi2: 0.12 },
      { date: "2027-01-08", msavi2: 0.2 },
      { date: "2027-01-18", msavi2: 0.26 },
    ], "2026-12-31", CROP_LAGS.winter_wheat);
    expect(date).not.toBeNull();
    expect(date! < "2027-01-08").toBe(true);
    expect(dateInPlantingWindow(2026, "2026-12-31", date!) || date! < "2026-12-01").toBe(true);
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
    const samples = [
      { date: "2021-03-01", msavi2: 0.1 },
      { date: "2021-03-21", msavi2: 0.12 },
      { date: "2021-04-10", msavi2: 0.2 },
      { date: "2021-04-20", msavi2: 0.24 },
    ];
    const cotton = detectPlantingDate(2021, samples, ENTERED, CROP_LAGS.cotton);
    const corn = detectPlantingDate(2021, samples, ENTERED, CROP_LAGS.corn);
    // Compare the satellite dates before blending, since each lag shifts the date relative to the entered date.
    expect(detectPlanting(2021, samples, ENTERED, CROP_LAGS.cotton)!.date).toBe(addDays(detectPlanting(2021, samples, ENTERED, CROP_LAGS.corn)!.date, -(40 - 27)));
    expect(detectPlanting(2021, samples, ENTERED, 60)!.date).toBe(addDays(detectPlanting(2021, samples, ENTERED, CROP_LAGS.cotton)!.date, -20));
    expect(cotton).toBe(blendPlantingDate(detectPlanting(2021, samples, ENTERED, CROP_LAGS.cotton)!.date, 20, ENTERED));
  });

  it("ignores a green cover crop and locks onto emergence after burndown", () => {
    const detected = detectPlantingDate(2021, [
      { date: "2021-02-20", msavi2: 0.22 },
      { date: "2021-03-02", msavi2: 0.34 },
      { date: "2021-03-12", msavi2: 0.4 },
      { date: "2021-03-28", msavi2: 0.1 },
      { date: "2021-04-07", msavi2: 0.12 },
      { date: "2021-04-17", msavi2: 0.2 },
      { date: "2021-04-27", msavi2: 0.28 },
    ], ENTERED);
    expect(detected).toBe("2021-03-02");
    expect(detected! > "2021-02-20").toBe(true);
  });

  it("confirms a green-up on the last clear scene inside the old +75 day edge", () => {
    const detected = detectPlantingDate(2026, [
      { date: "2026-04-01", msavi2: 0.12 },
      { date: "2026-05-20", msavi2: 0.14 },
      { date: "2026-06-02", msavi2: 0.22 },
      { date: "2026-06-10", msavi2: 0.28 },
    ], "2026-03-19");
    expect(detected).not.toBeNull();
  });

  it("passes the crop lag into the planting-cycle check", () => {
    expect(dateInPlantingCycle(2026, "2026-03-19", "2026-01-01", 40)).toBe(false);
    expect(dateInPlantingCycle(2026, "2026-03-19", "2026-01-01", 50)).toBe(true);
    expect(plantingForYear(2024, "2026-03-19", "2024-01-01", 40).source).toBe("fallback");
    expect(plantingForYear(2024, "2026-03-19", "2024-01-01", 50)).toEqual({ year: 2024, date: "2024-01-01", source: "estimated" });
    expect(plantingsFromDetections([2024], "2026-03-19", new Map([[2024, "2024-01-01"]]), 50)).toEqual([
      { year: 2024, date: "2024-01-01", source: "estimated" },
    ]);
  });

  it("falls back when there is no crossing or too few dates", () => {
    expect(detectPlantingDate(2021, [
      { date: "2021-03-01", msavi2: 0.1 },
      { date: "2021-04-01", msavi2: 0.11 },
      { date: "2021-05-01", msavi2: 0.12 },
    ], ENTERED)).toBeNull();
    expect(detectPlantingDate(2021, [{ date: "2021-03-01", msavi2: 0.1 }], ENTERED)).toBeNull();
  });
});

describe("MSAVI2 pixels", () => {
  it("clamps baseline reflectance and keeps only vegetation and bare soil", () => {
    expect(surfaceReflectance(500, -0.1)).toBe(0);
    expect(surfaceReflectance(20_000, -0.1)).toBe(1);
    expect(surfaceReflectance(0, -0.1)).toBeNull();
    const red = 0.1;
    const nir = 0.3;
    const slope = 2 * nir + 1;
    expect(msavi2(nir, red)).toBeCloseTo((slope - Math.sqrt(slope * slope - 8 * (nir - red))) / 2, 8);
    const kept = medianMsavi(
      [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000],
      [3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000],
      [4, 5, 4, 5, 4, 5, 4, 6, 0, 3],
      0,
    );
    expect(kept?.validFraction).toBeCloseTo(0.7, 6);
    expect(kept?.median).toBeCloseTo(msavi2(0.3, 0.1) ?? 0, 6);
    expect(medianMsavi(
      [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000],
      [3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000],
      [4, 5, 4, 5, 4, 5, 6, 6, 0, 3],
      0,
    )).toBeNull();
  });

  it("keeps the newest processing baseline for a repeated date", () => {
    const kept = keepNewestBaseline([
      { date: "2022-03-19", baseline: 4, processed: "20220319T204234", cloud: 5, id: "older" },
      { date: "2022-03-19", baseline: 5.09, processed: "20240526T014726", cloud: 40, id: "newer" },
      { date: "2022-04-01", baseline: 5.09, processed: "20220401T000000", cloud: 10, id: "april" },
    ]);
    expect(kept.map((scene) => scene.id)).toEqual(["newer", "april"]);
  });
});

describe("field buffer", () => {
  it("pulls a field inward and gives up on a strip thinner than the buffer", () => {
    const field = close([
      [-97.7, 27.67],
      [-97.69, 27.67],
      [-97.69, 27.68],
      [-97.7, 27.68],
    ]);
    const inset = insetPolygon(field, FIELD_BUFFER_METERS);
    expect(inset).not.toBeNull();
    expect(inset?.[0]).toEqual(inset?.[inset.length - 1]);
    const width = Math.max(...(inset ?? []).map((point) => point[0])) - Math.min(...(inset ?? []).map((point) => point[0]));
    expect(width).toBeLessThan(0.01);
    expect(width).toBeGreaterThan(0.009);
    const strip = close([
      [-97.7, 27.67],
      [-97.69995, 27.67],
      [-97.69995, 27.671],
      [-97.7, 27.671],
    ]);
    expect(insetPolygon(strip, FIELD_BUFFER_METERS)).toBeNull();
  });
});

describe("entered planting dates", () => {
  it("replaces only the target year and leaves earlier satellite dates unchanged", () => {
    expect(withEnteredTargetDate([
      { year: 2026, date: "2026-03-28", source: "estimated" },
      { year: 2024, date: "2024-04-02", source: "estimated" },
      { year: 2023, date: "2023-03-19", source: "fallback" },
    ], "2026-03-19")).toEqual([
      { year: 2026, date: "2026-03-19", source: "entered" },
      { year: 2024, date: "2024-04-02", source: "estimated" },
      { year: 2023, date: "2023-03-19", source: "fallback" },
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
      expect(blendPlantingDate("2021-02-17", gap, "2021-03-19")).toBe("2021-02-17");
    }
  });

  it("shrinks toward the entered date as the gap widens", () => {
    expect(plantingConfidenceWeight(15)).toBeCloseTo(0.835, 3);
    expect(plantingConfidenceWeight(25)).toBeCloseTo(0.5, 6);
    expect(plantingConfidenceWeight(35)).toBeCloseTo(0.292, 3);
    expect(plantingConfidenceWeight(90)).toBe(0.2);
    // Satellite 2021-02-17, entered 2021-03-19: 30 days apart.
    expect(blendPlantingDate("2021-02-17", 15, "2021-03-19")).toBe(addDays("2021-03-19", -Math.round(0.835051 * 30)));
    expect(blendPlantingDate("2021-02-17", 25, "2021-03-19")).toBe("2021-03-04");
    expect(blendPlantingDate("2021-02-17", 35, "2021-03-19")).toBe(addDays("2021-03-19", -Math.round(plantingConfidenceWeight(35) * 30)));
  });

  it("blends across the December 31 to January 1 boundary", () => {
    // Satellite planting 2027-01-05, entered month and day December 26 of the previous year: 10 days apart.
    expect(blendPlantingDate("2027-01-05", 25, "2026-12-26")).toBe("2026-12-31");
    // Satellite planting 2026-12-28, entered January 4 of the next year.
    expect(blendPlantingDate("2026-12-28", 25, "2027-01-04")).toBe("2026-12-31");
    expect(blendPlantingDate("2027-01-05", 5, "2026-12-26")).toBe("2027-01-05");
  });

  it("falls back to the entered date when no crossing is found, and keeps Use entered date on the target year only", () => {
    expect(detectPlantingDate(2021, [{ date: "2021-03-01", msavi2: 0.1 }], ENTERED)).toBeNull();
    const rows = plantingsFromDetections([2021, 2020], ENTERED, new Map([[2021, null], [2020, null]]));
    expect(rows.find((row) => row.year === 2021)).toEqual({ year: 2021, date: ENTERED, source: "entered" });
    const forced = withEnteredTargetDate([
      { year: 2021, date: "2021-03-01", source: "estimated" },
      { year: 2020, date: "2020-03-05", source: "estimated" },
    ], ENTERED);
    expect(forced[0]).toEqual({ year: 2021, date: ENTERED, source: "entered" });
    expect(forced[1]).toEqual({ year: 2020, date: "2020-03-05", source: "estimated" });
  });
});

it("limits the planting search to imagery available as of the forecast", () => {
  expect(plantingSearchWindow(2026, "2026-03-19", 40, "2026-04-20"))
    .toEqual({ start: "2026-02-17", end: "2026-04-20" });
  expect(plantingSearchWindow(2026, "2026-03-19", 40, "2026-01-20")).toBeNull();
});
