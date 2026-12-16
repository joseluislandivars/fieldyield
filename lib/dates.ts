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
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Same month and day in another year. February 29 becomes February 28 when that year has no 29th. */
export function sameMonthDay(iso: string, year: number): string {
  const [, monthText, dayText] = iso.split("-");
  const month = Number(monthText);
  const day = Number(dayText);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const safeDay = Math.min(day, last);
  return `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}-${safeDay.toString().padStart(2, "0")}`;
}

export type SeasonWindow = {
  year: number;
  kind: "current" | "prior";
  start: string;
  end: string;
};

export function seasonWindows(plantingDate: string, seasonDays: number): SeasonWindow[] {
  const year = Number(plantingDate.slice(0, 4));
  const windows: SeasonWindow[] = [];
  for (let offset = 0; offset <= 5; offset += 1) {
    const start = sameMonthDay(plantingDate, year - offset);
    windows.push({
      year: year - offset,
      kind: offset === 0 ? "current" : "prior",
      start,
      end: addDays(start, seasonDays),
    });
  }
  return windows;
}
