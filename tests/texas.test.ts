import { expect, it } from "vitest";
import { isTexasField } from "@/lib/texas";

it.each([
  [-97.69, 27.66, true], [-101.84, 35.22, true], // South Texas and Amarillo
  [-97.5, 35.47, false], [-104.52, 33.39, false], // Oklahoma and New Mexico inside the bounding box
  [-55.72, -12.55, false], [-103.05, 35.4, false], // Brazil and a cross-border field
] as const)("checks the whole outline near %s, %s", (x, y, expected) => {
  expect(isTexasField([[x, y], [x + .02, y], [x, y + .01], [x, y]])).toBe(expected);
});
