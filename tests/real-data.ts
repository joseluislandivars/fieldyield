import { readFileSync } from "node:fs";
import type { LngLat } from "@/lib/geo";

type CountyRecord = {
  fips: string;
  name: string;
  state: string;
  parts: number[][][][];
  yields: Record<string, number>;
};

const counties = JSON.parse(readFileSync("data/county-cotton.json", "utf8")) as CountyRecord[];

function countyPart(fips: string, index: number): LngLat[] {
  const ring = counties.find((row) => row.fips === fips)?.parts[index]?.[0];
  if (!ring || ring.length < 4) throw new Error("The published county outline is missing.");
  return ring.map((point) => [point[0], point[1]]);
}

/** Published county outline from the cotton county file. */
export function countyOutline(fips: string, index = 0): LngLat[] {
  return countyPart(fips, index);
}

/** Published county island outline, under the app field-size limit. */
export const countyRing = countyPart("48057", 0);

/** Smaller published county outline, used when a test needs two real polygons. */
export const smallerCountyRing = countyPart("48355", 13);

/** Published county outline whose inward buffer stays intact. */
export const insetCountyRing = countyPart("48355", 0);

export const countyPolygon = { type: "Polygon" as const, coordinates: [countyRing] };

export const sentinelCounty = JSON.parse(
  readFileSync("tests/fixtures/sentinel-county.json", "utf8"),
) as {
  offset: number;
  june: { id: string; pixels: { blue: number; green: number; red: number; nir: number; scl: number; rededge1: number; rededge2: number }[] };
  cloudy: { id: string; pixels: { blue: number; green: number; red: number; nir: number; scl: number }[] };
  spring: { id: string; date: string; offset: number; pixels: { red: number; nir: number; scl: number }[] };
  plantingSeries: { id: string; date: string; medianMsavi: number | null }[];
};
