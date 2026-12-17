import { describe, expect, it } from "vitest";
import { plantingForYear, plantingsFromDetections } from "@/lib/planting";
import {
  FIELD_BUFFER_METERS,
  GREENUP_DELTA,
  PLANTING_CLOUD_CAP,
  PLANTING_LAG_DAYS,
  dateFromDayOfYear,
  detectPlantingDate,
  insetPolygon,
  keepNewestBaseline,
  medianMsavi,
  msavi2,
  plantingSearchWindow,
  surfaceReflectance,
} from "@/lib/planting";

describe("planting date detection", () => {
  it("uses the entered date only for that year", () => {
    expect(plantingForYear(2026, "2026-03-19", "2026-04-01")).toEqual({ year: 2026, date: "2026-03-19", source: "entered" });
    expect(plantingForYear(2024, "2026-03-19", "2024-04-02")).toEqual({ year: 2024, date: "2024-04-02", source: "estimated" });
    expect(plantingForYear(2022, "2026-03-19", null)).toEqual({ year: 2022, date: "2022-03-19", source: "fallback" });
    expect(plantingForYear(2025, "2024-02-29", null).date).toBe("2025-02-28");
  });

  it("uses the median detected month and day when no date was entered, or April 1", () => {
    const detected = new Map<number, string | null>([
      [2025, null],
      [2023, "2023-03-20"],
      [2021, "2021-04-02"],
      [2019, "2019-03-10"],
    ]);
    expect(plantingsFromDetections([2025, 2023, 2021, 2019], "", detected)).toEqual([
      { year: 2025, date: "2025-03-20", source: "fallback" },
      { year: 2023, date: "2023-03-20", source: "estimated" },
      { year: 2021, date: "2021-04-02", source: "estimated" },
      { year: 2019, date: "2019-03-10", source: "estimated" },
    ]);
    const none = new Map<number, string | null>([
      [2024, null],
      [2022, null],
    ]);
    expect(plantingsFromDetections([2024, 2022], "", none)).toEqual([
      { year: 2024, date: "2024-04-01", source: "fallback" },
      { year: 2022, date: "2022-04-01", source: "fallback" },
    ]);
  });

  it("keeps an entered date for that year and the entered month and day as the earlier fallback", () => {
    const detected = new Map<number, string | null>([
      [2026, "2026-04-01"],
      [2024, "2024-04-02"],
      [2022, null],
    ]);
    expect(plantingsFromDetections([2026, 2024, 2022], "2026-03-19", detected)).toEqual([
      { year: 2026, date: "2026-03-19", source: "entered" },
      { year: 2024, date: "2024-04-02", source: "estimated" },
      { year: 2022, date: "2022-03-19", source: "fallback" },
    ]);
  });

  it("interpolates the 0.05 crossing and subtracts 40 days", () => {
    expect(PLANTING_LAG_DAYS).toBe(40);
    expect(GREENUP_DELTA).toBeCloseTo(0.05, 6);
    expect(PLANTING_CLOUD_CAP).toBe(90);
    const date = detectPlantingDate(2021, [
      { date: "2021-03-01", msavi2: 0.1 },
      { date: "2021-03-21", msavi2: 0.12 },
      { date: "2021-04-10", msavi2: 0.2 },
    ]);
    expect(dateFromDayOfYear(2021, 60)).toBe("2021-03-01");
    expect(dateFromDayOfYear(2021, 80)).toBe("2021-03-21");
    expect(dateFromDayOfYear(2021, 100)).toBe("2021-04-10");
    expect(date).toBe("2021-02-17");
  });

  it("widens the bare-soil window when day-of-year 55 to 125 is empty", () => {
    expect(detectPlantingDate(2021, [
      { date: "2021-02-14", msavi2: 0.2 },
      { date: "2021-02-19", msavi2: 0.08 },
      { date: "2021-05-20", msavi2: 0.3 },
    ])).toBe("2021-01-30");
  });

  it("falls back when there is no crossing or too few dates", () => {
    expect(detectPlantingDate(2021, [
      { date: "2021-03-01", msavi2: 0.1 },
      { date: "2021-04-01", msavi2: 0.11 },
      { date: "2021-05-01", msavi2: 0.12 },
    ])).toBeNull();
    expect(detectPlantingDate(2021, [{ date: "2021-03-01", msavi2: 0.1 }])).toBeNull();
    expect(plantingSearchWindow(2026)).toEqual({ start: "2026-02-09", end: "2026-06-24" });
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

function close(ring: [number, number][]): [number, number][] {
  const first = ring[0];
  if (!first) return ring;
  return [...ring, first];
}
