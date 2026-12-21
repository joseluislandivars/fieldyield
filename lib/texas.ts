import { bboxOf, pointInRing, type LngLat } from "./geo";
import boundary from "./texas-boundary.json";

// US Census cb_2024_us_state_500k, STUSPS=TX. Exterior rings simplified
// with topology preservation at 0.00025° and rounded to five decimals.
// A local eligibility screen, not a survey of the state line.
const parts = (boundary as LngLat[][]).map(ring => ({ ring, bounds: bboxOf(ring) }));

export function isTexasField(field: LngLat[] | null): boolean {
  if (!field || field.length < 4) return false;
  const [west, south, east, north] = bboxOf(field);
  return parts.some(({ ring, bounds: [w, s, e, n] }) =>
    west >= w && south >= s && east <= e && north <= n &&
    field.every(([x, y]) => pointInRing(x, y, ring)));
}
