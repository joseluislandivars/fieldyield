import { expect, it } from "vitest";
import data from "@/data/county-cotton.json";
import { countyAtField, countyHistory, type CountyCotton } from "@/lib/county-nass";

function at(x: number, y: number) {
  return countyAtField([[x, y], [x + 0.001, y], [x, y + 0.001], [x, y]], data as CountyCotton[]);
}

it("locates the three trial counties and their published upland cotton lint yields", () => {
  expect(at(-97.69, 27.67)).toMatchObject({ fips: "48355", yields: { 2022: 686 } });
  expect(at(-97.64476, 28.10114)).toMatchObject({ fips: "48409", yields: { 2020: 1073 } });
  expect(at(-96.65958, 28.60934)).toMatchObject({ fips: "48057", yields: { 2025: 952 } });
  expect(at(-74, 40.7)).toBeNull();
});

it("averages only published selected prior years, preserving gaps and excluding target and future years", () => {
  const county = at(-97.69, 27.67)!;
  expect(countyHistory(county, [2017, 2022, 2022, 2023, 2024, 2025], 2024)).toEqual({
    rows: [{ year: 2023, value: 567 }, { year: 2022, value: 686 }, { year: 2017, value: null }],
    average: 626.5, count: 2,
  });
  expect(countyHistory(county, [2017, 2025], 2025).average).toBeNull();
});
