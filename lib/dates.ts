import { UserError } from "@/lib/geo";

export type PlantingSource = "entered" | "estimated" | "fallback";

export type YearPlanting = {
  year: number;
  date: string;
  source: PlantingSource;
};

export function chicagoToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function daysBetween(start: string, end: string): number {
  const startMs = Date.parse(`${start}T00:00:00Z`);
  const endMs = Date.parse(`${end}T00:00:00Z`);
  return Math.round((endMs - startMs) / 86_400_000);
}

export function addDays(iso: string, days: number): string {
  if (!isIsoDate(iso) || !Number.isFinite(days)) return iso;
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toISOString().slice(0, 10);
}

/** Same month and day in another year. February 29 becomes February 28 when that year has no 29th. */
export function sameMonthDay(iso: string, year: number): string {
  if (!isIsoDate(iso) || !Number.isInteger(year)) return iso;
  const [, monthText, dayText] = iso.split("-");
  const month = Number(monthText);
  const day = Number(dayText);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const safeDay = Math.min(day, last);
  return `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}-${safeDay.toString().padStart(2, "0")}`;
}

/** Season lists stay on the last complete date while the field is empty or still being typed. */
export function effectivePlantingDate(typed: string, lastValid: string): string {
  if (isIsoDate(typed)) return typed;
  return isIsoDate(lastValid) ? lastValid : "";
}

export type SeasonWindow = {
  year: number;
  kind: "current" | "prior";
  start: string;
  end: string;
};

/**
 * Years in the estimate. A typed planting date keeps that year as the target.
 * A blank date uses the latest listed year, or the Chicago year plus the five
 * years before it when no years are listed. Starts are chosen later, per year.
 */
export function seasonYears(
  plantingDate: string,
  includedYears?: number[] | null,
  today = chicagoToday(),
): { year: number; kind: "current" | "prior" }[] {
  if (isIsoDate(plantingDate)) {
    const plantingYear = Number(plantingDate.slice(0, 4));
    const listed = includedYears == null
      ? [0, 1, 2, 3, 4, 5].map((offset) => plantingYear - offset)
      : [plantingYear, ...includedYears];
    const years = [...new Set(listed)].sort((a, b) => b - a);
    return years.map((year) => ({ year, kind: year === plantingYear ? "current" : "prior" }));
  }
  if (plantingDate.trim() !== "") return [];
  if (includedYears != null && includedYears.length > 0) {
    const years = [...new Set(includedYears)].sort((a, b) => b - a);
    const target = years[0];
    return years.map((year) => ({ year, kind: year === target ? "current" : "prior" }));
  }
  const target = Number(today.slice(0, 4));
  if (!Number.isInteger(target)) return [];
  return [0, 1, 2, 3, 4, 5].map((offset) => {
    const year = target - offset;
    return { year, kind: year === target ? "current" : "prior" };
  });
}

/** Each year runs from its own planting date through that date plus the season length. */
export function windowsFromPlantings(plantings: YearPlanting[], seasonDays: number, enteredYear: number): SeasonWindow[] {
  return [...plantings]
    .filter((planting) => isIsoDate(planting.date))
    .sort((a, b) => b.year - a.year)
    .map((planting) => ({
      year: planting.year,
      kind: planting.year === enteredYear ? "current" : "prior",
      start: planting.date,
      end: addDays(planting.date, seasonDays),
    }));
}

/** Cap only the current season at the as-of date. Earlier seasons keep the full season length. */
export function capCurrentSeason(windows: SeasonWindow[], asOfDate: string | null): SeasonWindow[] {
  if (!asOfDate || !isIsoDate(asOfDate)) return windows;
  return windows.map((window) => {
    if (window.kind !== "current" || asOfDate >= window.end) return window;
    return { ...window, end: asOfDate < window.start ? window.start : asOfDate };
  });
}

export type IncludedYearsRead =
  | { kind: "blank" }
  | { kind: "ready"; years: number[] }
  | { kind: "partial"; years: number[] }
  | { kind: "rejected"; years: number[]; message: string };

/** Blank keeps the default seasons. A list is the baseline and does not have to include the planting year. */
export function readIncludedYears(text: string): IncludedYearsRead {
  const trimmed = text.trim();
  if (!trimmed) return { kind: "blank" };
  const parts = trimmed.split(/[^0-9]+/).filter(Boolean);
  const maxYear = new Date().getUTCFullYear() + 1;
  const years: number[] = [];
  let partial = parts.length === 0;
  let rejected: string | null = null;
  for (const part of parts) {
    if (!/^\d{4}$/.test(part)) {
      partial = true;
      continue;
    }
    const year = Number(part);
    if (year < 2015 || year > maxYear) {
      rejected = `Use years from 2015 through ${maxYear}.`;
      continue;
    }
    if (!years.includes(year)) years.push(year);
  }
  if (years.length > 12) return { kind: "rejected", years: years.slice(0, 12), message: "List at most 12 years." };
  if (rejected) return { kind: "rejected", years, message: rejected };
  if (partial) return { kind: "partial", years };
  return { kind: "ready", years };
}

/** Blank means the default seasons. Otherwise these years are the baseline. The planting year is optional. */
export function parseIncludedYears(text: string): number[] | null {
  const parsed = readIncludedYears(text);
  if (parsed.kind === "blank") return null;
  if (parsed.kind === "partial") throw new UserError("Enter years like 2020, 2022, 2024.");
  if (parsed.kind === "rejected") throw new UserError(parsed.message);
  return parsed.years;
}

/** Past-yield boxes. The target year is left out. A typed list never falls back to the default five. */
export function pastYieldYears(plantingDate: string, includedText: string, today = chicagoToday()): number[] {
  const parsed = readIncludedYears(includedText);
  if (!isIsoDate(plantingDate)) {
    if (plantingDate.trim() !== "") return [];
    if (parsed.kind === "blank") {
      return seasonYears("", null, today).filter((row) => row.kind === "prior").map((row) => row.year);
    }
    return [...new Set(parsed.years)].sort((a, b) => b - a).slice(1);
  }
  const plantingYear = Number(plantingDate.slice(0, 4));
  if (parsed.kind === "blank") {
    return seasonYears(plantingDate, null, today).filter((row) => row.kind === "prior").map((row) => row.year);
  }
  return [...parsed.years].filter((year) => year < plantingYear).sort((a, b) => b - a);
}

/** Keep the input guard consistent with the server even during edits. */
export function seasonInputError(date: string, years: string, days: string): string {
  const parsed = readIncludedYears(years);
  if (isIsoDate(date) && parsed.kind !== "blank" && parsed.years.some(year => year > Number(date.slice(0, 4)))) {
    return "Use only years up to the planting year.";
  }
  const length = Number(days);
  return Number.isFinite(length) && length >= 30 && length <= 300
    ? "" : "Season length must be between 30 and 300 days.";
}
