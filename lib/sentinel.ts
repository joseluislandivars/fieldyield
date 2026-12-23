import { readScene, prioritizeScenes, providerRead, satelliteMetrics, satelliteSignal } from "@/lib/satellite-budget";
import { fromUrl } from "geotiff";
import proj4 from "proj4";
import { cdseConfigured, readCdseFieldSamples, readCdseSceneStats, safeCdseDiagnostic, searchCdsePlantingScenes, searchCdseScenes, type CdseScene, type SceneGrid } from "@/lib/cdse";
import { addDays, daysBetween, isIsoDate, type SeasonWindow, type YearPlanting } from "@/lib/dates";
import { pointInRing, UserError, type LngLat } from "@/lib/geo";
import { fieldFitsHlsPixel, hlsConfigured, hlsPlantingSamples, hlsSeasonSamples, mergePreferSentinel, plantingNeedsHls, seasonNeedsHls } from "@/lib/hls";
import { EARTH_SEARCH_SEARCH, isCogHref } from "@/lib/hosts";
import {
  detectPlanting,
  detectPlantingDate,
  FIELD_BUFFER_METERS,
  insetPolygon,
  keepNewestBaseline,
  medianMsavi,
  plantingsFromDetections,
  withEnteredTargetDate,
  plantingSearchWindow,
  PLANTING_CLOUD_CAP,
  sceneGeneration,
  type MsaviSample,
  type SceneCache,
  type SceneStats,
} from "@/lib/planting";
import {
  DEFAULT_VEGETATION_INDEX,
  bandsForIndex,
  coarseBandsForIndex,
  indexAtPixel,
  reflectanceFromDigitalNumber,
  type VegetationBand,
  type VegetationIndex,
} from "@/lib/vegetation";
import type { Observation } from "@/lib/yield";

const SCALE = 0.0001;
const SCENE_CONCURRENCY = 6;
const PLANTING_YEAR_CONCURRENCY = 2;
/** Earth Search COG window reads. */
export const EARTH_SCENE_TIMEOUT_MS = 25_000;
/** Copernicus .jp2 fetch and decode for one scene, including several band reads. */
export const COPERNICUS_SCENE_TIMEOUT_MS = 30_000;
const FIELD_SAMPLE_LONG_SIDE = 400;
const CLEAR_SCL = new Set([2, 4, 5, 6, 7]);

type SceneCollection = "sentinel-2-c1-l2a" | "sentinel-2-l2a";
type YieldCollection = SceneCollection | "cdse";

type Scene = {
  date: string;
  cloud: number;
  collection: YieldCollection;
  red: string;
  nir: string;
  blue?: string;
  green?: string;
  rededge1?: string;
  rededge2?: string;
  scl?: string;
  /** Added to DN × 0.0001. Collection 1 needs −0.1. The older COGs already removed it. */
  offset: number;
  /** Set when the scene is a Copernicus JP2. Earth Search scenes leave this empty. */
  grid?: SceneGrid;
  sclGrid?: SceneGrid;
};

export type FieldSample = { scl: number | null; ndvi: number | null };

export type FieldSummary = {
  keep: boolean;
  fieldCloudPercent: number;
  clearPixels: number;
  maskedPixels: number;
  totalPixels: number;
  meanNdvi: number | null;
  ndviPixels: number;
};

export type YieldSceneRank = {
  collection: YieldCollection;
  fieldCloudPercent: number;
  tileCloudPercent: number;
};

type RasterFrame = { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number };

/** Tile search stays at least 80 percent so a clear field in a cloudy tile is still read. */
export function tileCloudCap(cloudPercent: number): number {
  return Math.max(cloudPercent, 80);
}

/** 20 m SCL pixel that contains this 10 m pixel center. */
export function sclPixelIndex(x: number, y: number, frame: RasterFrame): { col: number; row: number } {
  const col = Math.floor(((x - frame.minX) / (frame.maxX - frame.minX)) * frame.width);
  const row = Math.floor(((frame.maxY - y) / (frame.maxY - frame.minY)) * frame.height);
  return { col, row };
}

/**
 * Field cloud is masked pixels over every pixel in the field.
 * Masked SCL is 0, 1, 3, 8, 9, 10, and 11. Clear SCL is 2, 4, 5, 6, and 7.
 * NDVI averages clear pixels only. No SCL asset falls back to the tile cloud cover.
 */
