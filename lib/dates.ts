import { UserError } from "@/lib/geo";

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

export function seasonWindows(plantingDate: string, seasonDays: number, includedYears?: number[] | null): SeasonWindow[] {
  if (!isIsoDate(plantingDate)) return [];
  const plantingYear = Number(plantingDate.slice(0, 4));
  const listed = includedYears == null
    ? [0, 1, 2, 3, 4, 5].map((offset) => plantingYear - offset)
    : [plantingYear, ...includedYears];
  const years = [...new Set(listed)].sort((a, b) => b - a);
  return years.map((year) => {
    const start = sameMonthDay(plantingDate, year);
    return {
      year,
      kind: year === plantingYear ? "current" : "prior",
      start,
      end: addDays(start, seasonDays),
    };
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

/** Past-yield boxes. Blank uses the five seasons before planting. A typed list never falls back to those five. */
export function pastYieldYears(plantingDate: string, includedText: string): number[] {
  if (!isIsoDate(plantingDate)) return [];
  const plantingYear = Number(plantingDate.slice(0, 4));
  const parsed = readIncludedYears(includedText);
  if (parsed.kind === "blank") {
    return seasonWindows(plantingDate, 150, null).filter((window) => window.kind === "prior").map((window) => window.year);
  }
  return [...parsed.years].filter((year) => year !== plantingYear).sort((a, b) => b - a);
}
