import { addDays, daysBetween, isIsoDate, sameMonthDay, type PlantingSource, type YearPlanting } from "@/lib/dates";
import { closeRing, type LngLat } from "@/lib/geo";

export const PLANTING_CLOUD_CAP = 90;
export const PLANTING_LAG_DAYS = 40;
export const GREENUP_DELTA = 0.05;
export const FIELD_BUFFER_METERS = 18;
export const MIN_VALID_FRACTION = 0.7;
export const SEARCH_DOY_START = 40;
export const SEARCH_DOY_END = 175;

export type { PlantingSource, YearPlanting };

export type MsaviSample = {
  date: string;
  msavi2: number;
};

export type SceneStats = {
  ndvi: { mean: number; pixels: number } | null;
  msavi: { median: number; validFraction: number } | null;
  /** In-field masked percent for a yield read. Planting leaves this unset. */
  fieldCloudPercent?: number;
};

export type SceneCache = Map<string, Promise<SceneStats | null>>;

type Point = { x: number; y: number };

/** The typed date is only that year. Other years use a detection, or the typed month and day when detection fails. */
export function plantingForYear(year: number, enteredDate: string, detected: string | null): YearPlanting {
  const enteredYear = Number(enteredDate.slice(0, 4));
  if (year === enteredYear && isIsoDate(enteredDate)) return { year, date: enteredDate, source: "entered" };
  if (detected && isIsoDate(detected) && Number(detected.slice(0, 4)) === year) {
    return { year, date: detected, source: "estimated" };
  }
  return { year, date: sameMonthDay(enteredDate, year), source: "fallback" };
}

/**
 * A typed date is kept for that year only. With no typed date, every year uses
 * its detection, then the median month and day of the detections in this run,
 * then April 1.
 */
export function plantingsFromDetections(
  years: readonly number[],
  enteredDate: string,
  detected: ReadonlyMap<number, string | null>,
): YearPlanting[] {
  if (isIsoDate(enteredDate)) {
    return years.map((year) => plantingForYear(year, enteredDate, detected.get(year) ?? null));
  }
  const anchor = medianMonthDay(
    years
      .map((year) => detected.get(year) ?? null)
      .filter((date): date is string => date != null && isIsoDate(date)),
  );
  return years.map((year) => {
    const found = detected.get(year) ?? null;
    if (found && isIsoDate(found) && Number(found.slice(0, 4)) === year) {
      return { year, date: found, source: "estimated" };
    }
    const date = anchor ? sameMonthDay(anchor, year) : `${year.toString().padStart(4, "0")}-04-01`;
    return { year, date, source: "fallback" };
  });
}

/** Median month and day, expressed on non-leap 2021 so March 1 stays March 1. */
function medianMonthDay(dates: readonly string[]): string | null {
  const indexes = dates
    .map((date) => monthDayIndex(date))
    .filter((index): index is number => index != null)
    .sort((a, b) => a - b);
  if (indexes.length === 0) return null;
  const mid = Math.floor(indexes.length / 2);
  const median = indexes.length % 2 === 1
    ? indexes[mid] ?? 1
    : Math.round(((indexes[mid - 1] ?? 1) + (indexes[mid] ?? 1)) / 2);
  return dateFromDayOfYear(2021, median);
}

function monthDayIndex(iso: string): number | null {
  if (!isIsoDate(iso)) return null;
  const month = iso.slice(5, 7);
  const day = month === "02" && iso.slice(8, 10) === "29" ? "28" : iso.slice(8, 10);
  return dayOfYear(`2021-${month}-${day}`);
}

export function dayOfYear(iso: string): number | null {
  if (!isIsoDate(iso)) return null;
  return daysBetween(`${iso.slice(0, 4)}-01-01`, iso) + 1;
}

export function dateFromDayOfYear(year: number, doy: number): string | null {
  const rounded = Math.round(doy);
  const length = isIsoDate(`${year}-02-29`) ? 366 : 365;
  if (!Number.isInteger(year) || rounded < 1 || rounded > length) return null;
  return addDays(`${year.toString().padStart(4, "0")}-01-01`, rounded - 1);
}

export function plantingSearchWindow(year: number): { start: string; end: string } | null {
  const start = dateFromDayOfYear(year, SEARCH_DOY_START);
  const end = dateFromDayOfYear(year, SEARCH_DOY_END);
  if (!start || !end) return null;
  return { start, end };
}

/**
 * Spring bare-soil minimum, then the first rise of 0.05, then 40 days earlier.
 * Returns null when the series cannot support that crossing.
 */