export function summarizeFieldSamples(
  samples: readonly FieldSample[],
  cloudPercent: number,
  source: { hasScl: boolean; tileCloudPercent: number },
): FieldSummary {
  if (!source.hasScl) {
    const values = samples.map((sample) => sample.ndvi).filter((value): value is number => value != null && Number.isFinite(value));
    const meanNdvi = values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    return {
      keep: source.tileCloudPercent <= cloudPercent && meanNdvi != null,
      fieldCloudPercent: source.tileCloudPercent,
      clearPixels: values.length,
      maskedPixels: 0,
      totalPixels: samples.length,
      meanNdvi,
      ndviPixels: values.length,
    };
  }
  let masked = 0;
  let clear = 0;
  let sum = 0;
  let used = 0;
  for (const sample of samples) {
    const code = sample.scl == null ? Number.NaN : Math.round(sample.scl);
    if (CLEAR_SCL.has(code)) {
      clear += 1;
      if (sample.ndvi != null && Number.isFinite(sample.ndvi)) {
        sum += sample.ndvi;
        used += 1;
      }
    } else {
      masked += 1;
    }
  }
  const total = samples.length;
  const fieldCloudPercent = total > 0 ? (masked / total) * 100 : 100;
  const meanNdvi = used > 0 ? sum / used : null;
  return {
    keep: total > 0 && fieldCloudPercent <= cloudPercent && clear > 0 && meanNdvi != null,
    fieldCloudPercent,
    clearPixels: clear,
    maskedPixels: masked,
    totalPixels: total,
    meanNdvi,
    ndviPixels: used,
  };
}

/** Same-day winner: Collection 1, then lower in-field cloud, then lower tile cloud. */
export function preferYieldScene(candidate: YieldSceneRank, current: YieldSceneRank): boolean {
  const candidateFirst = candidate.collection === "sentinel-2-c1-l2a" ? 0 : 1;
  const currentFirst = current.collection === "sentinel-2-c1-l2a" ? 0 : 1;
  if (candidateFirst !== currentFirst) return candidateFirst < currentFirst;
  if (candidate.fieldCloudPercent !== current.fieldCloudPercent) return candidate.fieldCloudPercent < current.fieldCloudPercent;
  return candidate.tileCloudPercent < current.tileCloudPercent;
}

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

/** Earth Search missed the season when the catalog failed, returned no scenes, or produced no field observations. */
export function earthSearchMissedSeason(input: { searchFailed: boolean; sceneCount: number; observationCount: number }): boolean {
  return input.searchFailed || input.sceneCount === 0 || input.observationCount === 0;
}

/** A planting year is missed when Earth Search fails, returns no scenes, or every scene read fails. */
export function earthSearchMissedPlanting(input: { searchFailed: boolean; sceneCount: number; sampleCount: number }): boolean {
  return input.searchFailed || input.sceneCount === 0 || input.sampleCount === 0;
}

function sceneTimeoutMs(scene: { grid?: SceneGrid }): number {
  return scene.grid ? COPERNICUS_SCENE_TIMEOUT_MS : EARTH_SCENE_TIMEOUT_MS;
}

export type SeasonProgress = (update: { year: number; stage: "planting-search" | "planting-estimate" | "scenes" }) => void;

export async function fetchSeasonObservations(
  window: SeasonWindow,
  ring: LngLat[],
  cloudPercent: number,
  cache?: SceneCache,
  onProgress?: SeasonProgress,
  index: VegetationIndex = DEFAULT_VEGETATION_INDEX,
): Promise<SeasonFetch> {
  try {
    const activity = { year: window.year, phase: "season" as const };
    const empty: SeasonRead = { observations: [], upstreamError: true, note: "The satellite catalog did not respond.", sceneCount: 0, searchFailed: true };
    const earth = await providerRead({ ...activity, provider: "Earth Search" }, 50_000,
      () => readSeasonSource(window, ring, cloudPercent, cache, index, false), empty);
    const missed = earthSearchMissedSeason({
      searchFailed: earth.searchFailed,
      sceneCount: earth.sceneCount,
      observationCount: earth.observations.length,
    });
    const sentinel = !missed || !cdseConfigured()
      ? seasonResult(earth)
      : seasonResult(await providerRead({ ...activity, provider: "Copernicus" }, 35_000,
        () => readSeasonSource(window, ring, cloudPercent, cache, index, true), earth));
    return await fillSeasonGapsWithHls(window, ring, cloudPercent, index, sentinel);
  } catch (error) {
    if (error instanceof UserError) throw error;
    return { observations: [], upstreamError: true, note: "The satellite catalog did not respond." };
  } finally {
    onProgress?.({ year: window.year, stage: "scenes" });
  }
}

