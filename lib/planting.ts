import { addDays, daysBetween, isIsoDate, sameMonthDay, type PlantingSource, type YearPlanting } from "@/lib/dates";
import { closeRing, type LngLat } from "@/lib/geo";

export const PLANTING_CLOUD_CAP = 90;
export const PLANTING_LAG_DAYS = 40;
export const GREENUP_DELTA = 0.05;
export const FIELD_BUFFER_METERS = 18;
export const MIN_VALID_FRACTION = 0.7;
export const SEARCH_DAYS_BEFORE = 30;
export const SEARCH_DAYS_AFTER = 85;
const RETRY_DAYS_BEFORE = 60;
const RETRY_DAYS_AFTER = 120;

export const CROP_LAGS = {
  cotton: 40,
  corn: 27,
  soybean: 30,
  winter_wheat: 22,
  sorghum: 25,
} as const;

export type CropId = keyof typeof CROP_LAGS;
export type CropChoice = CropId | "custom";

export const CUSTOM_LAG_MIN = 1;
export const CUSTOM_LAG_MAX = 120;

export function plantingLagForCrop(crop: string): number | null {
  if (crop === "cotton" || crop === "corn" || crop === "soybean" || crop === "winter_wheat" || crop === "sorghum") return CROP_LAGS[crop];
  return null;
}

/** Preset crop lag, or a custom integer from 1 to 120 days. */
export function readPlantingLag(crop: string, customLag: unknown): number | null {
  if (crop === "custom") {
    const lag = typeof customLag === "number" ? customLag : Number(customLag);
    if (!Number.isInteger(lag) || lag < CUSTOM_LAG_MIN || lag > CUSTOM_LAG_MAX) return null;
    return lag;
  }
  return plantingLagForCrop(crop);
}

/** Use the entered date for the target year only. Earlier seasons keep their satellite estimate. */
export function withEnteredTargetDate(plantings: readonly YearPlanting[], enteredDate: string): YearPlanting[] {
  if (!isIsoDate(enteredDate)) return [...plantings];
  const targetYear = Number(enteredDate.slice(0, 4));
  return plantings.map((row) => row.year === targetYear
    ? { year: row.year, date: enteredDate, source: "entered" as const }
    : row);
}

/** Trailing search stays 85 days unless the lag is over 60, then lag + 25. */
export function searchDaysAfter(plantingLagDays: number = PLANTING_LAG_DAYS): number {
  if (!Number.isFinite(plantingLagDays) || plantingLagDays <= 60) return SEARCH_DAYS_AFTER;
  return Math.max(SEARCH_DAYS_AFTER, Math.round(plantingLagDays) + 25);
}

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

/** A detection is kept when it falls in that cycle's anchored window, including across Dec 31. */
export function plantingForYear(year: number, enteredDate: string, detected: string | null, plantingLagDays: number = PLANTING_LAG_DAYS, expanded = false): YearPlanting {
  const enteredYear = Number(enteredDate.slice(0, 4));
  if (detected && dateInPlantingCycle(year, enteredDate, detected, plantingLagDays, expanded)) {
    return { year, date: detected, source: "estimated" };
  }
  if (year === enteredYear && isIsoDate(enteredDate)) return { year, date: enteredDate, source: "entered" };
  return { year, date: sameMonthDay(enteredDate, year), source: "fallback" };
}

