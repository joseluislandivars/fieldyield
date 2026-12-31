import { expect, it } from "vitest";
import data from "@/data/county-cotton.json";
import { countyAtField, countyHistory, type CountyCotton } from "@/lib/county-nass";

import { countyRing, smallerCountyRing } from "./real-data";

function at(ring: [number, number][]) {
  return countyAtField(ring, data as CountyCotton[]);
}

it("locates the published county outlines and their upland cotton lint yields", () => {
  expect(at(smallerCountyRing)).toMatchObject({ fips: "48355", yields: { 2022: 686 } });
  expect(at(countyRing)).toMatchObject({ fips: "48057", yields: { 2025: 952 } });
  expect(countyAtField([], data as CountyCotton[])).toBeNull();
});

it("averages only published selected prior years, preserving gaps and excluding target and future years", () => {
  const county = at(smallerCountyRing)!;
  expect(countyHistory(county, [2017, 2022, 2022, 2023, 2024, 2025], 2024)).toEqual({
    rows: [{ year: 2023, value: 567 }, { year: 2022, value: 686 }, { year: 2017, value: null }],
    average: 626.5, count: 2,
  });
  expect(countyHistory(county, [2017, 2025], 2025).average).toBeNull();
});