/** Add clear 30 m HLSL30 dates only when Sentinel-2 left a long gap or too few clear dates. Never for MTCI. Sentinel-2 wins on shared dates. */
async function fillSeasonGapsWithHls(
  window: SeasonWindow,
  ring: LngLat[],
  cloudPercent: number,
  index: VegetationIndex,
  sentinel: SeasonFetch,
): Promise<SeasonFetch> {
  if (!hlsConfigured() || index === "mtci" || !fieldFitsHlsPixel(ring)) return sentinel;
  const sentinelDates = sentinel.observations.map((row) => addDays(window.start, row.day));
  if (!seasonNeedsHls(sentinelDates, { start: window.start, end: window.end }, index)) return sentinel;
  try {
    const hls = await providerRead({ year: window.year, phase: "season", provider: "NASA HLS" }, 35_000,
      () => hlsSeasonSamples(window, ring, index, cloudPercent, sentinelDates), []);
    if (hls.length === 0) return sentinel;
    const merged = mergePreferSentinel(
      sentinel.observations.map((row) => ({ date: addDays(window.start, row.day), ndvi: row.ndvi })),
      hls.map((row) => ({ date: row.date, ndvi: row.value })),
    );
    const span = daysBetween(window.start, window.end);
    const observations = merged
      .map((row) => ({ day: daysBetween(window.start, row.date), ndvi: row.ndvi }))
      .filter((row) => row.day >= 0 && row.day <= span)
      .sort((a, b) => a.day - b.day);
    const added = observations.length > sentinel.observations.length;
    return {
      observations,
      upstreamError: added ? false : sentinel.upstreamError,
      note: sentinel.note,
    };
  } catch {
    return sentinel;
  }
}

type SeasonRead = SeasonFetch & { searchFailed: boolean; sceneCount: number };

function seasonResult(read: SeasonRead): SeasonFetch {
  return { observations: read.observations, upstreamError: read.upstreamError, note: read.note };
}

async function readSeasonSource(
  window: SeasonWindow,
  ring: LngLat[],
  cloudPercent: number,
  cache: SceneCache | undefined,
  index: VegetationIndex,
  useCdse: boolean,
): Promise<SeasonRead> {
  let scenes: Scene[];
  try {
    scenes = await searchScenes(window, ring, cloudPercent, useCdse, index);
    if (useCdse) scenes = prioritizeScenes(scenes, window);
  } catch (error) {
    if (error instanceof UserError) throw error;
    if (!useCdse) {
      return { observations: [], upstreamError: true, note: "The satellite catalog did not respond.", searchFailed: true, sceneCount: 0 };
    }
    throw error;
  }
  if (scenes.length === 0) {
    return { observations: [], upstreamError: false, note: null, searchFailed: false, sceneCount: 0 };
  }
  const span = daysBetween(window.start, window.end);
  const metrics = satelliteMetrics();
  if (metrics) metrics.scenes = scenes.length;
  const reads = await pool(scenes, SCENE_CONCURRENCY, async (scene) => {
    try {
      const zonal = await readScene(sceneTimeoutMs(scene), () => readYieldNdvi(scene, ring, cloudPercent, cache, index));
      if (!zonal) return { status: "fail" as const, detail: safeCdseDiagnostic({ name: "Error", message: "empty-scene-read" }, "scene-read", "unknown") };
      if (zonal.status !== "ok") return { status: "drop" as const };
      const day = daysBetween(window.start, scene.date);
      if (day < 0 || day > span) return { status: "drop" as const };
      return { status: "ok" as const, day, ndvi: zonal.mean, fieldCloudPercent: zonal.fieldCloudPercent, collection: scene.collection, cloud: scene.cloud };
    } catch (error) {
      if (error instanceof UserError) throw error;
      return { status: "fail" as const, detail: safeCdseDiagnostic(error, "scene-read", "unknown") };
    }
  });
  const byDay = new Map<number, { ndvi: number; fieldCloudPercent: number; collection: YieldCollection; cloud: number }>();
  let failures = 0;
  let failureDetail: string | null = null;
  for (const read of reads) {
    if (read.status === "fail") {
      failures += 1;
      if (!failureDetail && "detail" in read && read.detail) failureDetail = read.detail;
      continue;
    }
    if (read.status !== "ok") continue;
    const current = byDay.get(read.day);
    if (!current || preferYieldScene(
      { collection: read.collection, fieldCloudPercent: read.fieldCloudPercent, tileCloudPercent: read.cloud },
      { collection: current.collection, fieldCloudPercent: current.fieldCloudPercent, tileCloudPercent: current.cloud },
    )) {
      byDay.set(read.day, { ndvi: read.ndvi, fieldCloudPercent: read.fieldCloudPercent, collection: read.collection, cloud: read.cloud });
    }
  }
  const observations = [...byDay.entries()]
    .map(([day, value]) => ({ day, ndvi: value.ndvi }))
    .sort((a, b) => a.day - b.day);
  if (useCdse && observations.length === 0) {
    const detail = failureDetail ? ` ${failureDetail}` : "";
    throw new UserError(`Copernicus scenes were found, but the field pixels could not be read.${detail}`);
  }
  return {
    observations,
    upstreamError: observations.length === 0 && failures === scenes.length,
    note: failures > 0 ? `${failures} clear dates could not be read and were skipped.` : null,
    searchFailed: false,
    sceneCount: scenes.length,
  };
}

