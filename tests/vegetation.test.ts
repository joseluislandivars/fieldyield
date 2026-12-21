import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clampModeledIndex, estimateFromObservations } from "@/lib/yield";
import { fitLogNormalNdvi } from "@/lib/log-normal";
import {
  DEFAULT_VEGETATION_INDEX,
  VEGETATION_INDEXES,
  bandsForIndex,
  coarseBandsForIndex,
  canopeoPixel,
  mtciPixel,
  chooseVegetationIndex,
  exgPixel,
  gndviPixel,
  indexAtPixel,
  meanIndex,
  ndviPixel,
  parseVegetationIndex,
  vegetationClamp,
  vegetationIndexLabel,
  type VegetationIndex,
} from "@/lib/vegetation";

describe("vegetation indexes", () => {
  it("computes Canopy Cover, ExG, GNDVI, NDVI, and MTCI from surface reflectance", () => {
    expect(canopeoPixel(0.05, 0.2, 0.04)).toBe(1);
    expect(canopeoPixel(0.2, 0.2, 0.2)).toBe(0);
    expect(canopeoPixel(0.25, 0.12, 0.05)).toBe(0);
    expect(exgPixel(0.1, 0.25, 0.08)).toBeCloseTo(0.32, 8);
    expect(gndviPixel(0.4, 0.2)).toBeCloseTo((0.4 - 0.2) / (0.4 + 0.2), 8);
    expect(ndviPixel(0.45, 0.15)).toBeCloseTo((0.45 - 0.15) / (0.45 + 0.15), 8);
    expect(mtciPixel(0.1, 0.2, 0.35)).toBeCloseTo((0.35 - 0.2) / (0.2 - 0.1), 8);
    expect(mtciPixel(0.2, 0.2 + 1e-7, 0.4)).toBeNull();
    expect(mtciPixel(0.1, Number.NaN, 0.3)).toBeNull();
    expect(mtciPixel(0.1, 0.2, Number.POSITIVE_INFINITY)).toBeNull();
    const pixel = { scl: 4, blue: 0.04, green: 0.2, red: 0.05, nir: 0.45, rededge1: 0.16, rededge2: 0.28 };
    expect(indexAtPixel("canopeo", pixel)).toBe(1);
    expect(indexAtPixel("exg", pixel)).toBeCloseTo(0.31, 8);
    expect(indexAtPixel("gndvi", pixel)).toBeCloseTo((0.45 - 0.2) / (0.45 + 0.2), 8);
    expect(indexAtPixel("ndvi", pixel)).toBeCloseTo((0.45 - 0.05) / (0.45 + 0.05), 8);
    expect(indexAtPixel("mtci", pixel)).toBeCloseTo((0.28 - 0.16) / (0.16 - 0.05), 8);
    expect(meanIndex([1.5, null, 2.5])).toBeCloseTo(2, 8);
    expect(meanIndex([1, 0, 1, null])).toBeCloseTo(2 / 3, 8);
    expect(meanIndex([0.2, 0.4])).toBeCloseTo(0.3, 8);
  });

  it("reads only the bands each index needs", () => {
    expect(bandsForIndex("canopeo")).toEqual(["blue", "green", "red"]);
    expect(bandsForIndex("exg")).toEqual(["blue", "green", "red"]);
    expect(bandsForIndex("gndvi")).toEqual(["green", "nir"]);
    expect(bandsForIndex("ndvi")).toEqual(["red", "nir"]);
    expect(bandsForIndex("mtci")).toEqual(["red"]);
    expect(coarseBandsForIndex("mtci")).toEqual(["rededge1", "rededge2"]);
    expect(coarseBandsForIndex("ndvi")).toEqual([]);
  });

  it("keeps one vegetation index selected, with Canopy Cover as the default", () => {
    expect(VEGETATION_INDEXES).toEqual(["canopeo", "exg", "gndvi", "ndvi", "mtci"]);
    expect(DEFAULT_VEGETATION_INDEX).toBe("canopeo");
    expect(parseVegetationIndex(undefined)).toBe("canopeo");
    expect(parseVegetationIndex("")).toBe("canopeo");
    expect(parseVegetationIndex("ndvi")).toBe("ndvi");
    expect(parseVegetationIndex("exg")).toBe("exg");
    expect(parseVegetationIndex("msavi")).toBeNull();
    let selected: VegetationIndex = DEFAULT_VEGETATION_INDEX;
    selected = chooseVegetationIndex(selected, "ndvi");
    expect(selected).toBe("ndvi");
    selected = chooseVegetationIndex(selected, "canopeo");
    expect(selected).toBe("canopeo");
    selected = chooseVegetationIndex(selected, "gndvi");
    expect(selected).toBe("gndvi");
    selected = chooseVegetationIndex(selected, "mtci");
    expect(selected).toBe("mtci");
    expect(VEGETATION_INDEXES.filter((index) => index === selected)).toEqual(["mtci"]);
    expect(parseVegetationIndex("mtci")).toBe("mtci");
    expect(vegetationIndexLabel("canopeo")).toBe("Canopy Cover");
    expect(vegetationIndexLabel("exg")).toBe("ExG");
    expect(vegetationIndexLabel("gndvi")).toBe("GNDVI");
    expect(vegetationIndexLabel("ndvi")).toBe("NDVI");
    expect(vegetationIndexLabel("mtci")).toBe("MTCI");
  });

  it("clamps Canopy Cover, GNDVI, and NDVI to 0–1 and ExG and MTCI to at least 0", () => {
    expect(vegetationClamp("exg")).toBe("nonnegative");
    expect(vegetationClamp("mtci")).toBe("nonnegative");
    expect(clampModeledIndex(-0.4, "mtci")).toBe(0);
    expect(clampModeledIndex(2.4, "mtci")).toBe(2.4);
    expect(clampModeledIndex(-0.2, "exg")).toBe(0);
    expect(clampModeledIndex(1.4, "exg")).toBe(1.4);
    expect(clampModeledIndex(1.4, "ndvi")).toBe(1);
    expect(clampModeledIndex(-0.2, "gndvi")).toBe(0);
    const points = [10, 30, 50, 80, 110, 140].map((day, index) => ({ x: day, y: index === 3 ? 1.4 : 0.4 }));
    const exg = fitLogNormalNdvi(points, "nonnegative");
    const ndvi = fitLogNormalNdvi(points, "unit");
    expect(exg.predict(80)).toBeGreaterThan(1);
    expect(ndvi.predict(80)).toBeLessThanOrEqual(1);
    const observations = points.map((point) => ({ day: point.x, ndvi: point.y }));
    const result = estimateFromObservations({
      seasonDays: 150,
      todayDaysAfterPlanting: 150,
      harvestedYieldsLbsPerAcre: [],
      vegetationIndex: "exg",
      seasons: [{ year: 2026, kind: "current", observations }],
    });
    const curve = result.curves[0];
    expect(curve?.ok).toBe(true);
    expect(curve?.grid.some((point) => (point.ndvi ?? 0) > 1)).toBe(true);
    expect(curve?.grid.every((point) => (point.ndvi ?? 0) >= 0)).toBe(true);
    expect(curve?.rAvg).toBeGreaterThan(0);
  });

  it("shows the index control in Canopy Cover, ExG, GNDVI, NDVI, MTCI order", () => {
    const component = readFileSync(new URL("../components/field-app.tsx", import.meta.url), "utf8");
    expect(component).toContain("t.index");
    expect(component).toContain("VEGETATION_INDEXES.map");
    expect(component).toContain("useState<VegetationIndex>(DEFAULT_VEGETATION_INDEX)");
    expect(component).toContain("{t.mean} {indexLabel}");
    expect(component).not.toContain("Canopeo");
  });
});
