import { describe, expect, it } from "vitest";
import { average, estimateFromObservations, fiveDayGrid } from "@/lib/yield";
import {
  LOG_NORMAL_A_MAX,
  LOG_NORMAL_A_MIN,
  LOG_NORMAL_B_MAX,
  LOG_NORMAL_B_MIN,
  LOG_NORMAL_X0_MAX,
  LOG_NORMAL_X0_MIN,
  evaluateLogNormalNdvi,
  fitLogNormalNdvi,
  logNormalNdvi,
} from "@/lib/log-normal";
import { countySeasons } from "./calhoun";

const observations = countySeasons([2025])[0].observations;

describe("3-parameter log-normal NDVI", () => {
  it("is 0 at day 0 for the fit of the published county season", () => {
    const fit = fitLogNormalNdvi(observations.map((row) => ({ x: row.day, y: row.ndvi })));
    expect(fit.fallback).toBe(false);
    expect(logNormalNdvi(0, fit.a ?? 0, fit.x0 ?? 0, fit.b ?? 0)).toBe(0);
    expect(evaluateLogNormalNdvi(0, { a: fit.a ?? 0, x0: fit.x0 ?? 0, b: fit.b ?? 0 })).toBe(0);
    for (const day of fiveDayGrid(150)) {
      const value = fit.predict(day);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

  it("keeps the published-season fit inside the parameter bounds", () => {
    const fit = fitLogNormalNdvi(observations.map((row) => ({ x: row.day, y: row.ndvi })));
    expect(fit.a).toBeGreaterThanOrEqual(LOG_NORMAL_A_MIN);
    expect(fit.a).toBeLessThanOrEqual(LOG_NORMAL_A_MAX);
    expect(fit.x0).toBeGreaterThanOrEqual(LOG_NORMAL_X0_MIN);
    expect(fit.x0).toBeLessThanOrEqual(LOG_NORMAL_X0_MAX);
    expect(fit.b).toBeGreaterThanOrEqual(LOG_NORMAL_B_MIN);
    expect(fit.b).toBeLessThanOrEqual(LOG_NORMAL_B_MAX);
  });

  it("reports R² and the seasonal average for the published county season", () => {
    const fit = fitLogNormalNdvi(observations.map((row) => ({ x: row.day, y: row.ndvi })));
    expect(fit.r2).toBeGreaterThan(0.9);
    const result = estimateFromObservations({
      seasonDays: 150,
      todayDaysAfterPlanting: 150,
      harvestedYieldsLbsPerAcre: [],
      seasons: [{ year: 2025, kind: "current", observations }],
    });
    const curve = result.curves[0];
    const kept = curve?.grid.map((point) => point.ndvi).filter((value): value is number => value != null) ?? [];
    expect(curve?.ok).toBe(true);
    expect(curve?.grid.find((point) => point.day === 0)?.ndvi).toBe(0);
    expect(kept.every((value) => value >= 0 && value <= 1)).toBe(true);
    expect(curve?.rAvg).toBeCloseTo(average(kept) ?? 0, 6);
  });

  it("falls back without throwing when the published season has fewer than 3 positive days", () => {
    const short = observations.filter((row) => row.day <= 3);
    expect(short.length).toBeLessThan(3);
    expect(() => fitLogNormalNdvi(short.map((row) => ({ x: row.day, y: row.ndvi })))).not.toThrow();
    const fit = fitLogNormalNdvi(short.map((row) => ({ x: row.day, y: row.ndvi })));
    expect(fit.fallback).toBe(true);
  });
});