export async function resolvePlantingDates(
  years: number[],
  enteredDate: string,
  ring: LngLat[],
  cache: SceneCache,
  onProgress?: SeasonProgress,
  plantingLagDays = 40,
  useEnteredDate = false,
  through?: string,
): Promise<YearPlanting[]> {
  const entered = isIsoDate(enteredDate) ? enteredDate : "";
  const targetYear = entered ? Number(entered.slice(0, 4)) : null;
  const buffer = insetPolygon(ring, FIELD_BUFFER_METERS) ?? ring;
  const detected = new Map<number, string | null>();
  const found = await pool(years, PLANTING_YEAR_CONCURRENCY, async (year) => {
    satelliteSignal()?.throwIfAborted();
    if (useEnteredDate && entered && year === targetYear) {
      onProgress?.({ year, stage: "planting-search" });
      onProgress?.({ year, stage: "planting-estimate" });
      return [year, entered] as const;
    }
    try {
      const date = await detectYear(year, entered, ring, buffer, cache, onProgress, plantingLagDays,
        useEnteredDate && year !== targetYear, year === targetYear ? through : undefined);
      return [year, date] as const;
    } catch (error) {
      if (error instanceof UserError) throw error;
      return [year, null] as const;
    }
  });
  for (const [year, date] of found) detected.set(year, date);
  const plantings = plantingsFromDetections(years, entered, detected, plantingLagDays);
  if (!useEnteredDate || !entered) return plantings;
  // Never substitute the target month and day for a missing historical estimate.
  return withEnteredTargetDate(plantings, entered).filter(row => row.source !== "fallback");
}

async function detectYear(
  year: number,
  enteredDate: string,
  ring: LngLat[],
  buffer: LngLat[],
  cache: SceneCache,
  onProgress: SeasonProgress | undefined,
  plantingLagDays: number,
  satelliteOnly: boolean,
  through?: string,
): Promise<string | null> {
  let searched = false;
  let estimated = false;
  try {
    const read = (useCdse: boolean) => providerRead(
      { year, phase: "planting", provider: useCdse ? "Copernicus" : "Earth Search" },
      useCdse ? 32_000 : 28_000,
      async () => {
        const { scenes, searchFailed } = await searchPlantingScenes(year, enteredDate, ring, useCdse, plantingLagDays, through);
        const samples = searchFailed ? [] : await readPlantingSamples(scenes, ring, buffer, cache);
        return { samples, sceneCount: scenes.length, searchFailed };
      },
      { samples: [] as MsaviSample[], sceneCount: 0, searchFailed: true },
    );
    const earth = await read(false);
    let samples = earth.samples;
    if (earthSearchMissedPlanting({ ...earth, sampleCount: samples.length }) && cdseConfigured()) {
      samples = (await read(true)).samples;
    }
    searched = true;
    onProgress?.({ year, stage: "planting-search" });
    samples = await fillPlantingGapsWithHls(year, enteredDate, ring, buffer, samples, plantingLagDays, through);
    // An as-of run cannot use a future green-up to infer target planting.
    if (through) samples = samples.filter(sample => sample.date <= through);
    // For prior years the entered date only locates the search window.
    const date = satelliteOnly
      ? detectPlanting(year, samples, enteredDate, plantingLagDays)?.date ?? null
      : detectPlantingDate(year, samples, enteredDate, plantingLagDays);
    estimated = true;
    onProgress?.({ year, stage: "planting-estimate" });
    return date;
  } finally {
    if (!searched) onProgress?.({ year, stage: "planting-search" });
    if (!estimated) onProgress?.({ year, stage: "planting-estimate" });
  }
}

/** Add clear 30 m HLSL30 dates only when Sentinel-2 left a long gap or too few clear dates. Sentinel-2 wins on shared dates. */
async function fillPlantingGapsWithHls(
  year: number,
  enteredDate: string,
  ring: LngLat[],
  buffer: LngLat[],
  samples: MsaviSample[],
  plantingLagDays: number,
  through?: string,
): Promise<MsaviSample[]> {
  if (!hlsConfigured() || !fieldFitsHlsPixel(ring)) return samples;
  const window = plantingSearchWindow(year, enteredDate, plantingLagDays, through);
  if (!window || !plantingNeedsHls(samples.map((sample) => sample.date), window)) return samples;
  try {
    const hls = await providerRead({ year, phase: "planting", provider: "NASA HLS" }, 30_000,
      () => hlsPlantingSamples(window, ring, buffer, samples.map(sample => sample.date)), []);
    return mergePreferSentinel(samples, hls);
  } catch {
    return samples;
  }
}

async function readPlantingSamples(
  scenes: PlantingScene[],
  ring: LngLat[],
  buffer: LngLat[],
  cache: SceneCache,
): Promise<MsaviSample[]> {
  const metrics = satelliteMetrics();
  if (metrics) metrics.scenes = scenes.length;
  const reads = await pool(scenes, SCENE_CONCURRENCY, async (scene) => {
    try {
      const stats = await readScene(sceneTimeoutMs(scene), () => readPlantingStats(scene, ring, buffer, cache));
      if (!stats?.msavi) return null;
      return { date: scene.date, msavi2: stats.msavi.median };
    } catch (error) {
      if (error instanceof UserError) throw error;
      return null;
    }
  });
  return reads.filter((row): row is MsaviSample => row != null);
}

