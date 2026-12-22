import { pointInRing, ringCenter, type LngLat } from "./geo";

export type CountyCotton = {
  fips: string;
  name: string;
  state: string;
  bounds: number[];
  parts: number[][][][];
  yields: Record<string, number>;
};

// Lookup stays local. A field crossing a county line uses its center.
export function countyAtField(ring: LngLat[], counties: CountyCotton[]) {
  if (ring.length < 3) return null;
  const [x, y] = ringCenter(ring);
  return counties.find(({ bounds: [w, s, e, n], parts }) =>
    x >= w && x <= e && y >= s && y <= n &&
    parts.some(([outer, ...holes]) => pointInRing(x, y, outer as LngLat[]) &&
      !holes.some(hole => pointInRing(x, y, hole as LngLat[])))) ?? null;
}

export function countyHistory(county: CountyCotton, years: number[], targetYear: number) {
  const rows = [...new Set(years)].filter(year => year < targetYear).sort((a, b) => b - a)
    .map(year => ({ year, value: county.yields[year] ?? null }));
  const published = rows.flatMap(row => row.value == null ? [] : [row.value]);
  return {
    rows, count: published.length,
    average: published.length ? published.reduce((a, b) => a + b, 0) / published.length : null,
  };
}
