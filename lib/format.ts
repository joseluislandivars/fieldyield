/** Default maximum cloud and shadow over the field, in percent. */
export const DEFAULT_CLOUD_PERCENT = 25;

/** Every grower-facing number goes through one of these so the unit is part of the text. */

export function formatLbsPerAcre(value: number): string {
  const rounded = Math.round(value);
  return `${rounded.toLocaleString("en-US")} lbs/acre`;
}

export function formatDays(value: number): string {
  const days = Math.round(value);
  return `${days.toLocaleString("en-US")} ${days === 1 ? "day" : "days"}`;
}

export function formatCloudPercent(value: number): string {
  return `${trimNumber(value, 0)} percent`;
}

export function formatNdvi(value: number): string {
  return trimNumber(value, 3);
}

export function formatRatio(value: number): string {
  return trimNumber(value, 3);
}

export function formatFitR2(value: number): string {
  return trimNumber(value, 3);
}

export function formatClearDates(value: number): string {
  return `${value.toLocaleString("en-US")} clear ${value === 1 ? "date" : "dates"}`;
}

export function formatAcres(value: number): string {
  const digits = value >= 100 ? 0 : 1;
  return `${trimNumber(value, digits)} acres`;
}

export function formatVersusFieldAverage(percent: number): string {
  const magnitude = Math.abs(percent);
  const digits = magnitude >= 10 ? 0 : 1;
  const text = trimNumber(magnitude, digits);
  if (magnitude < 0.05) return "0% from the field average";
  if (percent > 0) return `${text}% above the field average`;
  return `${text}% below the field average`;
}

export function formatThroughDay(day: number): string {
  return `through ${formatDays(day)} after planting`;
}

function trimNumber(value: number, digits: number): string {
  const fixed = value.toFixed(digits);
  if (!fixed.includes(".")) return fixed;
  return fixed.replace(/\.?0+$/, "") || "0";
}

export const ACRES_PER_HECTARE = 2.4710538147;

/** Field area in the pill: acres in English, hectares ("ha", as in Nadir) in Spanish and Portuguese. */
export function formatFieldArea(acres: number, locale: string): string {
  const metric = !locale.toLowerCase().startsWith("en");
  const value = metric ? acres / ACRES_PER_HECTARE : acres;
  const digits = value >= 100 ? 0 : 1;
  return value.toLocaleString(locale, { maximumFractionDigits: digits }) + (metric ? " ha" : " acres");
}