async function searchPlantingScenes(year: number, enteredDate: string, ring: LngLat[], useCdse: boolean, plantingLagDays: number, through?: string): Promise<{ scenes: PlantingScene[]; searchFailed: boolean }> {
  const span = plantingSearchWindow(year, enteredDate, plantingLagDays, through);
  if (!span) return { scenes: [], searchFailed: false };
  try {
    if (useCdse) {
      const scenes = await searchCdsePlantingScenes(span, ring, PLANTING_CLOUD_CAP);
      return { scenes: prioritizeScenes(scenes, span).map((scene) => ({ ...scene, baseline: 0, processed: "" })), searchFailed: false };
    }
    const [collection1, legacy] = await Promise.all([
      searchEarthPlanting("sentinel-2-c1-l2a", span, ring).catch(() => null),
      searchEarthPlanting("sentinel-2-l2a", span, ring).catch(() => null),
    ]);
    if (!collection1 && !legacy) return { scenes: [], searchFailed: true };
    return { scenes: keepNewestBaseline([...(legacy ?? []), ...(collection1 ?? [])]), searchFailed: false };
  } catch (error) {
    if (error instanceof UserError) throw error;
    if (!useCdse) return { scenes: [], searchFailed: true };
    throw error;
  }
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
    blue?: { href?: string };
    green?: { href?: string; "raster:bands"?: { offset?: number }[] };
    red?: { href?: string; "raster:bands"?: { offset?: number }[] };
    nir?: { href?: string };
    rededge1?: { href?: string };
    rededge2?: { href?: string };
    scl?: { href?: string };
  };
};

function hrefsForIndex(index: VegetationIndex, hrefs: Partial<Record<VegetationBand, string | undefined>>): boolean {
  return [...bandsForIndex(index), ...coarseBandsForIndex(index)].every((band) => {
    const href = hrefs[band];
    return Boolean(href && isCogHref(href));
  });
}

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
      signal: satelliteSignal(20_000),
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
  cache: SceneCache | undefined,
  index: VegetationIndex,
): Promise<{ status: "ok"; mean: number; fieldCloudPercent: number } | { status: "drop" } | null> {
  const stats = await cachedStats(`${scene.red}|${scene.nir}|${scene.green ?? ""}|${scene.blue ?? ""}|field|${cloudPercent}|${scene.scl ?? ""}|${index}`, cache, async () => {
    const loaded = scene.grid
      ? await readCdseFieldSamples({ ...scene, grid: scene.grid, scl: scene.scl, sclGrid: scene.sclGrid }, ring, index)
      : await readEarthFieldSamples(scene, ring, index);
    const summary = summarizeFieldSamples(loaded.samples, cloudPercent, { hasScl: loaded.hasScl, tileCloudPercent: scene.cloud });
    if (!summary.keep || summary.meanNdvi == null) return { ndvi: null, msavi: null };
    return {
      ndvi: { mean: summary.meanNdvi, pixels: summary.ndviPixels },
      msavi: null,
      fieldCloudPercent: summary.fieldCloudPercent,
    };
  });
  if (!stats) return null;
  if (!stats.ndvi || stats.fieldCloudPercent == null) return { status: "drop" };
  return { status: "ok", mean: stats.ndvi.mean, fieldCloudPercent: stats.fieldCloudPercent };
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

async function searchScenes(window: SeasonWindow, ring: LngLat[], cloudPercent: number, useCdse: boolean, index: VegetationIndex): Promise<Scene[]> {
  const cap = tileCloudCap(cloudPercent);
  if (useCdse) {
    const scenes = await searchCdseScenes(window, ring, cap, index);
    return scenes
      .filter((scene) => scene.scl || scene.cloud <= cloudPercent)
      .map((scene) => ({
        date: scene.date,
        cloud: scene.cloud,
        collection: "cdse" as const,
        red: scene.red,
        nir: scene.nir,
        blue: scene.blue,
        green: scene.green,
        rededge1: scene.rededge1,
        rededge2: scene.rededge2,
        scl: scene.scl,
        offset: scene.offset,
        grid: scene.grid,
        sclGrid: scene.sclGrid,
      }));
  }
  const [collection1, legacy] = await Promise.all([
    searchCollection("sentinel-2-c1-l2a", window, ring, cloudPercent, index).catch(() => null),
    searchCollection("sentinel-2-l2a", window, ring, cloudPercent, index).catch(() => null),
  ]);
  if (!collection1 && !legacy) throw new Error("stac");
  return [...(legacy ?? []), ...(collection1 ?? [])].sort((a, b) => a.date.localeCompare(b.date));
}

async function searchCollection(
  collection: SceneCollection,
  window: SeasonWindow,
  ring: LngLat[],
  cloudPercent: number,
  index: VegetationIndex,
): Promise<Scene[]> {
  const cap = tileCloudCap(cloudPercent);
  const body = {
    collections: [collection],
    intersects: { type: "Polygon", coordinates: [ring] },
    datetime: `${window.start}T00:00:00Z/${addDays(window.end, 0)}T23:59:59Z`,
    query: { "eo:cloud_cover": { lte: cap } },
    limit: 100,
    fields: {
      include: [
        "id",
        "properties.datetime",
        "properties.eo:cloud_cover",
        "assets.blue.href",
        "assets.green.href",
        "assets.red.href",
        "assets.nir.href",
        "assets.rededge1.href",
        "assets.rededge2.href",
        "assets.scl.href",
        "assets.red.raster:bands",
        "assets.green.raster:bands",
      ],
    },
  };
  const features = await earthPages(body);
  const scenes: Scene[] = [];
  for (const feature of features) {
    const date = feature.properties?.datetime?.slice(0, 10) ?? "";
    const cloud = feature.properties?.["eo:cloud_cover"];
    const red = feature.assets?.red?.href;
    const nir = feature.assets?.nir?.href;
    const blue = feature.assets?.blue?.href;
    const green = feature.assets?.green?.href;
    const rededge1 = feature.assets?.rededge1?.href;
    const rededge2 = feature.assets?.rededge2?.href;
    const sclHref = feature.assets?.scl?.href;
    const stacOffset = feature.assets?.red?.["raster:bands"]?.[0]?.offset ?? feature.assets?.green?.["raster:bands"]?.[0]?.offset;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof cloud !== "number" || cloud > cap) continue;
    if (!hrefsForIndex(index, { blue, green, red, nir, rededge1, rededge2 })) continue;
    const scl = sclHref && isCogHref(sclHref) ? sclHref : undefined;
    if (!scl && cloud > cloudPercent) continue;
    scenes.push({
      date,
      cloud,
      collection,
      red: red ?? "",
      nir: nir ?? "",
      blue: blue && isCogHref(blue) ? blue : undefined,
      green: green && isCogHref(green) ? green : undefined,
      rededge1: rededge1 && isCogHref(rededge1) ? rededge1 : undefined,
      rededge2: rededge2 && isCogHref(rededge2) ? rededge2 : undefined,
      scl,
      offset: reflectanceOffset(collection, typeof stacOffset === "number" ? stacOffset : null),
    });
  }
  return scenes;
}

