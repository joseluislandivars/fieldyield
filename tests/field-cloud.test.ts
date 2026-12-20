import { describe, expect, it } from "vitest";
import { preferYieldScene, sclPixelIndex, summarizeFieldSamples, tileCloudCap, type FieldSample } from "@/lib/sentinel";

const masked = [0, 1, 3, 8, 9, 10, 11];
const clear = [2, 4, 5, 6, 7];

describe("field SCL mask", () => {
  it("masks cloud and shadow and averages only clear pixels", () => {
    const samples: FieldSample[] = [
      ...masked.map((scl) => ({ scl, ndvi: 0.9 })),
      { scl: 2, ndvi: 0.2 },
      { scl: 4, ndvi: 0.4 },
      { scl: 5, ndvi: 0.6 },
      { scl: 6, ndvi: 0.1 },
      { scl: 7, ndvi: 0.5 },
    ];
    const summary = summarizeFieldSamples(samples, 100, { hasScl: true, tileCloudPercent: 40 });
    expect(summary.maskedPixels).toBe(masked.length);
    expect(summary.clearPixels).toBe(clear.length);
    expect(summary.totalPixels).toBe(samples.length);
    expect(summary.fieldCloudPercent).toBeCloseTo((masked.length / samples.length) * 100, 6);
    expect(summary.meanNdvi).toBeCloseTo((0.2 + 0.4 + 0.6 + 0.1 + 0.5) / 5, 6);
    expect(summary.keep).toBe(true);
    expect(clear).toHaveLength(5);
  });

  it("drops a date whose in-field cloud is above the limit, including when none of the field is clear", () => {
    const cloudy: FieldSample[] = [
      { scl: 9, ndvi: 0.1 },
      { scl: 8, ndvi: 0.1 },
      { scl: 3, ndvi: 0.1 },
      { scl: 4, ndvi: 0.7 },
    ];
    const over = summarizeFieldSamples(cloudy, 25, { hasScl: true, tileCloudPercent: 12 });
    expect(over.fieldCloudPercent).toBe(75);
    expect(over.meanNdvi).toBeCloseTo(0.7, 6);
    expect(over.keep).toBe(false);

    const atLimit = summarizeFieldSamples(
      [{ scl: 9, ndvi: 0.1 }, { scl: 4, ndvi: 0.4 }, { scl: 4, ndvi: 0.5 }, { scl: 5, ndvi: 0.6 }],
      25,
      { hasScl: true, tileCloudPercent: 80 },
    );
    expect(atLimit.fieldCloudPercent).toBe(25);
    expect(atLimit.keep).toBe(true);

    const noneClear = summarizeFieldSamples(
      [{ scl: 8, ndvi: 0.2 }, { scl: 9, ndvi: 0.2 }],
      100,
      { hasScl: true, tileCloudPercent: 5 },
    );
    expect(noneClear.clearPixels).toBe(0);
    expect(noneClear.keep).toBe(false);
  });

  it("keeps a clear field inside a partly cloudy tile", () => {
    expect(tileCloudCap(25)).toBe(80);
    expect(tileCloudCap(90)).toBe(90);
    const summary = summarizeFieldSamples(
      [
        { scl: 4, ndvi: 0.8 },
        { scl: 4, ndvi: 0.6 },
        { scl: 5, ndvi: 0.2 },
      ],
      25,
      { hasScl: true, tileCloudPercent: 70 },
    );
    expect(70 <= tileCloudCap(25)).toBe(true);
    expect(summary.fieldCloudPercent).toBe(0);
    expect(summary.keep).toBe(true);
    expect(summary.meanNdvi).toBeCloseTo((0.8 + 0.6 + 0.2) / 3, 6);
    expect(preferYieldScene(
      { collection: "sentinel-2-l2a", fieldCloudPercent: 0, tileCloudPercent: 70 },
      { collection: "sentinel-2-l2a", fieldCloudPercent: 20, tileCloudPercent: 10 },
    )).toBe(true);
  });

  it("falls back to tile cloud cover when the scene has no SCL asset", () => {
    const samples: FieldSample[] = [
      { scl: null, ndvi: 0.2 },
      { scl: null, ndvi: 0.4 },
      { scl: null, ndvi: null },
    ];
    const cloudyTile = summarizeFieldSamples(samples, 25, { hasScl: false, tileCloudPercent: 30 });
    expect(cloudyTile.keep).toBe(false);
    const clearTile = summarizeFieldSamples(samples, 25, { hasScl: false, tileCloudPercent: 10 });
    expect(clearTile.keep).toBe(true);
    expect(clearTile.meanNdvi).toBeCloseTo(0.3, 6);
    expect(clearTile.fieldCloudPercent).toBe(10);
  });

  it("prefers Collection 1, then the lower field cloud, then the lower tile cloud", () => {
    const collection1 = { collection: "sentinel-2-c1-l2a" as const, fieldCloudPercent: 15, tileCloudPercent: 40 };
    const legacy = { collection: "sentinel-2-l2a" as const, fieldCloudPercent: 0, tileCloudPercent: 5 };
    expect(preferYieldScene(collection1, legacy)).toBe(true);
    expect(preferYieldScene(legacy, collection1)).toBe(false);
    expect(preferYieldScene(
      { collection: "cdse", fieldCloudPercent: 4, tileCloudPercent: 60 },
      { collection: "cdse", fieldCloudPercent: 4, tileCloudPercent: 20 },
    )).toBe(false);
    expect(preferYieldScene(
      { collection: "cdse", fieldCloudPercent: 4, tileCloudPercent: 20 },
      { collection: "cdse", fieldCloudPercent: 4, tileCloudPercent: 60 },
    )).toBe(true);
  });

  it("aligns each 10 m pixel center to the 20 m class that contains it", () => {
    const frame = { minX: 0, minY: 0, maxX: 200, maxY: 200, width: 10, height: 10 };
    expect(sclPixelIndex(5, 195, frame)).toEqual({ col: 0, row: 0 });
    expect(sclPixelIndex(15, 185, frame)).toEqual({ col: 0, row: 0 });
    expect(sclPixelIndex(25, 175, frame)).toEqual({ col: 1, row: 1 });
  });
});
