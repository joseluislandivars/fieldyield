import { fromUrl } from "geotiff";
import proj4 from "proj4";
import { cdseConfigured, readCdseSceneStats, searchCdsePlantingScenes, searchCdseScenes, type CdseScene, type SceneGrid } from "@/lib/cdse";
import { TILE_CLOUD_CAP, fieldCloudFromScl, isClearScl, keepFieldDate, tileCloudAllows } from "@/lib/field-cloud";
import { addDays, daysBetween, type SeasonWindow, type YearPlanting } from "@/lib/dates";
import { pointInRing, UserError, type LngLat } from "@/lib/geo";
import { EARTH_SEARCH_SEARCH, isCogHref } from "@/lib/hosts";
import {
  detectPlantingDate,
  FIELD_BUFFER_METERS,
  insetPolygon,
  keepNewestBaseline,
  medianMsavi,
  plantingForYear,
  plantingSearchWindow,
  PLANTING_CLOUD_CAP,
  sceneGeneration,
  type MsaviSample,
  type SceneCache,
  type SceneStats,
} from "@/lib/planting";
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
  scl?: string;
  /** Set when the scene is a Copernicus JP2. Earth Search scenes leave this empty. */
  grid?: SceneGrid;
  sclGrid?: SceneGrid;
};

type PlantingScene = {
  date: string;
  cloud: number;
  red: string;
  nir: string;
  scl?: string;
  offset: number;
  grid?: SceneGrid;
  sclGrid?: SceneGrid;
  baseline: number;
  processed: string;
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

export type SeasonProgress = (update: { year: number; stage: "planting-search" | "planting-estimate" | "scenes" }) => void;

export async function fetchSeasonObservations(
  window: SeasonWindow,
  ring: LngLat[],
  cloudPercent: number,
  cache?: SceneCache,
  onProgress?: SeasonProgress,
): Promise<SeasonFetch> {
  const useCdse = cdseConfigured();
  try {
    const scenes = await searchScenes(window, ring, useCdse);
    if (scenes.length === 0) {
      return { observations: [], upstreamError: false, note: null };
    }
    const chosen = thin(scenes, MAX_DATES);
    const reads = await pool(chosen, 4, async (scene) => {
      try {
        const zonal = await withTimeout(readYieldNdvi(scene, ring, cloudPercent, cache), scene.grid ? 45_000 : SCENE_TIMEOUT_MS);
        if (zonal === "cloudy" || !zonal) return zonal === "cloudy" ? "cloudy" : null;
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
      if (read === "cloudy" || !read) {
        if (read !== "cloudy") failures += 1;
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
    if (useCdse && observations.length === 0 && failures > 0 && failures === chosen.length) {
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
  } finally {
    onProgress?.({ year: window.year, stage: "scenes" });
  }
}

export async function resolvePlantingDates(
  years: number[],
  enteredDate: string,
  ring: LngLat[],
  cache: SceneCache,
  onProgress?: SeasonProgress,
): Promise<YearPlanting[]> {
  const buffer = insetPolygon(ring, FIELD_BUFFER_METERS) ?? ring;
  const enteredYear = Number(enteredDate.slice(0, 4));
  const plantings: YearPlanting[] = [];
  for (const year of years) {
    if (year === enteredYear) {
      plantings.push({ year, date: enteredDate, source: "entered" });
      continue;
    }
    try {
      plantings.push(plantingForYear(year, enteredDate, await detectYear(year, ring, buffer, cache, onProgress)));
    } catch (error) {
      if (error instanceof UserError) throw error;
      plantings.push(plantingForYear(year, enteredDate, null));
    }
  }
  return plantings;
}

async function detectYear(
  year: number,
  ring: LngLat[],
  buffer: LngLat[],
  cache: SceneCache,
  onProgress?: SeasonProgress,
): Promise<string | null> {
  let searched = false;
  let estimated = false;
  try {
    const scenes = await searchPlantingScenes(year, ring);
    searched = true;
    onProgress?.({ year, stage: "planting-search" });
    const reads = await pool(scenes, 4, async (scene) => {
      try {
        const stats = await withTimeout(readPlantingStats(scene, ring, buffer, cache), scene.grid ? 45_000 : SCENE_TIMEOUT_MS);
        if (!stats?.msavi) return null;
        return { date: scene.date, msavi2: stats.msavi.median };
      } catch (error) {
        if (error instanceof UserError) throw error;
        return null;
      }
    });
    const samples = reads.filter((row): row is MsaviSample => row != null);
    const date = detectPlantingDate(year, samples);
    estimated = true;
    onProgress?.({ year, stage: "planting-estimate" });
    return date;
  } finally {
    if (!searched) onProgress?.({ year, stage: "planting-search" });
    if (!estimated) onProgress?.({ year, stage: "planting-estimate" });
  }
}

async function searchPlantingScenes(year: number, ring: LngLat[]): Promise<PlantingScene[]> {
  const span = plantingSearchWindow(year);
  if (!span) return [];
  if (cdseConfigured()) {
    const scenes = await searchCdsePlantingScenes(span, ring, PLANTING_CLOUD_CAP);
    return scenes.map((scene) => ({ ...scene, baseline: 0, processed: "" }));
  }
  const [collection1, legacy] = await Promise.all([
    searchEarthPlanting("sentinel-2-c1-l2a", span, ring).catch(() => null),
    searchEarthPlanting("sentinel-2-l2a", span, ring).catch(() => null),
  ]);
  if (!collection1 && !legacy) throw new Error("stac");
  return keepNewestBaseline([...(legacy ?? []), ...(collection1 ?? [])]);
}

async function searchEarthPlanting(
  collection: SceneCollection,
  span: { start: string; end: string },
  ring: LngLat[],
): Promise<PlantingScene[]> {
  const body = {
    collections: [collection],
    intersects: { type: "Polygon", coordinates: [ring] },
    datetime: `${span.start}T00:00:00Z/${span.end}T23:59:59Z`,
    query: { "eo:cloud_cover": { lte: PLANTING_CLOUD_CAP } },
    limit: 100,
    fields: {
      include: [
        "id",
        "properties.datetime",
        "properties.eo:cloud_cover",
        "properties.s2:processing_baseline",
        "assets.red.href",
        "assets.nir.href",
        "assets.scl.href",
        "assets.red.raster:bands",
      ],
    },
  };
  const features = await earthPages(body);
  const scenes: PlantingScene[] = [];
  for (const feature of features) {
    const date = feature.properties?.datetime?.slice(0, 10) ?? "";
    const cloud = feature.properties?.["eo:cloud_cover"];
    const red = feature.assets?.red?.href;
    const nir = feature.assets?.nir?.href;
    const scl = feature.assets?.scl?.href;
    const stacOffset = feature.assets?.red?.["raster:bands"]?.[0]?.offset;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof cloud !== "number" || cloud > PLANTING_CLOUD_CAP) continue;
    if (!red || !nir || !scl || !isCogHref(red) || !isCogHref(nir) || !isCogHref(scl)) continue;
    const generation = sceneGeneration(feature.id ?? "", feature.properties?.["s2:processing_baseline"]);
    scenes.push({
      date,
      cloud,
      red,
      nir,
      scl,
      offset: reflectanceOffset(collection, typeof stacOffset === "number" ? stacOffset : null),
      baseline: generation.baseline,
      processed: generation.processed,
    });
  }
  return scenes;
}

type EarthFeature = {
  id?: string;
  properties?: { datetime?: string; "eo:cloud_cover"?: number; "s2:processing_baseline"?: number | string };
  assets?: {
    red?: { href?: string; "raster:bands"?: { offset?: number }[] };
    nir?: { href?: string };
    scl?: { href?: string };
  };
};

async function earthPages(body: unknown): Promise<EarthFeature[]> {
  const features: EarthFeature[] = [];
  let url: string | null = EARTH_SEARCH_SEARCH;
  let payload: string | null = JSON.stringify(body);
  for (let page = 0; page < 4 && url; page += 1) {
    if (!isEarthSearch(url)) throw new Error("stac");
    const response = await fetch(url, {
      method: payload ? "POST" : "GET",
      headers: payload ? { "content-type": "application/json", accept: "application/geo+json" } : { accept: "application/geo+json" },
      body: payload ?? undefined,
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error("stac");
    const parsed = (await response.json()) as { features?: EarthFeature[]; links?: { rel?: string; href?: string }[] };
    features.push(...(parsed.features ?? []));
    const next = parsed.links?.find((link) => link.rel === "next" && link.href && isEarthSearch(link.href))?.href ?? null;
    url = next;
    payload = null;
    if ((parsed.features?.length ?? 0) < 100) break;
  }
  return features;
}

function isEarthSearch(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "earth-search.aws.element84.com" && !url.username && !url.password;
  } catch {
    return false;
  }
}

async function readPlantingStats(scene: PlantingScene, ring: LngLat[], buffer: LngLat[], cache: SceneCache): Promise<SceneStats | null> {
  return cachedStats(scene.red, cache, () => (
    scene.grid
      ? readCdseSceneStats(scene as CdseScene, ring, buffer)
      : readEarthStats(scene.red, scene.nir, scene.scl ?? null, ring, buffer, scene.offset)
  ));
}

async function readYieldNdvi(
  scene: Scene,
  ring: LngLat[],
  cloudPercent: number,
  cache?: SceneCache,
): Promise<{ mean: number; pixels: number } | "cloudy" | null> {
  const stats = await cachedStats(scene.red, cache, () => (
    scene.grid
      ? readCdseSceneStats({ ...scene, grid: scene.grid }, ring, null)
      : readEarthStats(scene.red, scene.nir, scene.scl ?? null, ring, null, scene.offset)
  ));
  if (!stats?.ndvi || stats.fieldCloudPct == null) return stats ? "cloudy" : null;
  if (!keepFieldDate(stats.fieldCloudPct, stats.ndvi.pixels, cloudPercent)) return "cloudy";
  return stats.ndvi;
}

async function cachedStats(key: string, cache: SceneCache | undefined, load: () => Promise<SceneStats | null>): Promise<SceneStats | null> {
  if (!cache) return load();
  const existing = cache.get(key);
  if (existing) return existing;
  const pending = load().then(
    (value) => value,
    (error: unknown) => {
      cache.delete(key);
      throw error;
    },
  );
  cache.set(key, pending);
  return pending;
}

async function searchScenes(window: SeasonWindow, ring: LngLat[], useCdse: boolean): Promise<Scene[]> {
  if (useCdse) return searchCdseScenes(window, ring);
  const [collection1, legacy] = await Promise.all([
    searchCollection("sentinel-2-c1-l2a", window, ring).catch(() => null),
    searchCollection("sentinel-2-l2a", window, ring).catch(() => null),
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
): Promise<Scene[]> {
  const body = {
    collections: [collection],
    intersects: { type: "Polygon", coordinates: [ring] },
    datetime: `${window.start}T00:00:00Z/${addDays(window.end, 0)}T23:59:59Z`,
    query: { "eo:cloud_cover": { lte: TILE_CLOUD_CAP } },
    limit: 100,
    fields: {
      include: [
        "id",
        "properties.datetime",
        "properties.eo:cloud_cover",
        "assets.red.href",
        "assets.nir.href",
        "assets.scl.href",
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
        scl?: { href?: string };
      };
    }[];
  };
  const byDate = new Map<string, Scene>();
  for (const feature of payload.features ?? []) {
    const date = feature.properties?.datetime?.slice(0, 10) ?? "";
    const cloud = feature.properties?.["eo:cloud_cover"];
    const red = feature.assets?.red?.href;
    const nir = feature.assets?.nir?.href;
    const scl = feature.assets?.scl?.href;
    const stacOffset = feature.assets?.red?.["raster:bands"]?.[0]?.offset;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !tileCloudAllows(typeof cloud === "number" ? cloud : null)) continue;
    if (!red || !nir || !scl || !isCogHref(red) || !isCogHref(nir) || !isCogHref(scl)) continue;
    const tileCloud = typeof cloud === "number" ? cloud : TILE_CLOUD_CAP;
    const existing = byDate.get(date);
    if (!existing || tileCloud < existing.cloud) {
      byDate.set(date, {
        date,
        cloud: tileCloud,
        red,
        nir,
        scl,
        offset: reflectanceOffset(collection, typeof stacOffset === "number" ? stacOffset : null),
      });
    }
  }
  return [...byDate.values()];
}

async function readEarthStats(
  redHref: string,
  nirHref: string,
  sclHref: string | null,
  ring: LngLat[],
  buffer: LngLat[] | null,
  offset: number,
): Promise<SceneStats | null> {
  if (!isCogHref(redHref) || !isCogHref(nirHref)) return null;
  if (sclHref && !isCogHref(sclHref)) return null;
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
  const projectedBuffer = buffer ? projectRing(buffer, epsg) : null;
  let sclSamples: ArrayLike<number> | null = null;
  let sclFrame: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number } | null = null;
  if (sclHref) {
    const sclImage = await openImage(sclHref);
    const sclBox = sclImage.getBoundingBox();
    const sclWidth = sclImage.getWidth();
    const sclHeight = sclImage.getHeight();
    const sclCols = projected.map((point) => ((point[0] - sclBox[0]) / (sclBox[2] - sclBox[0])) * sclWidth);
    const sclRows = projected.map((point) => ((sclBox[3] - point[1]) / (sclBox[3] - sclBox[1])) * sclHeight);
    const sclLeft = clamp(Math.floor(Math.min(...sclCols)), 0, sclWidth - 1);
    const sclRight = clamp(Math.ceil(Math.max(...sclCols)), sclLeft + 1, sclWidth);
    const sclTop = clamp(Math.floor(Math.min(...sclRows)), 0, sclHeight - 1);
    const sclBottom = clamp(Math.ceil(Math.max(...sclRows)), sclTop + 1, sclHeight);
    const sclNativeW = sclRight - sclLeft;
    const sclNativeH = sclBottom - sclTop;
    const sclScale = Math.min(1, 48 / Math.max(sclNativeW, sclNativeH));
    sclSamples = await readWindow(
      sclImage,
      sclLeft,
      sclTop,
      sclRight,
      sclBottom,
      Math.max(1, Math.round(sclNativeW * sclScale)),
      Math.max(1, Math.round(sclNativeH * sclScale)),
      "nearest",
    );
    sclFrame = {
      minX: sclBox[0] + (sclLeft / sclWidth) * (sclBox[2] - sclBox[0]),
      maxX: sclBox[0] + (sclRight / sclWidth) * (sclBox[2] - sclBox[0]),
      maxY: sclBox[3] - (sclTop / sclHeight) * (sclBox[3] - sclBox[1]),
      minY: sclBox[3] - (sclBottom / sclHeight) * (sclBox[3] - sclBox[1]),
      width: Math.max(1, Math.round(sclNativeW * sclScale)),
      height: Math.max(1, Math.round(sclNativeH * sclScale)),
    };
  }
  let sum = 0;
  let pixels = 0;
  const sclCodes: number[] = [];
  const redInside: number[] = [];
  const nirInside: number[] = [];
  const sclInside: number[] = [];
  for (let row = 0; row < outH; row += 1) {
    for (let col = 0; col < outW; col += 1) {
      const index = row * outW + col;
      const redDn = Number(redRaster[index]);
      const nirDn = Number(nirRaster[index]);
      const srcCol = left + ((col + 0.5) / outW) * (right - left);
      const srcRow = top + ((row + 0.5) / outH) * (bottom - top);
      const x = minX + (srcCol / width) * (maxX - minX);
      const y = maxY - (srcRow / height) * (maxY - minY);
      const inField = pointInRing(x, y, projected);
      const sclValue = sclSamples && sclFrame && inField ? sampleScl(sclSamples, sclFrame, x, y) : null;
      if (sclValue != null) sclCodes.push(sclValue);
      if (projectedBuffer && sclValue != null && pointInRing(x, y, projectedBuffer)) {
        redInside.push(redDn);
        nirInside.push(nirDn);
        sclInside.push(sclValue);
      }
      if (sclValue != null && !isClearScl(sclValue)) continue;
      if (!Number.isFinite(redDn) || !Number.isFinite(nirDn) || redDn === 0 || nirDn === 0) continue;
      const red = redDn * SCALE + offset;
      const nir = nirDn * SCALE + offset;
      const denom = nir + red;
      if (!Number.isFinite(denom) || denom === 0) continue;
      const ndvi = (nir - red) / denom;
      if (!Number.isFinite(ndvi) || ndvi < -1 || ndvi > 1) continue;
      if (!inField) continue;
      sum += ndvi;
      pixels += 1;
    }
  }
  const cloud = sclSamples ? fieldCloudFromScl(sclCodes) : null;
  const ndvi = pixels < 3 ? null : { mean: sum / pixels, pixels };
  const msavi = projectedBuffer && sclSamples ? medianMsavi(redInside, nirInside, sclInside, offset) : null;
  return { ndvi, msavi, fieldCloudPct: cloud?.fieldCloudPct ?? null };
}

function sampleScl(
  samples: ArrayLike<number>,
  frame: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number },
  x: number,
  y: number,
): number {
  const sclCol = Math.round((((x - frame.minX) / (frame.maxX - frame.minX)) * frame.width) - 0.5);
  const sclRow = Math.round((((frame.maxY - y) / (frame.maxY - frame.minY)) * frame.height) - 0.5);
  if (sclCol < 0 || sclRow < 0 || sclCol >= frame.width || sclRow >= frame.height) return 0;
  return Number(samples[sclRow * frame.width + sclCol]);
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
  resampleMethod: "bilinear" | "nearest" = "bilinear",
): Promise<ArrayLike<number>> {
  const raster = await image.readRasters({
    window: [left, top, right, bottom],
    width,
    height,
    samples: [0],
    interleave: true,
    fillValue: 0,
    resampleMethod,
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