async function readEarthFieldSamples(scene: Scene, ring: LngLat[], index: VegetationIndex): Promise<{ samples: FieldSample[]; hasScl: boolean }> {
  const needed = bandsForIndex(index);
  const hrefs = {
    blue: scene.blue,
    green: scene.green,
    red: isCogHref(scene.red) ? scene.red : undefined,
    nir: isCogHref(scene.nir) ? scene.nir : undefined,
    rededge1: scene.rededge1,
    rededge2: scene.rededge2,
  };
  if (!hrefsForIndex(index, hrefs)) throw new Error("scene");
  const sclHref = scene.scl && isCogHref(scene.scl) ? scene.scl : null;
  const opened = await Promise.all(needed.map(async (band) => {
    const href = hrefs[band];
    if (!href) throw new Error("scene");
    return [band, await openImage(href)] as const;
  }));
  const images = Object.fromEntries(opened) as Partial<Record<(typeof needed)[number], Awaited<ReturnType<typeof openImage>>>>;
  const reference = images[needed[0] ?? "red"];
  if (!reference) throw new Error("scene");
  const width = reference.getWidth();
  const height = reference.getHeight();
  if (width < 2 || height < 2 || needed.some((band) => images[band]?.getWidth() !== width || images[band]?.getHeight() !== height)) throw new Error("scene");
  const bbox = reference.getBoundingBox();
  const [minX, minY, maxX, maxY] = bbox;
  const epsg = epsgOf(reference.getGeoKeys() as { ProjectedCSTypeGeoKey?: number; GeographicTypeGeoKey?: number });
  const projected = projectRing(ring, epsg);
  if (!overlaps(projected, minX, minY, maxX, maxY)) return { samples: [], hasScl: Boolean(sclHref) };
  const window = pixelWindow({ minX, minY, maxX, maxY, width, height }, projected);
  if (!window) return { samples: [], hasScl: Boolean(sclHref) };
  const nativeW = window.right - window.left;
  const nativeH = window.bottom - window.top;
  const scale = Math.min(1, FIELD_SAMPLE_LONG_SIDE / Math.max(nativeW, nativeH));
  const outW = Math.max(1, Math.round(nativeW * scale));
  const outH = Math.max(1, Math.round(nativeH * scale));
  const rasters = Object.fromEntries(await Promise.all(needed.map(async (band) => {
    const image = images[band];
    if (!image) throw new Error("scene");
    return [band, await readWindow(image, window.left, window.top, window.right, window.bottom, outW, outH)] as const;
  }))) as Partial<Record<(typeof needed)[number], ArrayLike<number>>>;
  let sclSamples: ArrayLike<number> | null = null;
  let sclFrame: RasterFrame | null = null;
  if (sclHref) {
    const sclImage = await openImage(sclHref);
    const sclBox = sclImage.getBoundingBox();
    const sclGrid = {
      epsg,
      minX: sclBox[0] ?? 0,
      minY: sclBox[1] ?? 0,
      maxX: sclBox[2] ?? 0,
      maxY: sclBox[3] ?? 0,
      width: sclImage.getWidth(),
      height: sclImage.getHeight(),
    };
    const sclWindow = pixelWindow(sclGrid, projected);
    if (!sclWindow) return { samples: [], hasScl: true };
    const sclNativeW = sclWindow.right - sclWindow.left;
    const sclNativeH = sclWindow.bottom - sclWindow.top;
    const sclScale = Math.min(1, FIELD_SAMPLE_LONG_SIDE / Math.max(sclNativeW, sclNativeH));
    const sclW = Math.max(1, Math.round(sclNativeW * sclScale));
    const sclH = Math.max(1, Math.round(sclNativeH * sclScale));
    sclSamples = await readWindow(sclImage, sclWindow.left, sclWindow.top, sclWindow.right, sclWindow.bottom, sclW, sclH, "nearest");
    sclFrame = rasterFrame(sclGrid, sclWindow, sclW, sclH);
  }
  const coarse: Partial<Record<VegetationBand, { samples: ArrayLike<number>; frame: RasterFrame }>> = {};
  for (const band of coarseBandsForIndex(index)) {
    const href = hrefs[band];
    if (!href) throw new Error("scene");
    const image = await openImage(href);
    const box = image.getBoundingBox();
    const coarseGrid = {
      epsg,
      minX: box[0] ?? 0,
      minY: box[1] ?? 0,
      maxX: box[2] ?? 0,
      maxY: box[3] ?? 0,
      width: image.getWidth(),
      height: image.getHeight(),
    };
    const coarseWindow = pixelWindow(coarseGrid, projected);
    if (!coarseWindow) return { samples: [], hasScl: Boolean(sclFrame) };
    const coarseNativeW = coarseWindow.right - coarseWindow.left;
    const coarseNativeH = coarseWindow.bottom - coarseWindow.top;
    const coarseScale = Math.min(1, FIELD_SAMPLE_LONG_SIDE / Math.max(coarseNativeW, coarseNativeH));
    const coarseW = Math.max(1, Math.round(coarseNativeW * coarseScale));
    const coarseH = Math.max(1, Math.round(coarseNativeH * coarseScale));
    coarse[band] = {
      samples: await readWindow(image, coarseWindow.left, coarseWindow.top, coarseWindow.right, coarseWindow.bottom, coarseW, coarseH, "nearest"),
      frame: rasterFrame(coarseGrid, coarseWindow, coarseW, coarseH),
    };
  }
  const samples: FieldSample[] = [];
  for (let row = 0; row < outH; row += 1) {
    for (let col = 0; col < outW; col += 1) {
      const srcCol = window.left + ((col + 0.5) / outW) * nativeW;
      const srcRow = window.top + ((row + 0.5) / outH) * nativeH;
      const x = minX + (srcCol / width) * (maxX - minX);
      const y = maxY - (srcRow / height) * (maxY - minY);
      if (!pointInRing(x, y, projected)) continue;
      const sampleIndex = row * outW + col;
      const scl = sclSamples && sclFrame ? sclValue(sclSamples, sclFrame, x, y) : null;
      samples.push({
        scl,
        ndvi: indexAtPixel(index, {
          scl,
          blue: rasters.blue ? reflectanceFromDigitalNumber(Number(rasters.blue[sampleIndex]), scene.offset) : null,
          green: rasters.green ? reflectanceFromDigitalNumber(Number(rasters.green[sampleIndex]), scene.offset) : null,
          red: rasters.red ? reflectanceFromDigitalNumber(Number(rasters.red[sampleIndex]), scene.offset) : null,
          nir: rasters.nir ? reflectanceFromDigitalNumber(Number(rasters.nir[sampleIndex]), scene.offset) : null,
          rededge1: coarse.rededge1 ? reflectanceFromDigitalNumber(coarseValue(coarse.rededge1.samples, coarse.rededge1.frame, x, y) ?? Number.NaN, scene.offset) : null,
          rededge2: coarse.rededge2 ? reflectanceFromDigitalNumber(coarseValue(coarse.rededge2.samples, coarse.rededge2.frame, x, y) ?? Number.NaN, scene.offset) : null,
        }),
      });
    }
  }
  return { samples, hasScl: Boolean(sclFrame) };
}

