import { readFileSync } from "node:fs";
import { reflectanceFromDigitalNumber } from "@/lib/vegetation";
import { sentinelCounty } from "./real-data";
import { countySeasons } from "./calhoun";
import { describe, expect, it } from "vitest";
import { clampModeledIndex, estimateFromObservations } from "@/lib/yield";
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
    const sample = sentinelCounty.june.pixels.find((row) => row.scl === 4 && row.rededge1 > 0 && row.rededge2 > 0)!;
    const pixel = {
      scl: sample.scl,
      blue: reflectanceFromDigitalNumber(sample.blue, sentinelCounty.offset),
      green: reflectanceFromDigitalNumber(sample.green, sentinelCounty.offset),
      red: reflectanceFromDigitalNumber(sample.red, sentinelCounty.offset),
      nir: reflectanceFromDigitalNumber(sample.nir, sentinelCounty.offset),
      rededge1: reflectanceFromDigitalNumber(sample.rededge1, sentinelCounty.offset),
      rededge2: reflectanceFromDigitalNumber(sample.rededge2, sentinelCounty.offset),
    };
    expect(canopeoPixel(pixel.red!, pixel.green!, pixel.blue!)).toBe(indexAtPixel("canopeo", pixel));
    expect(exgPixel(pixel.red!, pixel.green!, pixel.blue!)).toBe(indexAtPixel("exg", pixel));
    expect(gndviPixel(pixel.nir!, pixel.green!)).toBe(indexAtPixel("gndvi", pixel));
    expect(ndviPixel(pixel.nir!, pixel.red!)).toBe(indexAtPixel("ndvi", pixel));
    expect(mtciPixel(pixel.red!, pixel.rededge1!, pixel.rededge2!)).toBe(indexAtPixel("mtci", pixel));
    expect(mtciPixel(pixel.red!, pixel.red!, pixel.rededge2!)).toBeNull();
    const values = sentinelCounty.june.pixels
      .filter((row) => row.scl === 4)
      .map((row) => ndviPixel(
        reflectanceFromDigitalNumber(row.nir, sentinelCounty.offset)!,
        reflectanceFromDigitalNumber(row.red, sentinelCounty.offset)!,
      ));
    expect(meanIndex(values)).toBeCloseTo(values.filter((value) => value != null).reduce((sum, value) => sum + value!, 0) / values.filter((value) => value != null).length, 8);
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
    const canopy = countySeasons([2025])[0].observations[0].ndvi;
    expect(clampModeledIndex(canopy, "ndvi")).toBe(canopy);
    expect(clampModeledIndex(canopy, "gndvi")).toBe(canopy);
    const observations = countySeasons([2025])[0].observations;
    const result = estimateFromObservations({
      seasonDays: 150,
      todayDaysAfterPlanting: 150,
      harvestedYieldsLbsPerAcre: [],
      vegetationIndex: "canopeo",
      seasons: [{ year: 2025, kind: "current", observations }],
    });
    const curve = result.curves[0];
    expect(curve?.ok).toBe(true);
    expect(curve?.grid.every((point) => (point.ndvi ?? 0) >= 0 && (point.ndvi ?? 0) <= 1)).toBe(true);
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
