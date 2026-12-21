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

describe("3-parameter log-normal NDVI", () => {
  it("is 0 at day 0 and clamps an evaluated curve to 0–1", () => {
    const peak = { a: 1.2, x0: 100, b: 0.5 };
    expect(logNormalNdvi(0, peak.a, peak.x0, peak.b)).toBe(0);
    expect(logNormalNdvi(-5, peak.a, peak.x0, peak.b)).toBe(0);
    expect(logNormalNdvi(100, peak.a, peak.x0, peak.b)).toBeCloseTo(1.2, 8);
    expect(evaluateLogNormalNdvi(0, peak)).toBe(0);
    expect(evaluateLogNormalNdvi(100, peak)).toBe(1);
    expect(evaluateLogNormalNdvi(100, { a: -0.4, x0: 100, b: 0.5 })).toBe(0);
    const fit = fitLogNormalNdvi([
      { x: 20, y: 1.4 },
      { x: 60, y: 1.8 },
      { x: 100, y: 2 },
      { x: 140, y: 1.5 },
    ]);
    expect(fit.fallback).toBe(false);
    for (const day of [0, 5, 50, 100, 150]) {
      const value = fit.predict(day);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
    expect(fit.predict(0)).toBe(0);
  });

  it("keeps fitted parameters inside the bounds", () => {
    const high = fitLogNormalNdvi([10, 30, 50, 80, 110, 140].map((day) => ({ x: day, y: 3 })));
    const low = fitLogNormalNdvi([5, 15, 40, 70, 100, 130].map((day) => ({ x: day, y: 0.01 })));
    const early = fitLogNormalNdvi([5, 8, 12, 18, 25, 40].map((day, index) => ({ x: day, y: index === 0 ? 0.9 : 0.2 })));
    for (const fit of [high, low, early]) {
      expect(fit.fallback).toBe(false);
      expect(fit.a).toBeGreaterThanOrEqual(LOG_NORMAL_A_MIN);
      expect(fit.a).toBeLessThanOrEqual(LOG_NORMAL_A_MAX);
      expect(fit.x0).toBeGreaterThanOrEqual(LOG_NORMAL_X0_MIN);
      expect(fit.x0).toBeLessThanOrEqual(LOG_NORMAL_X0_MAX);
      expect(fit.b).toBeGreaterThanOrEqual(LOG_NORMAL_B_MIN);
      expect(fit.b).toBeLessThanOrEqual(LOG_NORMAL_B_MAX);
    }
    const zeros = fitLogNormalNdvi([5, 15, 40, 70, 100, 130].map((day) => ({ x: day, y: 0 })));
    expect(zeros.a).toBe(LOG_NORMAL_A_MIN);
    expect(zeros.b).toBe(LOG_NORMAL_B_MIN);
    expect(zeros.x0).toBeGreaterThanOrEqual(LOG_NORMAL_X0_MIN);
    expect(zeros.x0).toBeLessThanOrEqual(LOG_NORMAL_X0_MAX);
    expect(early.x0).toBe(LOG_NORMAL_X0_MIN);
  });

  it("recovers a known curve and reports R² and the seasonal average", () => {
    const parameters = { a: 0.8, x0: 90, b: 0.55 };
    const days = [10, 25, 40, 55, 70, 90, 110, 130, 150];
    const observations = days.map((day) => ({ day, ndvi: evaluateLogNormalNdvi(day, parameters) }));
    const fit = fitLogNormalNdvi(observations.map((point) => ({ x: point.day, y: point.ndvi })));
    expect(fit.fallback).toBe(false);
    expect(fit.a).toBeCloseTo(parameters.a, 2);
    expect(fit.x0).toBeCloseTo(parameters.x0, 0);
    expect(fit.b).toBeCloseTo(parameters.b, 2);
    expect(fit.r2).toBeGreaterThan(0.99);
    const result = estimateFromObservations({
      seasonDays: 150,
      todayDaysAfterPlanting: 150,
      harvestedYieldsLbsPerAcre: [],
      seasons: [{ year: 2026, kind: "current", observations }],
    });
    const curve = result.curves[0];
    const grid = fiveDayGrid(150).map((day) => evaluateLogNormalNdvi(day, parameters));
    const kept = curve?.grid.map((point) => point.ndvi).filter((value): value is number => value != null) ?? [];
    expect(curve?.ok).toBe(true);
    expect(curve?.r2).toBeGreaterThan(0.99);
    expect(curve?.grid.find((point) => point.day === 0)?.ndvi).toBe(0);
    expect(kept.every((value) => value >= 0 && value <= 1)).toBe(true);
    expect(curve?.rAvg).toBeCloseTo(average(kept) ?? 0, 6);
    expect(curve?.rAvg).toBeCloseTo(average(grid) ?? 0, 2);
    expect(curve?.rAvg).not.toBeCloseTo(average(kept.filter((value) => value > 0)) ?? 0, 6);
    expect(result.series.every((point) => point.currentNdvi === curve?.grid.find((item) => item.day === point.day)?.ndvi)).toBe(true);
  });

  it("falls back without throwing when fewer than 3 days are positive", () => {
    expect(() => fitLogNormalNdvi([])).not.toThrow();
    expect(() => fitLogNormalNdvi([{ x: 0, y: 0.4 }])).not.toThrow();
    const fit = fitLogNormalNdvi([
      { x: 0, y: 0.8 },
      { x: 20, y: 0.4 },
    ]);
    expect(fit.fallback).toBe(true);
    expect(fit.a).toBeNull();
    expect(fit.predict(0)).toBe(0);
    expect(fit.predict(20)).toBeCloseTo(0.4, 6);
    expect(fit.predict(10)).toBeCloseTo(0.2, 6);
    expect(fit.predict(40)).toBeGreaterThanOrEqual(0);
    expect(fit.predict(40)).toBeLessThanOrEqual(1);
  });
});
