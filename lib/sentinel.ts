import { fromUrl } from "geotiff";
import proj4 from "proj4";
import { cdseConfigured, readCdseWindow, searchCdseScenes, type SceneGrid } from "@/lib/cdse";
import { addDays, daysBetween, type SeasonWindow } from "@/lib/dates";
import { pointInRing, UserError, type LngLat } from "@/lib/geo";
import { EARTH_SEARCH_SEARCH, isCogHref } from "@/lib/hosts";
import type { Observation } from "@/lib/yield";

const SCALE = 0.0001;
const MAX_DATES = 10;
const SCENE_TIMEOUT_MS = 25_000;

type SceneCollection = "sentinel-2-c1-l2a" | "sentinel-2-l2a";

type Scene = {
  date: string;
  cloud: number;
  red: string;
  nir: string;
  /** Added to DN × 0.0001. Collection 1 needs −0.1. The older COGs already removed it. */
  offset: number;
  /** Set when the scene is a Copernicus JP2. Earth Search scenes leave this empty. */
  grid?: SceneGrid;
};

/**
 * Collection-1 digital numbers still include the −0.1 reflectance offset.
 * Earth Search `sentinel-2-l2a` COGs store offset-removed reflectance × 10,000
 * even when `raster:bands` still says −0.1. Applying −0.1 again turns bare-soil
 * NDVI of about 0.21 into a value near 0.7–0.9.
 */
export function reflectanceOffset(collection: SceneCollection, stacOffset: number | null): number {
  if (collection === "sentinel-2-c1-l2a") return -0.1;
  if (stacOffset === 0) return 0;
  return 0;
}

export type SeasonFetch = {
  observations: Observation[];
  upstreamError: boolean;
  note: string | null;
};

export async function fetchSeasonObservations(
  window: SeasonWindow,
  ring: LngLat[],
  cloudPercent: number,
): Promise<SeasonFetch> {
  const useCdse = cdseConfigured();
  try {
    const scenes = await searchScenes(window, ring, cloudPercent, useCdse);
    if (scenes.length === 0) {
      return { observations: [], upstreamError: false, note: null };
    }
    const chosen = thin(scenes, MAX_DATES);
    const reads = await pool(chosen, 4, async (scene) => {
      try {
        const zonal = await withTimeout(
          scene.grid ? readCdseWindow({ ...scene, grid: scene.grid }, ring) : zonalMeanNdvi(scene.red, scene.nir, ring, scene.offset),
          scene.grid ? 45_000 : SCENE_TIMEOUT_MS,
        );
        if (!zonal) return null;
        const day = daysBetween(window.start, scene.date);
        if (day < 0 || day > daysBetween(window.start, window.end)) return null;
        return { day, ndvi: zonal.mean, pixels: zonal.pixels };
      } catch (error) {
        if (error instanceof UserError) throw error;
        return null;
      }
    });
    const byDay = new Map<number, { sum: number; pixels: number }>();
    let failures = 0;
    for (const read of reads) {
      if (!read) {
        failures += 1;
        continue;
      }
      const current = byDay.get(read.day) ?? { sum: 0, pixels: 0 };
      current.sum += read.ndvi * read.pixels;
      current.pixels += read.pixels;
      byDay.set(read.day, current);
    }
    const observations = [...byDay.entries()]
      .filter(([, value]) => value.pixels > 0)
      .map(([day, value]) => ({ day, ndvi: value.sum / value.pixels }))
      .sort((a, b) => a.day - b.day);
    if (useCdse && observations.length === 0) {
      throw new UserError("Copernicus scenes were found, but the field pixels could not be read.");
    }
    return {
      observations,
      upstreamError: observations.length === 0 && failures === chosen.length,
      note: failures > 0 ? `${failures} clear dates could not be read and were skipped.` : null,
    };
  } catch (error) {
    if (error instanceof UserError) throw error;
    return { observations: [], upstreamError: true, note: "The satellite catalog did not respond." };
  }
}

