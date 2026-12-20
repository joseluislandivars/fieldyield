export type LngLat = [number, number];
export type BBox = [number, number, number, number];

const MAX_FIELD_KM2 = 20;
const MIN_FIELD_KM2 = 0.002;

export class UserError extends Error {}

export function interpretQuery(
  input: string,
):
  | { type: "coordinates"; lat: number; lng: number }
  | { type: "invalid-coordinates"; message: string }
  | { type: "text" } {
  const match = input.trim().match(/^\s*([+-]?\d+(?:\.\d+)?)\s*([nNsS])?\s*[, ]\s*([+-]?\d+(?:\.\d+)?)\s*([eEwW])?\s*$/);
  if (!match) return { type: "text" };
  let lat = Number(match[1]);
  let lng = Number(match[3]);
  const latHem = match[2]?.toUpperCase();
  const lngHem = match[4]?.toUpperCase();
  if (latHem === "S") lat = -Math.abs(lat);
  if (latHem === "N") lat = Math.abs(lat);
  if (lngHem === "W") lng = -Math.abs(lng);
  if (lngHem === "E") lng = Math.abs(lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { type: "invalid-coordinates", message: "Those coordinates are not numbers." };
  }
  if (Math.abs(lat) > 90 && Math.abs(lng) <= 90) {
    return { type: "invalid-coordinates", message: "Put latitude first, then longitude. Latitude must be between -90 and 90 degrees." };
  }
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return {
      type: "invalid-coordinates",
      message: "Latitude must be between -90 and 90 degrees, and longitude between -180 and 180 degrees.",
    };
  }
  return { type: "coordinates", lat, lng };
}

export function closeRing(ring: LngLat[]): LngLat[] {
  if (ring.length === 0) return ring;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (!first || !last) return ring;
  if (first[0] === last[0] && first[1] === last[1]) return ring;
  return [...ring, first];
}

export function ringAreaKm2(ring: LngLat[]): number {
  if (ring.length < 4) return 0;
  const lat0 = ((ring[0]?.[1] ?? 0) * Math.PI) / 180;
  const metersPerLat = 110_540;
  const metersPerLng = 111_320 * Math.cos(lat0);
  let sum = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    const current = ring[index];
    const next = ring[index + 1];
    if (!current || !next) continue;
    const x1 = current[0] * metersPerLng;
    const y1 = current[1] * metersPerLat;
    const x2 = next[0] * metersPerLng;
    const y2 = next[1] * metersPerLat;
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2 / 1_000_000;
}

export function ringAcres(ring: LngLat[]): number {
  return ringAreaKm2(ring) * 247.105;
}

export function bboxOf(ring: LngLat[]): BBox {
  const lngs = ring.map((point) => point[0]);
  const lats = ring.map((point) => point[1]);
  return [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)];
}

export function asFieldRing(input: unknown): LngLat[] {
  if (!input || typeof input !== "object") throw new UserError("Draw a field on the map first.");
  const geometry = input as { type?: unknown; coordinates?: unknown };
  if (geometry.type !== "Polygon" || !Array.isArray(geometry.coordinates)) {
    throw new UserError("Draw a field outline on the map.");
  }
  const ring = geometry.coordinates[0];
  if (!Array.isArray(ring) || ring.length > 500) throw new UserError("The field outline has too many corners.");
  const points: LngLat[] = [];
  for (const pair of ring) {
    if (!Array.isArray(pair) || pair.length < 2) throw new UserError("The field outline has a bad corner.");
    const lng = Number(pair[0]);
    const lat = Number(pair[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      throw new UserError("The field outline has a corner outside the map.");
    }
    points.push([lng, lat]);
  }
  const closed = closeRing(points);
  if (closed.length < 4) throw new UserError("A field needs at least 3 corners.");
  const area = ringAreaKm2(closed);
  if (area < MIN_FIELD_KM2) throw new UserError("That outline is too small to be a field.");
  if (area > MAX_FIELD_KM2) throw new UserError("Draw one field, not a whole county. Keep the outline under about 5,000 acres.");
  return closed;
}

export function pointInRing(x: number, y: number, ring: LngLat[]): boolean {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const current = ring[index];
    const prior = ring[previous];
    if (!current || !prior) continue;
    const intersects = current[1] > y !== prior[1] > y && x < ((prior[0] - current[0]) * (y - current[1])) / (prior[1] - current[1]) + current[0];
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Area-weighted center of a closed field outline, falling back to the corner average for degenerate outlines. */
export function ringCenter(ring: LngLat[]): LngLat {
  const points = ring.length > 1 && ring[0]![0] === ring[ring.length - 1]![0] && ring[0]![1] === ring[ring.length - 1]![1]
    ? ring.slice(0, -1)
    : ring;
  const average = (): LngLat => [
    points.reduce((sum, point) => sum + point[0], 0) / Math.max(points.length, 1),
    points.reduce((sum, point) => sum + point[1], 0) / Math.max(points.length, 1),
  ];
  if (points.length < 3) return points.length ? average() : [0, 0];
  let twiceArea = 0;
  let lng = 0;
  let lat = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]!;
    const next = points[(index + 1) % points.length]!;
    const cross = current[0] * next[1] - next[0] * current[1];
    twiceArea += cross;
    lng += (current[0] + next[0]) * cross;
    lat += (current[1] + next[1]) * cross;
  }
  if (Math.abs(twiceArea) < 1e-12) return average();
  return [lng / (3 * twiceArea), lat / (3 * twiceArea)];
}

/** "lat, lon" with 5 decimals, always a "." decimal point, so it pastes straight into maps and the search box. */
export function formatCoordinates([lng, lat]: LngLat): string {
  const fixed = (value: number) => {
    const text = value.toFixed(5);
    return text === "-0.00000" ? "0.00000" : text;
  };
  return fixed(lat) + ", " + fixed(lng);
}
