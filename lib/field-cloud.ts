/** Tile catalog only. The cloud-cover limit is applied to pixels inside the field. */
export const TILE_CLOUD_CAP = 95;

/** A date needs at least this many clear pixels inside the field. */
export const MIN_CLEAR_PIXELS = 3;

const CLOUD_SCL = new Set([3, 8, 9, 10]);

export type FieldCloud = {
  valid: number;
  cloud: number;
  clear: number;
  fieldCloudPct: number;
};

/** Missing tile cloud is kept. Only a tile above 95 percent is skipped before the field is read. */
export function tileCloudAllows(eoCloudCover: number | null | undefined): boolean {
  if (eoCloudCover == null || !Number.isFinite(eoCloudCover)) return true;
  return eoCloudCover <= TILE_CLOUD_CAP;
}

/** SCL 0 is no data. Cloud is shadow, cloud, and cirrus: 3, 8, 9, and 10. */
export function fieldCloudFromScl(codes: ArrayLike<number>): FieldCloud | null {
  let valid = 0;
  let cloud = 0;
  for (let index = 0; index < codes.length; index += 1) {
    const code = Math.round(Number(codes[index]));
    if (!Number.isFinite(code) || code < 1 || code > 11) continue;
    valid += 1;
    if (CLOUD_SCL.has(code)) cloud += 1;
  }
  if (valid === 0) return null;
  return { valid, cloud, clear: valid - cloud, fieldCloudPct: (cloud / valid) * 100 };
}

export function isClearScl(code: number): boolean {
  const rounded = Math.round(code);
  return Number.isFinite(rounded) && rounded >= 1 && rounded <= 11 && !CLOUD_SCL.has(rounded);
}

export function keepFieldDate(fieldCloudPct: number, clearPixels: number, limit: number): boolean {
  return clearPixels >= MIN_CLEAR_PIXELS && fieldCloudPct <= limit;
}