async function searchScenes(window: SeasonWindow, ring: LngLat[], cloudPercent: number, useCdse: boolean): Promise<Scene[]> {
  if (useCdse) return searchCdseScenes(window, ring, cloudPercent);
  const [collection1, legacy] = await Promise.all([
    searchCollection("sentinel-2-c1-l2a", window, ring, cloudPercent).catch(() => null),
    searchCollection("sentinel-2-l2a", window, ring, cloudPercent).catch(() => null),
  ]);
  if (!collection1 && !legacy) throw new Error("stac");
  const byDate = new Map<string, Scene>();
  for (const scene of legacy ?? []) byDate.set(scene.date, scene);
  for (const scene of collection1 ?? []) byDate.set(scene.date, scene);
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

async function searchCollection(
  collection: SceneCollection,
  window: SeasonWindow,
  ring: LngLat[],
  cloudPercent: number,
): Promise<Scene[]> {
  const body = {
    collections: [collection],
    intersects: { type: "Polygon", coordinates: [ring] },
    datetime: `${window.start}T00:00:00Z/${addDays(window.end, 0)}T23:59:59Z`,
    query: { "eo:cloud_cover": { lte: cloudPercent } },
    limit: 100,
    fields: {
      include: [
        "id",
        "properties.datetime",
        "properties.eo:cloud_cover",
        "assets.red.href",
        "assets.nir.href",
        "assets.red.raster:bands",
      ],
    },
  };
  const response = await fetch(EARTH_SEARCH_SEARCH, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/geo+json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("stac");
  const payload = (await response.json()) as {
    features?: {
      properties?: { datetime?: string; "eo:cloud_cover"?: number };
      assets?: {
        red?: { href?: string; "raster:bands"?: { offset?: number }[] };
        nir?: { href?: string };
      };
    }[];
  };
  const byDate = new Map<string, Scene>();
  for (const feature of payload.features ?? []) {
    const date = feature.properties?.datetime?.slice(0, 10) ?? "";
    const cloud = feature.properties?.["eo:cloud_cover"];
    const red = feature.assets?.red?.href;
    const nir = feature.assets?.nir?.href;
    const stacOffset = feature.assets?.red?.["raster:bands"]?.[0]?.offset;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof cloud !== "number" || cloud > cloudPercent) continue;
    if (!red || !nir || !isCogHref(red) || !isCogHref(nir)) continue;
    const existing = byDate.get(date);
    if (!existing || cloud < existing.cloud) {
      byDate.set(date, {
        date,
        cloud,
        red,
        nir,
        offset: reflectanceOffset(collection, typeof stacOffset === "number" ? stacOffset : null),
      });
    }
  }
  return [...byDate.values()];
}

async function zonalMeanNdvi(
  redHref: string,
  nirHref: string,
  ring: LngLat[],
  offset: number,
): Promise<{ mean: number; pixels: number } | null> {
  if (!isCogHref(redHref) || !isCogHref(nirHref)) return null;
  const [redImage, nirImage] = await Promise.all([openImage(redHref), openImage(nirHref)]);
  const width = redImage.getWidth();
  const height = redImage.getHeight();
  if (width !== nirImage.getWidth() || height !== nirImage.getHeight() || width < 2 || height < 2) return null;
  const bbox = redImage.getBoundingBox();
  const [minX, minY, maxX, maxY] = bbox;
  const epsg = epsgOf(redImage.getGeoKeys() as { ProjectedCSTypeGeoKey?: number; GeographicTypeGeoKey?: number });
  const projected = projectRing(ring, epsg);
  if (!overlaps(projected, minX, minY, maxX, maxY)) return null;
  const cols = projected.map((point) => ((point[0] - minX) / (maxX - minX)) * width);
  const rows = projected.map((point) => ((maxY - point[1]) / (maxY - minY)) * height);
  let left = clamp(Math.floor(Math.min(...cols)), 0, width - 1);
  let right = clamp(Math.ceil(Math.max(...cols)), left + 1, width);
  let top = clamp(Math.floor(Math.min(...rows)), 0, height - 1);
  let bottom = clamp(Math.ceil(Math.max(...rows)), top + 1, height);
  const nativeW = right - left;
  const nativeH = bottom - top;
  const scale = Math.min(1, 48 / Math.max(nativeW, nativeH));
  const outW = Math.max(1, Math.round(nativeW * scale));
  const outH = Math.max(1, Math.round(nativeH * scale));
  const [redRaster, nirRaster] = await Promise.all([
    readWindow(redImage, left, top, right, bottom, outW, outH),
    readWindow(nirImage, left, top, right, bottom, outW, outH),
  ]);
  let sum = 0;
  let pixels = 0;
  for (let row = 0; row < outH; row += 1) {
    for (let col = 0; col < outW; col += 1) {
      const index = row * outW + col;
      const redDn = Number(redRaster[index]);
      const nirDn = Number(nirRaster[index]);
      if (!Number.isFinite(redDn) || !Number.isFinite(nirDn) || redDn === 0 || nirDn === 0) continue;
      const red = redDn * SCALE + offset;
      const nir = nirDn * SCALE + offset;
      const denom = nir + red;
      if (!Number.isFinite(denom) || denom === 0) continue;
      const ndvi = (nir - red) / denom;
      if (!Number.isFinite(ndvi) || ndvi < -1 || ndvi > 1) continue;
      const srcCol = left + ((col + 0.5) / outW) * (right - left);
      const srcRow = top + ((row + 0.5) / outH) * (bottom - top);
      const x = minX + (srcCol / width) * (maxX - minX);
      const y = maxY - (srcRow / height) * (maxY - minY);
      if (!pointInRing(x, y, projected)) continue;
      sum += ndvi;
      pixels += 1;
    }
  }
  if (pixels < 3) return null;
  return { mean: sum / pixels, pixels };
}

async function openImage(href: string) {
  const tiff = await fromUrl(href);
  return tiff.getImage();
}

async function readWindow(
  image: Awaited<ReturnType<typeof openImage>>,
  left: number,
  top: number,
  right: number,
  bottom: number,
  width: number,
  height: number,
): Promise<ArrayLike<number>> {
  const raster = await image.readRasters({
    window: [left, top, right, bottom],
    width,
    height,
    samples: [0],
    interleave: true,
    fillValue: 0,
    resampleMethod: "bilinear",
  });
  const values = Array.isArray(raster) ? raster[0] : raster;
  if (!values) throw new Error("empty raster");
  return values as ArrayLike<number>;
}

function projectRing(ring: LngLat[], epsg: number): LngLat[] {
  if (epsg === 4326) return ring;
  const key = `EPSG:${epsg}`;
  const def = utmDef(epsg);
  if (!def) throw new Error("crs");
  proj4.defs(key, def);
  return ring.map((point) => {
    const projected = proj4("EPSG:4326", key, point);
    return [projected[0], projected[1]];
  });
}

function utmDef(epsg: number): string | null {
  if (epsg >= 32601 && epsg <= 32660) return `+proj=utm +zone=${epsg - 32600} +datum=WGS84 +units=m +no_defs`;
  if (epsg >= 32701 && epsg <= 32760) return `+proj=utm +zone=${epsg - 32700} +south +datum=WGS84 +units=m +no_defs`;
  return null;
}

function epsgOf(keys: { ProjectedCSTypeGeoKey?: number; GeographicTypeGeoKey?: number }): number {
  const projected = keys.ProjectedCSTypeGeoKey;
  if (projected && projected > 0) return projected;
  const geographic = keys.GeographicTypeGeoKey;
  if (geographic && geographic > 0) return geographic;
  throw new Error("crs");
}

function overlaps(ring: LngLat[], minX: number, minY: number, maxX: number, maxY: number): boolean {
  const xs = ring.map((point) => point[0]);
  const ys = ring.map((point) => point[1]);
  return Math.max(...xs) >= minX && Math.min(...xs) <= maxX && Math.max(...ys) >= minY && Math.min(...ys) <= maxY;
}

function thin<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const chosen: T[] = [];
  for (let index = 0; index < max; index += 1) {
    const at = Math.round((index * (items.length - 1)) / (max - 1));
    const item = items[at];
    if (item && !chosen.includes(item)) chosen.push(item);
  }
  return chosen;
}

async function pool<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await task(items[index] as T);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
