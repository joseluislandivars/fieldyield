import { expect, it } from "vitest";
import { isTexasField } from "@/lib/texas";
import { countyOutline, countyRing } from "./real-data";

it("accepts published Texas county outlines and rejects outlines outside the state screen", () => {
  expect(isTexasField(countyOutline("48065"))).toBe(true); // Carson County, TX
  expect(isTexasField(countyOutline("48011"))).toBe(true); // Armstrong County, TX
  expect(isTexasField(countyOutline("40009"))).toBe(false); // Beckham County, OK
  expect(isTexasField(countyOutline("35005"))).toBe(false); // Chaves County, NM
  // The published Calhoun island has a vertex outside the simplified state screen.
  expect(isTexasField(countyRing)).toBe(false);
  expect(isTexasField([])).toBe(false);
});
