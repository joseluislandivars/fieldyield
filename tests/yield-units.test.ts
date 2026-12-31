import { describe, expect, it } from "vitest";
import { equationText, fitSummary, messages } from "@/lib/i18n";
import { isValidHarvestedYield, fromLbsPerAcre, readYield, toLbsPerAcre, yieldInput, YIELD_UNITS } from "@/lib/yield-units";
import { countyYields } from "./calhoun";
import { estimateFromObservations } from "@/lib/yield";
import { countySeasons } from "./calhoun";

const countyLbs = countyYields([2024])[0].lbsPerAcre;

describe("yield conversions", () => {
  it.each(YIELD_UNITS)("accepts a published county yield in %s", unit => {
    const value = readYield(String(fromLbsPerAcre(countyLbs, unit)), unit).lbsPerAcre;
    expect(isValidHarvestedYield(value)).toBe(true);
    expect(value).toBeCloseTo(countyLbs, 8);
  });

  it.each(YIELD_UNITS)("round trips %s without feeding display rounding into the model", (unit) => {
    const value = fromLbsPerAcre(countyLbs, unit);
    expect(toLbsPerAcre(value, unit)).toBeCloseTo(countyLbs, 11);
    const entry = readYield(String(value), unit);
    for (const display of YIELD_UNITS) {
      expect(yieldInput(entry, display, "en-US")).not.toBe("");
      expect(entry.lbsPerAcre).toBeCloseTo(countyLbs, 11);
    }
    expect(yieldInput(entry, unit, "en-US")).toBe(String(value));
  });

  it("uses 100 pounds per quintal and 1000 kilograms per metric tonne", () => {
    expect(fromLbsPerAcre(toLbsPerAcre(1, "qq/ha"), "kg/ha")).toBeCloseTo(45.359237, 10);
    expect(fromLbsPerAcre(toLbsPerAcre(1, "tm/ha"), "kg/ha")).toBeCloseTo(1000, 10);
    const entry = readYield(String(fromLbsPerAcre(countyLbs, "tm/ha")), "tm/ha");
    expect(entry.lbsPerAcre).toBeCloseTo(countyLbs, 8);
    const estimate = estimateFromObservations({
      seasonDays: 150, todayDaysAfterPlanting: 150,
      harvestedYieldsLbsPerAcre: countyYields([2023, 2021, 2019]),
      seasons: countySeasons([2025, 2023, 2021, 2019]),
    });
    expect(estimate.equation?.kind).toBe("linear");
    expect(equationText(estimate.equation!, "NDVI", "tm/ha", messages.EN)).toContain("Mean (NDVI)");
  });

  it("handles decimal commas, zero, blanks and malformed entries separately", () => {
    expect(readYield("1,25", "qq/ha").lbsPerAcre).toBeCloseTo(1.25 * 45.359237 / 1.12085116, 10);
    expect(readYield("0", "@/ha").lbsPerAcre).toBe(0);
    expect(readYield(" ", "kg/ha").lbsPerAcre).toBeNull();
    expect(readYield("1.2.3", "lbs/acre").lbsPerAcre).toBeNaN();
  });

  it("converts the county fit and the published county average", () => {
    const estimate = estimateFromObservations({
      seasonDays: 150, todayDaysAfterPlanting: 150,
      harvestedYieldsLbsPerAcre: countyYields([2023, 2021, 2019]),
      seasons: countySeasons([2025, 2023, 2021, 2019]),
    });
    expect(equationText(estimate.equation!, "MTCI", "qq/ha", messages.EN)).toContain("Mean (MTCI)");
    expect(fitSummary({
      seasonCount: 3, defaultCount: 0, enteredCount: 3, usedMean: true, defaultSet: "field", crop: "cotton",
      averageLbsPerAcre: countyLbs, differenceLbsPerAcre: null, relation: null,
    }, "qq/ha", messages.PT)).toContain("qq/ha");
  });
});