function rasterFrame(
  grid: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number },
  window: { left: number; top: number; right: number; bottom: number },
  outW: number,
  outH: number,
): RasterFrame {
  return {
    minX: grid.minX + (window.left / grid.width) * (grid.maxX - grid.minX),
    maxX: grid.minX + (window.right / grid.width) * (grid.maxX - grid.minX),
    maxY: grid.maxY - (window.top / grid.height) * (grid.maxY - grid.minY),
    minY: grid.maxY - (window.bottom / grid.height) * (grid.maxY - grid.minY),
    width: outW,
    height: outH,
  };
}

function sclValue(samples: ArrayLike<number>, frame: RasterFrame, x: number, y: number): number | null {
  return coarseValue(samples, frame, x, y);
}

/** 20 m value under this 10 m pixel center, using the same cell as SCL. */
function coarseValue(samples: ArrayLike<number>, frame: RasterFrame, x: number, y: number): number | null {
  const { col, row } = sclPixelIndex(x, y, frame);
  if (col < 0 || row < 0 || col >= frame.width || row >= frame.height) return null;
  const value = Number(samples[row * frame.width + col]);
  return Number.isFinite(value) ? value : null;
}

function ndviFromDigitalNumber(redDn: number, nirDn: number, offset: number): number | null {
  if (!Number.isFinite(redDn) || !Number.isFinite(nirDn) || redDn === 0 || nirDn === 0) return null;
  const red = redDn * SCALE + offset;
  const nir = nirDn * SCALE + offset;
  const denom = nir + red;
  if (!Number.isFinite(denom) || denom === 0) return null;
  const ndvi = (nir - red) / denom;
  if (!Number.isFinite(ndvi) || ndvi < -1 || ndvi > 1) return null;
  return ndvi;
}

