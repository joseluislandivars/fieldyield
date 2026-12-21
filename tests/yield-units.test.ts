import { describe, expect, it } from "vitest";
import { equationText, fitSummary, messages } from "@/lib/i18n";
import { isValidHarvestedYield, fromLbsPerAcre, readYield, toLbsPerAcre, yieldInput, YIELD_UNITS } from "@/lib/yield-units";

describe("yield conversions", () => {
  it.each(YIELD_UNITS)("accepts high yields in %s", unit => {
    const value = readYield(String(fromLbsPerAcre(15000, unit)), unit).lbsPerAcre;
    expect(isValidHarvestedYield(value)).toBe(true);
    expect(value).toBeCloseTo(15000, 8);
  });

  it.each([
    ["lbs/acre", 1000],
    ["kg/ha", 1120.85116],
    ["@/ha", 1120.85116 / 15],
    ["qq/ha", 1120.85116 / 45.359237],
    ["tm/ha", 1.12085116],
  ] as const)("round trips %s without feeding display rounding into the model", (unit, value) => {
    expect(fromLbsPerAcre(1000, unit)).toBeCloseTo(value, 11);
    expect(toLbsPerAcre(value, unit)).toBeCloseTo(1000, 11);
    const entry = readYield(String(value), unit);
    for (const display of YIELD_UNITS) {
      expect(yieldInput(entry, display, "en-US")).not.toBe("");
      expect(entry.lbsPerAcre).toBeCloseTo(1000, 11);
    }
    expect(yieldInput(entry, unit, "en-US")).toBe(String(value));
  });

  it("uses 100 pounds per quintal and 1000 kilograms per metric tonne", () => {
    expect(fromLbsPerAcre(toLbsPerAcre(1, "qq/ha"), "kg/ha")).toBeCloseTo(45.359237, 10);
    expect(fromLbsPerAcre(toLbsPerAcre(1, "tm/ha"), "kg/ha")).toBeCloseTo(1000, 10);
    const entry = readYield("1,25", "tm/ha");
    expect(yieldInput(entry, "kg/ha", "es-ES")).toBe("1250");
    expect(yieldInput(entry, "qq/ha", "pt-BR")).toBe("27,56");
    expect(equationText({ a: 0, b: 1000, c: -100, kind: "linear" }, "NDVI", "tm/ha", messages.EN))
      .toBe("Yield (tm/ha) = 1.121 × Mean (NDVI) − 0.112");
  });

  it("handles decimal commas, zero, blanks and malformed entries separately", () => {
    expect(readYield("1,25", "qq/ha").lbsPerAcre).toBeCloseTo(1.25 * 45.359237 / 1.12085116, 10);
    expect(readYield("0", "@/ha").lbsPerAcre).toBe(0);
    expect(readYield(" ", "kg/ha").lbsPerAcre).toBeNull();
    expect(readYield("1.2.3", "lbs/acre").lbsPerAcre).toBeNaN();
  });

  it("converts both linear coefficients and the fallback mean", () => {
    expect(equationText({ a: 0, b: 1000, c: -100, kind: "linear" }, "MTCI", "qq/ha", messages.EN))
      .toBe("Yield (qq/ha) = 24.711 × Mean (MTCI) − 2.471");
    expect(fitSummary({
      seasonCount: 3, defaultCount: 2, enteredCount: 1, usedMean: true, defaultSet: "reference_field", crop: "cotton",
      averageLbsPerAcre: 1000, differenceLbsPerAcre: null, relation: null,
    }, "qq/ha", messages.PT)).toContain("29,53 qq/ha");
  });
});
