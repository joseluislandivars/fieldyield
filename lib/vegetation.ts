/** Vegetation indexes from Sentinel-2 surface reflectance. NDVI is the default. */

export const VEGETATION_INDEXES = ["canopeo", "exg", "gndvi", "ndvi"] as const;

export type VegetationIndex = (typeof VEGETATION_INDEXES)[number];

export type VegetationBand = "blue" | "green" | "red" | "nir";

export const DEFAULT_VEGETATION_INDEX: VegetationIndex = "ndvi";

export const VEGETATION_INDEX_LABELS: Record<VegetationIndex, string> = {
  canopeo: "Canopeo",
  exg: "ExG",
  gndvi: "GNDVI",
  ndvi: "NDVI",
};

const REFLECTANCE_SCALE = 0.0001;

export type PixelReflectance = {
  scl: number | null;
  blue: number | null;
  green: number | null;
  red: number | null;
  nir: number | null;
};

/** One choice at a time. Choosing an index replaces the previous one. */
export function chooseVegetationIndex(_current: VegetationIndex, next: VegetationIndex): VegetationIndex {
  return next;
}

export function parseVegetationIndex(value: unknown): VegetationIndex | null {
  if (value == null || value === "") return DEFAULT_VEGETATION_INDEX;
  if (typeof value === "string" && (VEGETATION_INDEXES as readonly string[]).includes(value)) return value as VegetationIndex;
  return null;
}

export function vegetationIndexLabel(index: VegetationIndex): string {
  return VEGETATION_INDEX_LABELS[index];
}

/** 10 m bands the index formula reads. SCL is always read in addition when the scene has it. */
export function bandsForIndex(index: VegetationIndex): VegetationBand[] {
  if (index === "canopeo" || index === "exg") return ["blue", "green", "red"];
  if (index === "gndvi") return ["green", "nir"];
  return ["red", "nir"];
}

/** Canopeo, GNDVI, and NDVI stay inside 0 to 1. ExG stays at or above 0. */
export function vegetationClamp(index: VegetationIndex): "unit" | "nonnegative" {
  return index === "exg" ? "nonnegative" : "unit";
}

export function vegetationPngSlug(index: VegetationIndex): string {
  return index;
}

/** Digital number × 0.0001, plus the collection offset once. A zero DN is empty. */
export function reflectanceFromDigitalNumber(digitalNumber: number, offset: number): number | null {
  if (!Number.isFinite(digitalNumber) || digitalNumber === 0 || !Number.isFinite(offset)) return null;
  const value = digitalNumber * REFLECTANCE_SCALE + offset;
  return Number.isFinite(value) ? value : null;
}

export function canopeoPixel(red: number, green: number, blue: number): number {
  const rs = srgb(red);
  const gs = srgb(green);
  const bs = srgb(blue);
  if (gs > 0 && rs / gs < 1 && bs / gs < 1 && 2 * gs - rs - bs > 10 / 255) return 1;
  return 0;
}

export function exgPixel(red: number, green: number, blue: number): number | null {
  const value = 2 * green - red - blue;
  return Number.isFinite(value) ? value : null;
}

export function gndviPixel(nir: number, green: number): number | null {
  const denom = nir + green;
  if (!Number.isFinite(nir) || !Number.isFinite(green) || !Number.isFinite(denom) || denom === 0) return null;
  const value = (nir - green) / denom;
  return Number.isFinite(value) ? value : null;
}

export function ndviPixel(nir: number, red: number): number | null {
  const denom = nir + red;
  if (!Number.isFinite(nir) || !Number.isFinite(red) || !Number.isFinite(denom) || denom === 0) return null;
  const value = (nir - red) / denom;
  if (!Number.isFinite(value) || value < -1 || value > 1) return null;
  return value;
}

export function indexAtPixel(index: VegetationIndex, pixel: PixelReflectance): number | null {
  if (index === "canopeo") {
    if (pixel.red == null || pixel.green == null || pixel.blue == null) return null;
    return canopeoPixel(pixel.red, pixel.green, pixel.blue);
  }
  if (index === "exg") {
    if (pixel.red == null || pixel.green == null || pixel.blue == null) return null;
    return exgPixel(pixel.red, pixel.green, pixel.blue);
  }
  if (index === "gndvi") {
    if (pixel.nir == null || pixel.green == null) return null;
    return gndviPixel(pixel.nir, pixel.green);
  }
  if (pixel.nir == null || pixel.red == null) return null;
  return ndviPixel(pixel.nir, pixel.red);
}

export function meanIndex(values: readonly (number | null)[]): number | null {
  const kept = values.filter((value): value is number => value != null && Number.isFinite(value));
  if (kept.length === 0) return null;
  return kept.reduce((sum, value) => sum + value, 0) / kept.length;
}

function srgb(value: number): number {
  const scaled = value / 0.3;
  const clamped = scaled < 0 ? 0 : scaled > 1 ? 1 : scaled;
  return clamped ** (1 / 2.2);
}
