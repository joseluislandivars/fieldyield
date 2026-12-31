import { describe, expect, it } from "vitest";
import { preferYieldScene, sclPixelIndex, summarizeFieldSamples, tileCloudCap, type FieldSample } from "@/lib/sentinel";
import { ndviPixel, reflectanceFromDigitalNumber } from "@/lib/vegetation";
import { sentinelCounty } from "./real-data";

function samplesFrom(pixels: { scl: number; red: number; nir: number }[]): FieldSample[] {
  return pixels.map((pixel) => ({
    scl: pixel.scl,
    ndvi: ndviPixel(
      reflectanceFromDigitalNumber(pixel.nir, sentinelCounty.offset) ?? Number.NaN,
      reflectanceFromDigitalNumber(pixel.red, sentinelCounty.offset) ?? Number.NaN,
    ),
  }));
}

describe("field SCL mask", () => {
  it("averages only clear pixels from the real Sentinel read", () => {
    const samples = samplesFrom(sentinelCounty.june.pixels);
    const summary = summarizeFieldSamples(samples, 100, { hasScl: true, tileCloudPercent: 28 });
    const clear = samples.filter((sample) => sample.scl != null && [2, 4, 5, 6, 7].includes(sample.scl));
    const used = clear.filter((sample) => sample.ndvi != null && Number.isFinite(sample.ndvi));
    expect(summary.totalPixels).toBe(samples.length);
    expect(summary.clearPixels).toBe(clear.length);
    expect(summary.maskedPixels).toBe(samples.length - clear.length);
    expect(summary.meanNdvi).toBeCloseTo(used.reduce((sum, sample) => sum + sample.ndvi!, 0) / used.length, 6);
  });

  it("drops the real cloudy Sentinel read", () => {
    const samples = samplesFrom(sentinelCounty.cloudy.pixels);
    const summary = summarizeFieldSamples(samples, 25, { hasScl: true, tileCloudPercent: 88 });
    expect(summary.clearPixels).toBe(0);
    expect(summary.keep).toBe(false);
  });

  it("keeps the real June read when the field cloud is inside the limit", () => {
    expect(tileCloudCap(25)).toBe(80);
    expect(tileCloudCap(90)).toBe(90);
    const summary = summarizeFieldSamples(samplesFrom(sentinelCounty.june.pixels), 100, { hasScl: true, tileCloudPercent: 28 });
    expect(summary.keep).toBe(true);
  });

  it("falls back to tile cloud cover when the scene has no SCL asset", () => {
    const samples = samplesFrom(sentinelCounty.june.pixels).map((sample) => ({ ...sample, scl: null }));
    const cloudyTile = summarizeFieldSamples(samples, 25, { hasScl: false, tileCloudPercent: 30 });
    expect(cloudyTile.keep).toBe(false);
    const clearTile = summarizeFieldSamples(samples, 25, { hasScl: false, tileCloudPercent: 10 });
    expect(clearTile.keep).toBe(true);
    expect(clearTile.fieldCloudPercent).toBe(10);
  });

  it("prefers Collection 1, then the lower field cloud, then the lower tile cloud", () => {
    const june = summarizeFieldSamples(samplesFrom(sentinelCounty.june.pixels), 100, { hasScl: true, tileCloudPercent: 28 });
    const cloudy = summarizeFieldSamples(samplesFrom(sentinelCounty.cloudy.pixels), 100, { hasScl: true, tileCloudPercent: 88 });
    expect(preferYieldScene(
      { collection: "sentinel-2-l2a", fieldCloudPercent: june.fieldCloudPercent ?? 0, tileCloudPercent: 28 },
      { collection: "sentinel-2-l2a", fieldCloudPercent: cloudy.fieldCloudPercent ?? 100, tileCloudPercent: 88 },
    )).toBe(true);
  });

  it("aligns each 10 m pixel center to the 20 m class that contains it", () => {
    const frame = { minX: 0, minY: 0, maxX: 200, maxY: 200, width: 10, height: 10 };
    expect(sclPixelIndex(5, 195, frame)).toEqual({ col: 0, row: 0 });
    expect(sclPixelIndex(15, 185, frame)).toEqual({ col: 0, row: 0 });
    expect(sclPixelIndex(25, 175, frame)).toEqual({ col: 1, row: 1 });
  });
});
