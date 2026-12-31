import { describe, expect, it } from "vitest";
import { fieldFromGeoJSONText } from "@/lib/files";
import { countyRing, smallerCountyRing } from "./real-data";

describe("uploaded field boundary", () => {
  it("uses a GeoJSON polygon as the field outline", () => {
    const parsed = fieldFromGeoJSONText(
      JSON.stringify({
        type: "Feature",
        properties: { name: "County outline" },
        geometry: { type: "Polygon", coordinates: [countyRing] },
      }),
    );
    expect(parsed.name).toBe("County outline");
    expect(parsed.ring[0]).toEqual(countyRing[0]);
    expect(parsed.ring.length).toBeGreaterThanOrEqual(4);
    expect(parsed.warning).toBeNull();
  });

  it("keeps the largest polygon when a file has more than one", () => {
    const parsed = fieldFromGeoJSONText(
      JSON.stringify({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: {},
            geometry: { type: "Polygon", coordinates: [smallerCountyRing] },
          },
          {
            type: "Feature",
            properties: { name: "County outline" },
            geometry: { type: "Polygon", coordinates: [countyRing] },
          },
        ],
      }),
    );
    expect(parsed.ring[0]).toEqual(countyRing[0]);
    expect(parsed.warning).toMatch(/largest polygon/);
  });
});