/** Every year uses its detection when the anchored window supports one. Otherwise the entered month and day. */
export function plantingsFromDetections(
  years: readonly number[],
  enteredDate: string,
  detected: ReadonlyMap<number, string | null>,
  plantingLagDays: number = PLANTING_LAG_DAYS,
  expandedYears?: ReadonlySet<number>,
): YearPlanting[] {
  if (!isIsoDate(enteredDate)) return [];
  return years.map((year) => plantingForYear(year, enteredDate, detected.get(year) ?? null, plantingLagDays, expandedYears?.has(year)));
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

/** Search from 30 days before the entered month and day through the lag-aware trailing window. Calendar dates wrap across years. */
export function plantingSearchWindow(year: number, enteredDate: string, plantingLagDays: number = PLANTING_LAG_DAYS, through?: string, expanded = false): { start: string; end: string } | null {
  if (!isIsoDate(enteredDate) || !Number.isInteger(year) || !Number.isFinite(plantingLagDays)) return null;
  const anchor = sameMonthDay(enteredDate, year);
  if (!isIsoDate(anchor)) return null;
  const start = addDays(anchor, -(expanded ? RETRY_DAYS_BEFORE : SEARCH_DAYS_BEFORE));
  const end = addDays(anchor, expanded ? RETRY_DAYS_AFTER : searchDaysAfter(plantingLagDays));
  if (through && through < start) return null;
  return { start, end: through && through < end ? through : end };
}

export function dateInPlantingWindow(year: number, enteredDate: string, date: string, plantingLagDays: number = PLANTING_LAG_DAYS): boolean {
  const window = plantingSearchWindow(year, enteredDate, plantingLagDays);
  return Boolean(window && isIsoDate(date) && date >= window.start && date <= window.end);
}

/** Planting can sit before the search window by the crop lag, and can cross into the next calendar year. */
export function dateInPlantingCycle(year: number, enteredDate: string, date: string, plantingLagDays: number = PLANTING_LAG_DAYS, expanded = false): boolean {
  const window = plantingSearchWindow(year, enteredDate, plantingLagDays, undefined, expanded);
  if (!window || !isIsoDate(date) || !Number.isFinite(plantingLagDays)) return false;
  const start = addDays(window.start, -Math.round(plantingLagDays));
  return date >= start && date <= window.end;
}

/**
 * Minimum MSAVI2 across the search window, then the first two consecutive clear
 * observations at or above that minimum plus 0.05 after the bare-soil trough.
 * The planting date is the crop lag before that sustained crossing.
 */
export type PlantingDetection = {
  /** Planting date from the satellite green-up crossing, before blending. */
  date: string;
  /** Days between the last clear observation before the crossing and the first clear observation after it. */
  gapDays: number;
};

export function detectPlantingDate(
  year: number,
  samples: MsaviSample[],
  enteredDate: string,
  plantingLagDays: number = PLANTING_LAG_DAYS,
  window = plantingSearchWindow(year, enteredDate, plantingLagDays),
): string | null {
  const detection = detectPlanting(year, samples, enteredDate, plantingLagDays, window);
  if (!detection) return null;
  return blendPlantingDate(detection.date, detection.gapDays, enteredDate);
}

/**
 * Minimum MSAVI2 across the search window, then the first two consecutive clear
 * observations at or above that minimum plus 0.05 after the bare-soil trough.
 * The planting date is the crop lag before that sustained crossing.
 */
export function detectPlanting(
  year: number,
  samples: MsaviSample[],
  enteredDate: string,
  plantingLagDays: number = PLANTING_LAG_DAYS,
  window = plantingSearchWindow(year, enteredDate, plantingLagDays),
): PlantingDetection | null {
  if (!window || !Number.isFinite(plantingLagDays)) return null;
  const points = samples
    .filter((sample) => isIsoDate(sample.date) && sample.date >= window.start && sample.date <= window.end && Number.isFinite(sample.msavi2))
    .map((sample) => ({ date: sample.date, msavi: sample.msavi2 }))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (points.length < 3) return null;
  const minimum = lowest(points);
  if (!minimum) return null;
  const threshold = minimum.msavi + GREENUP_DELTA;
  for (let index = 1; index < points.length - 1; index += 1) {
    const previous = points[index - 1];
    const point = points[index];
    const next = points[index + 1];
    if (!previous || !point || !next) continue;
    if (point.date <= minimum.date) continue;
    if (point.msavi < threshold || next.msavi < threshold || previous.msavi >= threshold) continue;
    if (point.msavi === previous.msavi) continue;
    const span = daysBetween(previous.date, point.date);
    if (span <= 0) continue;
    const fraction = (threshold - previous.msavi) / (point.msavi - previous.msavi);
    const crossing = addDays(previous.date, Math.round(fraction * span));
    return { date: addDays(crossing, -Math.round(plantingLagDays)), gapDays: span };
  }
  return null;
}

export const BLEND_FULL_WEIGHT_GAP_DAYS = 7;
export const BLEND_GAP_SCALE_DAYS = 18;
export const BLEND_MIN_WEIGHT = 0.2;

/**
 * Confidence weight for a satellite planting date from the cloud gap around green-up.
 * Gaps of 7 days or less keep the satellite date. Wider gaps shrink it toward the entered date.
 *
 * This precision-weighted pull toward prior information follows the Bayesian updating idea in
 * dos Santos, C. L., Puntel, L. A., Bullock, D. S., & Miguez, F. E. (2026). Improving crop phenology
 * detection through nonlinear modeling of satellite vegetation indices. Agronomy Journal, 118, e70646.
 * https://doi.org/10.1002/agj2.70646
 */
export function plantingConfidenceWeight(gapDays: number): number {
  if (!Number.isFinite(gapDays) || gapDays <= BLEND_FULL_WEIGHT_GAP_DAYS) return 1;
  return Math.max(BLEND_MIN_WEIGHT, 1 / (1 + ((gapDays - BLEND_FULL_WEIGHT_GAP_DAYS) / BLEND_GAP_SCALE_DAYS) ** 2));
}

/**
 * Blend a satellite planting date toward the entered month and day for that cycle.
 * The entered date is placed in the year nearest the satellite date, so cycles that cross
 * December 31 to January 1 blend across the year boundary correctly. Rounded to the nearest day.
 */
export function blendPlantingDate(satelliteDate: string, gapDays: number, enteredDate: string): string {
  if (!isIsoDate(satelliteDate) || !isIsoDate(enteredDate)) return satelliteDate;
  const weight = plantingConfidenceWeight(gapDays);
  if (weight >= 1) return satelliteDate;
  const year = Number(satelliteDate.slice(0, 4));
  let prior = sameMonthDay(enteredDate, year);
  for (const candidate of [sameMonthDay(enteredDate, year - 1), sameMonthDay(enteredDate, year + 1)]) {
    if (Math.abs(daysBetween(satelliteDate, candidate)) < Math.abs(daysBetween(satelliteDate, prior))) prior = candidate;
  }
  const offset = daysBetween(prior, satelliteDate);
  const shift = weight * offset;
  // Round halves away from zero so the blend is symmetric on both sides of the entered date.
  return addDays(prior, Math.sign(shift) * Math.round(Math.abs(shift)));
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

function lowest(points: { date: string; msavi: number }[]): { date: string; msavi: number } | null {
  let best: { date: string; msavi: number } | null = null;
  for (const point of points) {
    if (!best || point.msavi < best.msavi - 1e-9 || (Math.abs(point.msavi - best.msavi) <= 1e-9 && point.date < best.date)) best = point;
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
