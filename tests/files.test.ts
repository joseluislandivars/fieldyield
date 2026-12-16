import { describe, expect, it } from "vitest";
import { fieldFromGeoJSONText } from "@/lib/files";

describe("uploaded field boundary", () => {
  it("uses a GeoJSON polygon as the field outline", () => {
    const parsed = fieldFromGeoJSONText(
      JSON.stringify({
        type: "Feature",
        properties: { name: "North field" },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [-97.76, 27.68],
              [-97.74, 27.68],
              [-97.74, 27.7],
              [-97.76, 27.7],
              [-97.76, 27.68],
            ],
          ],
        },
      }),
    );
    expect(parsed.name).toBe("North field");
    expect(parsed.ring[0]).toEqual([-97.76, 27.68]);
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
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [-97.751, 27.681],
                  [-97.75, 27.681],
                  [-97.75, 27.682],
                  [-97.751, 27.682],
                  [-97.751, 27.681],
                ],
              ],
            },
          },
          {
            type: "Feature",
            properties: { name: "Large" },
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [-97.78, 27.66],
                  [-97.74, 27.66],
                  [-97.74, 27.7],
                  [-97.78, 27.7],
                  [-97.78, 27.66],
                ],
              ],
            },
          },
        ],
      }),
    );
    expect(parsed.ring[0]?.[0]).toBeCloseTo(-97.78, 4);
    expect(parsed.warning).toMatch(/largest polygon/);
  });
});