export function detectPlantingDate(year: number, samples: MsaviSample[]): string | null {
  const points = samples
    .map((sample) => ({ doy: dayOfYear(sample.date), msavi: sample.msavi2, date: sample.date }))
    .filter((point): point is { doy: number; msavi: number; date: string } => point.doy != null && Number(point.date.slice(0, 4)) === year && Number.isFinite(point.msavi))
    .sort((a, b) => a.doy - b.doy);
  if (points.length < 2) return null;
  const minimum = lowest(points.filter((point) => point.doy >= 55 && point.doy <= 125))
    ?? lowest(points.filter((point) => point.doy >= 40 && point.doy <= 130));
  if (!minimum) return null;
  const threshold = minimum.msavi + GREENUP_DELTA;
  let previous = minimum;
  for (const point of points) {
    if (point.doy <= minimum.doy) continue;
    if (point.msavi >= threshold && previous.msavi < threshold && point.msavi !== previous.msavi) {
      const fraction = (threshold - previous.msavi) / (point.msavi - previous.msavi);
      const tDet = previous.doy + fraction * (point.doy - previous.doy);
      return dateFromDayOfYear(year, Math.round(tDet - PLANTING_LAG_DAYS));
    }
    previous = point;
  }
  return null;
}

export function surfaceReflectance(dn: number, offset: number): number | null {
  if (!Number.isFinite(dn) || dn === 0) return null;
  const value = dn * 0.0001 + offset;
  if (!Number.isFinite(value)) return null;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

export function msavi2(nir: number, red: number): number | null {
  const slope = 2 * nir + 1;
  const inner = slope * slope - 8 * (nir - red);
  const value = (slope - Math.sqrt(Math.max(0, inner))) / 2;
  if (!Number.isFinite(value)) return null;
  return value;
}

/** Field median of SCL 4 or 5 pixels. Dates below 70 percent valid are dropped. */
export function medianMsavi(
  red: ArrayLike<number>,
  nir: ArrayLike<number>,
  scl: ArrayLike<number>,
  offset: number,
): { median: number; validFraction: number } | null {
  const inside = Math.min(red.length, nir.length, scl.length);
  if (inside < 3) return null;
  const values: number[] = [];
  for (let index = 0; index < inside; index += 1) {
    const code = Math.round(Number(scl[index]));
    if (code !== 4 && code !== 5) continue;
    const redReflectance = surfaceReflectance(Number(red[index]), offset);
    const nirReflectance = surfaceReflectance(Number(nir[index]), offset);
    if (redReflectance == null || nirReflectance == null) continue;
    const value = msavi2(nirReflectance, redReflectance);
    if (value == null) continue;
    values.push(value);
  }
  const validFraction = values.length / inside;
  if (validFraction < MIN_VALID_FRACTION) return null;
  return { median: median(values), validFraction };
}

export function sceneGeneration(id: string, baselineProperty?: number | string | null): { baseline: number; processed: string } {
  const match = /_N(\d{2})(\d{2})_/.exec(id);
  let baseline = match ? Number(match[1]) + Number(match[2]) / 100 : 0;
  if (!match && baselineProperty != null && baselineProperty !== "") {
    const parsed = Number(baselineProperty);
    if (Number.isFinite(parsed)) baseline = parsed;
  }
  const times = [...id.matchAll(/\d{8}T\d{6}/g)].map((item) => item[0]);
  return { baseline, processed: times[times.length - 1] ?? "" };
}

/** Same-date reprocessed scenes keep the newest processing baseline. */
export function keepNewestBaseline<T extends { date: string; baseline: number; processed: string; cloud: number }>(scenes: T[]): T[] {
  const byDate = new Map<string, T>();
  for (const scene of scenes) {
    const existing = byDate.get(scene.date);
    if (!existing || newerScene(scene, existing)) byDate.set(scene.date, scene);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Inward buffer in meters. Empty or degenerate geometry returns null so the caller can use the field outline. */
export function insetPolygon(ring: LngLat[], meters: number): LngLat[] | null {
  if (!Number.isFinite(meters) || meters <= 0) return null;
  const open = openRing(ring);
  if (open.length < 3) return null;
  const frame = projection(open);
  const local = open.map((point) => toLocal(point, frame));
  const area = signedArea(local);
  if (Math.abs(area) < 100) return null;
  const inward = area > 0 ? 1 : -1;
  const next: Point[] = [];
  for (let index = 0; index < local.length; index += 1) {
    const previous = local[(index - 1 + local.length) % local.length];
    const current = local[index];
    const following = local[(index + 1) % local.length];
    if (!previous || !current || !following) return null;
    const first = offsetEdge(previous, current, meters, inward);
    const second = offsetEdge(current, following, meters, inward);
    if (!first || !second) return null;
    const hit = lineIntersect(first.origin, first.direction, second.origin, second.direction);
    const vertex = hit ?? {
      x: current.x + ((first.normal.x + second.normal.x) / 2) * meters,
      y: current.y + ((first.normal.y + second.normal.y) / 2) * meters,
    };
    if ((vertex.x - current.x) ** 2 + (vertex.y - current.y) ** 2 > (meters * 4) ** 2) return null;
    next.push(vertex);
  }
  if (selfIntersects(next)) return null;
  const nextArea = Math.abs(signedArea(next));
  if (nextArea < 100 || nextArea >= Math.abs(area)) return null;
  return closeRing(next.map((point) => fromLocal(point, frame)));
}

function lowest(points: { doy: number; msavi: number }[]): { doy: number; msavi: number } | null {
  let best: { doy: number; msavi: number } | null = null;
  for (const point of points) {
    if (!best || point.msavi < best.msavi - 1e-9 || (Math.abs(point.msavi - best.msavi) <= 1e-9 && point.doy < best.doy)) best = point;
  }
  return best;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function newerScene(candidate: { baseline: number; processed: string; cloud: number }, existing: { baseline: number; processed: string; cloud: number }): boolean {
  if (candidate.baseline !== existing.baseline) return candidate.baseline > existing.baseline;
  if (candidate.processed !== existing.processed) return candidate.processed > existing.processed;
  return candidate.cloud < existing.cloud;
}

function openRing(ring: LngLat[]): LngLat[] {
  if (ring.length < 2) return ring;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first && last && first[0] === last[0] && first[1] === last[1]) return ring.slice(0, -1);
  return ring;
}

function projection(ring: LngLat[]) {
  const lat0 = ring.reduce((sum, point) => sum + point[1], 0) / ring.length;
  const lng0 = ring.reduce((sum, point) => sum + point[0], 0) / ring.length;
  return {
    lat0,
    lng0,
    metersPerLat: 110_540,
    metersPerLng: 111_320 * Math.cos((lat0 * Math.PI) / 180),
  };
}

function toLocal(point: LngLat, frame: ReturnType<typeof projection>): Point {
  return { x: (point[0] - frame.lng0) * frame.metersPerLng, y: (point[1] - frame.lat0) * frame.metersPerLat };
}

function fromLocal(point: Point, frame: ReturnType<typeof projection>): LngLat {
  return [frame.lng0 + point.x / frame.metersPerLng, frame.lat0 + point.y / frame.metersPerLat];
}

function signedArea(points: Point[]): number {
  let sum = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    if (!current || !next) continue;
    sum += current.x * next.y - next.x * current.y;
  }
  return sum / 2;
}

function offsetEdge(a: Point, b: Point, meters: number, inward: number): { origin: Point; direction: Point; normal: Point } | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (length < 0.5) return null;
  const normal = { x: (-dy / length) * inward, y: (dx / length) * inward };
  return {
    origin: { x: a.x + normal.x * meters, y: a.y + normal.y * meters },
    direction: { x: dx, y: dy },
    normal,
  };
}

function lineIntersect(origin: Point, direction: Point, otherOrigin: Point, otherDirection: Point): Point | null {
  const cross = direction.x * otherDirection.y - direction.y * otherDirection.x;
  if (Math.abs(cross) < 1e-6) return null;
  const t = ((otherOrigin.x - origin.x) * otherDirection.y - (otherOrigin.y - origin.y) * otherDirection.x) / cross;
  return { x: origin.x + t * direction.x, y: origin.y + t * direction.y };
}

function selfIntersects(points: Point[]): boolean {
  const count = points.length;
  for (let index = 0; index < count; index += 1) {
    const a = points[index];
    const b = points[(index + 1) % count];
    if (!a || !b) continue;
    for (let other = index + 1; other < count; other += 1) {
      if (other === index || (other + 1) % count === index || other === (index + 1) % count) continue;
      const c = points[other];
      const d = points[(other + 1) % count];
      if (!c || !d) continue;
      if (segmentsIntersect(a, b, c, d)) return true;
    }
  }
  return false;
}

function segmentsIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const first = direction(c, d, a);
  const second = direction(c, d, b);
  const third = direction(a, b, c);
  const fourth = direction(a, b, d);
  return ((first > 0 && second < 0) || (first < 0 && second > 0)) && ((third > 0 && fourth < 0) || (third < 0 && fourth > 0));
}

function direction(a: Point, b: Point, c: Point): number {
  return (c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x);
}