function pixelWindow(
  grid: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number },
  ring: LngLat[],
): { left: number; top: number; right: number; bottom: number } | null {
  if (!overlaps(ring, grid.minX, grid.minY, grid.maxX, grid.maxY)) return null;
  const cols = ring.map((point) => ((point[0] - grid.minX) / (grid.maxX - grid.minX)) * grid.width);
  const rows = ring.map((point) => ((grid.maxY - point[1]) / (grid.maxY - grid.minY)) * grid.height);
  const left = clamp(Math.floor(Math.min(...cols)), 0, grid.width - 1);
  const right = clamp(Math.ceil(Math.max(...cols)), left + 1, grid.width);
  const top = clamp(Math.floor(Math.min(...rows)), 0, grid.height - 1);
  const bottom = clamp(Math.ceil(Math.max(...rows)), top + 1, grid.height);
  return { left, top, right, bottom };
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
  if (sclHref && projectedBuffer) {
    const sclImage = await openImage(sclHref);
    const sclBox = sclImage.getBoundingBox();
    const sclWidth = sclImage.getWidth();
    const sclHeight = sclImage.getHeight();
    const sclCols = projectedBuffer.map((point) => ((point[0] - sclBox[0]) / (sclBox[2] - sclBox[0])) * sclWidth);
    const sclRows = projectedBuffer.map((point) => ((sclBox[3] - point[1]) / (sclBox[3] - sclBox[1])) * sclHeight);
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
      if (projectedBuffer && sclSamples && sclFrame && pointInRing(x, y, projectedBuffer)) {
        const sclCol = Math.round((((x - sclFrame.minX) / (sclFrame.maxX - sclFrame.minX)) * sclFrame.width) - 0.5);
        const sclRow = Math.round((((sclFrame.maxY - y) / (sclFrame.maxY - sclFrame.minY)) * sclFrame.height) - 0.5);
        const sclValue = sclCol < 0 || sclRow < 0 || sclCol >= sclFrame.width || sclRow >= sclFrame.height
          ? 0
          : Number(sclSamples[sclRow * sclFrame.width + sclCol]);
        redInside.push(redDn);
        nirInside.push(nirDn);
        sclInside.push(sclValue);
      }
      if (!Number.isFinite(redDn) || !Number.isFinite(nirDn) || redDn === 0 || nirDn === 0) continue;
      const red = redDn * SCALE + offset;
      const nir = nirDn * SCALE + offset;
      const denom = nir + red;
      if (!Number.isFinite(denom) || denom === 0) continue;
      const ndvi = (nir - red) / denom;
      if (!Number.isFinite(ndvi) || ndvi < -1 || ndvi > 1) continue;
      if (!pointInRing(x, y, projected)) continue;
      sum += ndvi;
      pixels += 1;
    }
  }
  const ndvi = pixels < 3 ? null : { mean: sum / pixels, pixels };
  const msavi = projectedBuffer && sclSamples ? medianMsavi(redInside, nirInside, sclInside, offset) : null;
  return { ndvi, msavi };
}

async function openImage(href: string) {
  const tiff = await fromUrl(href, {}, satelliteSignal());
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
    signal: satelliteSignal(),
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

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
