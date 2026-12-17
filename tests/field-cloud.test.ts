import { describe, expect, it } from "vitest";
import { fieldCloudFromScl, keepFieldDate, tileCloudAllows } from "@/lib/field-cloud";

describe("in-field cloud versus tile cloud", () => {
  it("does not use the user's limit to drop a tile, and does use SCL inside the field", () => {
    expect(tileCloudAllows(80)).toBe(true);
    expect(tileCloudAllows(95)).toBe(true);
    expect(tileCloudAllows(96)).toBe(false);
    expect(tileCloudAllows(null)).toBe(true);

    const clearField = [4, 4, 4, 5, 5, 4, 4, 8];
    const clearStats = fieldCloudFromScl(clearField);
    expect(clearStats?.valid).toBe(8);
    expect(clearStats?.cloud).toBe(1);
    expect(clearStats?.clear).toBe(7);
    expect(clearStats?.fieldCloudPct).toBe(12.5);
    expect(keepFieldDate(clearStats?.fieldCloudPct ?? 100, clearStats?.clear ?? 0, 25)).toBe(true);

    const cloudyField = [9, 9, 9, 8, 10, 3, 4];
    const cloudyStats = fieldCloudFromScl(cloudyField);
    expect(cloudyStats?.fieldCloudPct).toBeCloseTo((6 / 7) * 100, 5);
    expect(keepFieldDate(cloudyStats?.fieldCloudPct ?? 0, cloudyStats?.clear ?? 0, 25)).toBe(false);
    expect(tileCloudAllows(2)).toBe(true);

    const withNoData = [0, 0, 0, 4, 4, 9];
    const noData = fieldCloudFromScl(withNoData);
    expect(noData?.valid).toBe(3);
    expect(noData?.cloud).toBe(1);
    expect(noData?.fieldCloudPct).toBeCloseTo((1 / 3) * 100, 5);
    expect(keepFieldDate(0, 2, 25)).toBe(false);
  });
});