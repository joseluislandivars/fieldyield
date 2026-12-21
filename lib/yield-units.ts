export const YIELD_UNITS = ["lbs/acre", "kg/ha", "@/ha", "qq/ha", "tm/ha"] as const;
export type YieldUnit = typeof YIELD_UNITS[number];
export const DEFAULT_YIELD_UNIT: YieldUnit = "lbs/acre";
export const YIELD_RANGE_ERROR = "Enter a valid nonnegative harvested yield.";

// Protect numeric precision without imposing one crop's agronomic range on all crops.
export function isValidHarvestedYield(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

const KG_HA_PER_LB_ACRE = 1.12085116;
const KG_PER_ARROBA = 15;
const KG_PER_LB = 0.45359237;
const KG_PER_QUINTAL = 100 * KG_PER_LB;
const KG_PER_METRIC_TONNE = 1000;
const factors: Record<YieldUnit, number> = {
  "lbs/acre": 1,
  "kg/ha": KG_HA_PER_LB_ACRE,
  "@/ha": KG_HA_PER_LB_ACRE / KG_PER_ARROBA,
  "qq/ha": KG_HA_PER_LB_ACRE / KG_PER_QUINTAL,
  "tm/ha": KG_HA_PER_LB_ACRE / KG_PER_METRIC_TONNE,
};

export function fromLbsPerAcre(value: number, unit: YieldUnit) {
  return value * factors[unit];
}

export function toLbsPerAcre(value: number, unit: YieldUnit) {
  return value / factors[unit];
}

// Only edits update the canonical value. Preserve the original text, including partial decimals.
export type YieldEntry = { text: string; unit: YieldUnit; lbsPerAcre: number | null };

export function readYield(text: string, unit: YieldUnit): YieldEntry {
  const decimal = text.trim().replace(",", ".");
  const value = /^([0-9]+\.?[0-9]*|\.[0-9]+)$/.test(decimal) ? Number(decimal) : NaN;
  return { text, unit, lbsPerAcre: decimal ? toLbsPerAcre(value, unit) : null };
}

export function yieldNumber(lbs: number, unit: YieldUnit, locale: string, input = false) {
  return fromLbsPerAcre(lbs, unit).toLocaleString(locale, {
    useGrouping: !input,
    maximumFractionDigits: unit === "tm/ha" ? 3 : input || unit === "@/ha" || unit === "qq/ha" ? 2 : 0,
  });
}

export function yieldInput(entry: YieldEntry | undefined, unit: YieldUnit, locale: string) {
  if (!entry || entry.lbsPerAcre == null) return "";
  if (!Number.isFinite(entry.lbsPerAcre) || entry.unit === unit) return entry.text;
  return yieldNumber(entry.lbsPerAcre, unit, locale, true);
}

export function formatYield(lbs: number, unit: YieldUnit, locale: string) {
  return `${yieldNumber(lbs, unit, locale)} ${unit}`;
}
