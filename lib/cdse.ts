import { satelliteSignal } from "@/lib/satellite-budget";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import proj4 from "proj4";
import { addDays, type SeasonWindow } from "@/lib/dates";
import { pointInRing, UserError, type LngLat } from "@/lib/geo";
import { CDSE_S3_BUCKET, CDSE_S3_ENDPOINT, CDSE_STAC_SEARCH } from "@/lib/hosts";
import { buildCroppedCodestream, readJp2Index, tilesForWindow, walkTileParts, type TilePart } from "@/lib/jp2";
import { keepNewestBaseline, medianMsavi, sceneGeneration, type SceneStats } from "@/lib/planting";
import {
  DEFAULT_VEGETATION_INDEX,
  bandsForIndex,
  coarseBandsForIndex,
  indexAtPixel,
  reflectanceFromDigitalNumber,
  type VegetationBand,
  type VegetationIndex,
} from "@/lib/vegetation";

const SCALE = 0.0001;
const HEADER_BYTES = 262_144;
const HEADER_LIMIT = 2_097_152;
const MAX_OBJECT_BYTES = 180_000_000;
const READ_LIMIT = 4;
const S3_CONNECTION_LIMIT = 4;
const BAND_CACHE_LIMIT = 64;

const BAND_LABEL: Record<string, string> = {
  blue: "B02",
  green: "B03",
  red: "B04",
  nir: "B08",
  rededge1: "B05",
  rededge2: "B06",
};

/** A Copernicus pixel read failed. The message is already safe to return. */
export class CdseReadError extends Error {
  readonly diagnostic: string;
  constructor(diagnostic: string) {
    super(diagnostic);
    this.name = "CdseReadError";
    this.diagnostic = diagnostic;
  }
}

export type SceneGrid = {
  epsg: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
};

export type CdseScene = {
  date: string;
  cloud: number;
  red: string;
  nir: string;
  blue?: string;
  green?: string;
  rededge1?: string;
  rededge2?: string;
  rededge1Grid?: SceneGrid;
  rededge2Grid?: SceneGrid;
  offset: number;
  grid: SceneGrid;
  scl?: string;
  sclGrid?: SceneGrid;
};

/** Copernicus fallback needs both read-only eodata keys. One key, or a blank value, leaves Earth Search as the only source. */
export function cdseConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return secret(env.CDSE_S3_ACCESS_KEY) !== "" && secret(env.CDSE_S3_SECRET_KEY) !== "";
}

/** Copernicus catalog, range, and object reads. Each budget is long enough for a .jp2 header or tile fetch. */
export const CDSE_STAC_TIMEOUT_MS = 15_000;
export const CDSE_RANGE_TIMEOUT_MS = 20_000;
export const CDSE_OBJECT_TIMEOUT_MS = 25_000;

/** Baseline 04.00 and newer still stores the −1000 digital-number offset. Apply −0.1 once. */
export function cdseReflectanceOffset(productId: string, stacOffset: number | null): number {
  const baseline = processingBaseline(productId);
  if (baseline != null) return baseline >= 4 ? -0.1 : 0;
  if (stacOffset === 0 || stacOffset === -0.1) return stacOffset;
  return -0.1;
}

export function processingBaseline(productId: string): number | null {
  const match = /_N(\d{2})(\d{2})_/.exec(productId);
  if (!match) return null;
  return Number(match[1]) + Number(match[2]) / 100;
}

export function eodataObjectKey(href: string): string | null {
  if (!href.startsWith("s3://eodata/")) return null;
  const key = href.slice("s3://eodata/".length).split("?")[0] ?? "";
  if (key.length === 0 || key.length > 700 || key.split("/").includes("..")) return null;
  if (!/^Sentinel-2\/MSI\/L2A(?:_N\d{4})?\/\d{4}\/\d{2}\/\d{2}\/[A-Za-z0-9._/-]+_(?:B0[2348]_10m|B0[56]_20m|SCL_20m)\.jp2$/.test(key)) return null;
  return key;
}

/** Yield search. `tileCloudCap` is the permissive tile filter. Same-day choice happens after the field mask. */
export async function searchCdseScenes(window: SeasonWindow, ring: LngLat[], tileCloudCap: number, index: VegetationIndex = DEFAULT_VEGETATION_INDEX): Promise<CdseScene[]> {
  const body = {
    collections: ["sentinel-2-l2a"],
    intersects: { type: "Polygon", coordinates: [ring] },
    datetime: `${window.start}T00:00:00Z/${addDays(window.end, 0)}T23:59:59Z`,
    query: { "eo:cloud_cover": { lte: tileCloudCap } },
    limit: 100,
  };
  const features = await stacPages(body);
  const scenes: CdseScene[] = [];
  for (const feature of features) {
    const date = feature.properties?.datetime?.slice(0, 10) ?? "";
    const cloud = feature.properties?.["eo:cloud_cover"];
    const red = feature.assets?.B04_10m;
    const nir = feature.assets?.B08_10m;
    const blue = feature.assets?.B02_10m;
    const green = feature.assets?.B03_10m;
    const rededge1 = feature.assets?.B05_20m;
    const rededge2 = feature.assets?.B06_20m;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof cloud !== "number" || cloud > tileCloudCap) continue;
    const needed = bandsForIndex(index);
    const assets: Partial<Record<VegetationBand, StacAsset | undefined>> = { blue, green, red, nir };
    if (needed.some((band) => !assets[band]?.href || !eodataObjectKey(assets[band]?.href ?? ""))) continue;
    const grids = needed.map((band) => gridOf(assets[band] ?? {}));
    const grid = grids[0];
    if (!grid || grids.some((item) => !item || !sameGrid(grid, item))) continue;
    const coarse = coarseBandsForIndex(index);
    const coarseAssets = { rededge1, rededge2 };
    if (coarse.some((band) => {
      const asset = band === "rededge1" ? coarseAssets.rededge1 : coarseAssets.rededge2;
      return !asset?.href || !eodataObjectKey(asset.href) || !gridOf(asset);
    })) continue;
    const rededge1Grid = rededge1 ? gridOf(rededge1) ?? undefined : undefined;
    const rededge2Grid = rededge2 ? gridOf(rededge2) ?? undefined : undefined;
    const sclAsset = feature.assets?.SCL_20m ?? feature.assets?.SCL;
    let scl: string | undefined;
    let sclGrid: SceneGrid | undefined;
    if (sclAsset?.href && eodataObjectKey(sclAsset.href)) {
      const classified = gridOf(sclAsset);
      if (classified) {
        scl = sclAsset.href;
        sclGrid = classified;
      }
    }
    const offsetAsset = red ?? green ?? nir ?? blue;
    const offset = cdseReflectanceOffset(feature.id ?? "", rasterOffset(offsetAsset ?? {}));
    scenes.push({
      date,
      cloud,
      red: red?.href ?? "",
      nir: nir?.href ?? "",
      blue: blue?.href,
      green: green?.href,
      rededge1: rededge1?.href,
      rededge2: rededge2?.href,
      rededge1Grid,
      rededge2Grid,
      offset,
      grid,
      scl,
      sclGrid,
    });
  }
  return scenes.sort((a, b) => a.date.localeCompare(b.date));
}

/** Planting-date search. Cloud cap is permissive; pixels are masked later. Newest baseline wins a repeated date. */
export async function searchCdsePlantingScenes(span: { start: string; end: string }, ring: LngLat[], cloudPercent: number): Promise<CdseScene[]> {
  const body = {
    collections: ["sentinel-2-l2a"],
    intersects: { type: "Polygon", coordinates: [ring] },
    datetime: `${span.start}T00:00:00Z/${span.end}T23:59:59Z`,
    query: { "eo:cloud_cover": { lte: cloudPercent } },
    limit: 100,
  };
  const features = await stacPages(body);
  const candidates: Array<CdseScene & { baseline: number; processed: string }> = [];
  for (const feature of features) {
    const date = feature.properties?.datetime?.slice(0, 10) ?? "";
    const cloud = feature.properties?.["eo:cloud_cover"];
    const red = feature.assets?.B04_10m;
    const nir = feature.assets?.B08_10m;
    const scl = feature.assets?.SCL_20m ?? feature.assets?.SCL;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof cloud !== "number" || cloud > cloudPercent) continue;
    if (!red?.href || !nir?.href || !scl?.href) continue;
    if (!eodataObjectKey(red.href) || !eodataObjectKey(nir.href) || !eodataObjectKey(scl.href)) continue;
    const grid = gridOf(red);
    const nirGrid = gridOf(nir);
    const sclGrid = gridOf(scl);
    if (!grid || !nirGrid || !sclGrid || !sameGrid(grid, nirGrid)) continue;
    const id = feature.id ?? "";
    const generation = sceneGeneration(id, feature.properties?.["s2:processing_baseline"]);
    candidates.push({
      date,
      cloud,
      red: red.href,
      nir: nir.href,
      scl: scl.href,
      offset: cdseReflectanceOffset(id, rasterOffset(red)),
      grid,
      sclGrid,
      baseline: generation.baseline,
      processed: generation.processed,
    });
  }
  return keepNewestBaseline(candidates).map((scene) => ({
    date: scene.date,
    cloud: scene.cloud,
    red: scene.red,
    nir: scene.nir,
    scl: scene.scl,
    offset: scene.offset,
    grid: scene.grid,
    sclGrid: scene.sclGrid,
  }));
}

const FIELD_SAMPLE_LONG_SIDE = 400;

export type FieldSample = { scl: number | null; ndvi: number | null };

/** Red, near infrared, and SCL over the field. SCL is the 20 m class under each 10 m sample. */
export async function readCdseFieldSamples(
  scene: CdseScene,
  ring: LngLat[],
  index: VegetationIndex = DEFAULT_VEGETATION_INDEX,
): Promise<{ samples: FieldSample[]; hasScl: boolean }> {
  const keys = credentials();
  if (!keys) {
    throw new UserError("Copernicus pixel reads need the read-only S3 keys CDSE_S3_ACCESS_KEY and CDSE_S3_SECRET_KEY.");
  }
  return withReadSlot(async () => {
    const client = sharedS3Client(keys);
    const projected = projectRing(ring, scene.grid.epsg);
    const window = pixelWindow(scene.grid, projected);
    if (!window) return { samples: [], hasScl: Boolean(scene.scl && scene.sclGrid) };
    const hasScl = Boolean(scene.scl && scene.sclGrid);
    const sclWindow = hasScl && scene.sclGrid ? pixelWindow(scene.sclGrid, projectRing(ring, scene.sclGrid.epsg)) : null;
    try {
      const needed = bandsForIndex(index);
      const hrefs: Partial<Record<VegetationBand, string | undefined>> = { blue: scene.blue, green: scene.green, red: scene.red, nir: scene.nir };
      const loaded = await Promise.all(needed.map(async (band) => {
        const href = hrefs[band];
        if (!href) throw readFailure("asset", BAND_LABEL[band] ?? band, "missing-band");
        return [band, await readBand(client, href, window, BAND_LABEL[band] ?? band)] as const;
      }));
      const bands = Object.fromEntries(loaded) as Partial<Record<VegetationBand, { samples: ArrayLike<number>; width: number; height: number; originCol: number; originRow: number } | null>>;
      const reference = bands[needed[0] ?? "red"];
      if (!reference || needed.some((band) => {
        const item = bands[band];
        return !item || item.width !== reference.width || item.height !== reference.height || item.originCol !== reference.originCol || item.originRow !== reference.originRow;
      })) {
        throw readFailure("grid", BAND_LABEL[needed[0] ?? "red"] ?? "B04", "band-grid-mismatch");
      }
      const scl = scene.scl && sclWindow ? await readBand(client, scene.scl, sclWindow, "SCL") : null;
      if (hasScl && !scl) throw readFailure("jp2", "SCL", "empty-band");
      const coarse: Partial<Record<VegetationBand, { samples: ArrayLike<number>; width: number; height: number; originCol: number; originRow: number }>> = {};
      for (const band of coarseBandsForIndex(index)) {
        const href = band === "rededge1" ? scene.rededge1 : scene.rededge2;
        const coarseGrid = band === "rededge1" ? scene.rededge1Grid : scene.rededge2Grid;
        const label = BAND_LABEL[band] ?? band;
        if (!href || !coarseGrid) throw readFailure("asset", label, "missing-band");
        const coarseWindow = pixelWindow(coarseGrid, projectRing(ring, coarseGrid.epsg));
        if (!coarseWindow) return { samples: [], hasScl: Boolean(scl) };
        const loadedBand = await readBand(client, href, coarseWindow, label);
        if (!loadedBand) throw readFailure("jp2", label, "empty-band");
        coarse[band] = loadedBand;
      }
      return { samples: fieldSamplesOnGrid(bands, scl, coarse, scene, projected, window, index), hasScl: Boolean(scl) };
    } catch (error) {
      throw asReadError(error);
    }
  });
}

function fieldSamplesOnGrid(
  bands: Partial<Record<VegetationBand, { samples: ArrayLike<number>; width: number; height: number; originCol: number; originRow: number } | null>>,
  sclBand: { samples: ArrayLike<number>; width: number; height: number; originCol: number; originRow: number } | null,
  coarse: Partial<Record<VegetationBand, { samples: ArrayLike<number>; width: number; height: number; originCol: number; originRow: number }>>,
  scene: CdseScene,
  projected: LngLat[],
  window: PixelWindow,
  index: VegetationIndex,
): FieldSample[] {
  const nativeW = window.right - window.left;
  const nativeH = window.bottom - window.top;
  const scale = Math.min(1, FIELD_SAMPLE_LONG_SIDE / Math.max(nativeW, nativeH));
  const outW = Math.max(1, Math.round(nativeW * scale));
  const outH = Math.max(1, Math.round(nativeH * scale));
  const samples: FieldSample[] = [];
  for (let row = 0; row < outH; row += 1) {
    for (let col = 0; col < outW; col += 1) {
      const srcCol = window.left + ((col + 0.5) / outW) * nativeW;
      const srcRow = window.top + ((row + 0.5) / outH) * nativeH;
      const x = scene.grid.minX + (srcCol / scene.grid.width) * (scene.grid.maxX - scene.grid.minX);
      const y = scene.grid.maxY - (srcRow / scene.grid.height) * (scene.grid.maxY - scene.grid.minY);
      if (!pointInRing(x, y, projected)) continue;
      const sample = (band: VegetationBand) => {
        const item = bands[band];
        if (!item) return null;
        return reflectanceFromDigitalNumber(bilinear(item.samples, item.width, item.height, srcCol - item.originCol, srcRow - item.originRow), scene.offset);
      };
      let scl: number | null = null;
      if (sclBand && scene.sclGrid) {
        const sclCol = Math.floor((((x - scene.sclGrid.minX) / (scene.sclGrid.maxX - scene.sclGrid.minX)) * scene.sclGrid.width) - sclBand.originCol);
        const sclRow = Math.floor((((scene.sclGrid.maxY - y) / (scene.sclGrid.maxY - scene.sclGrid.minY)) * scene.sclGrid.height) - sclBand.originRow);
        const value = sclCol < 0 || sclRow < 0 || sclCol >= sclBand.width || sclRow >= sclBand.height
          ? null
          : Number(sclBand.samples[sclRow * sclBand.width + sclCol]);
        scl = value != null && Number.isFinite(value) ? value : null;
      }
      const coarseSample = (band: VegetationBand, grid: SceneGrid | undefined) => {
        const item = coarse[band];
        if (!item || !grid) return null;
        const col = Math.floor((((x - grid.minX) / (grid.maxX - grid.minX)) * grid.width) - item.originCol);
        const row = Math.floor((((grid.maxY - y) / (grid.maxY - grid.minY)) * grid.height) - item.originRow);
        if (col < 0 || row < 0 || col >= item.width || row >= item.height) return null;
        return reflectanceFromDigitalNumber(Number(item.samples[row * item.width + col]), scene.offset);
      };
      samples.push({
        scl,
        ndvi: indexAtPixel(index, {
          scl,
          blue: sample("blue"),
          green: sample("green"),
          red: sample("red"),
          nir: sample("nir"),
          rededge1: coarseSample("rededge1", scene.rededge1Grid),
          rededge2: coarseSample("rededge2", scene.rededge2Grid),
        }),
      });
    }
  }
  return samples;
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

/** One red and near-infrared read. NDVI uses the field outline. MSAVI2 uses the inward buffer when SCL is present. */
export async function readCdseSceneStats(scene: CdseScene, ring: LngLat[], buffer: LngLat[] | null): Promise<SceneStats | null> {
  const keys = credentials();
  if (!keys) {
    throw new UserError("Copernicus pixel reads need the read-only S3 keys CDSE_S3_ACCESS_KEY and CDSE_S3_SECRET_KEY.");
  }
  return withReadSlot(async () => {
    const client = sharedS3Client(keys);
    const projected = projectRing(ring, scene.grid.epsg);
    const window = pixelWindow(scene.grid, projected);
    if (!window) return null;
    try {
      const sclWindow = scene.scl && scene.sclGrid && buffer ? pixelWindow(scene.sclGrid, projectRing(buffer, scene.sclGrid.epsg)) : null;
      const [red, nir, scl] = await Promise.all([
        readBand(client, scene.red, window, "B04"),
        readBand(client, scene.nir, window, "B08"),
        scene.scl && sclWindow ? readBand(client, scene.scl, sclWindow, "SCL") : Promise.resolve(null),
      ]);
      if (!red || !nir || red.width !== nir.width || red.height !== nir.height || red.originCol !== nir.originCol || red.originRow !== nir.originRow) {
        return null;
      }
      const ndvi = meanNdvi(red, nir, scene.grid, projected, window, scene.offset);
      const msavi = buffer && scl && scene.sclGrid
        ? msaviOnGrid(red, nir, scl, scene.grid, scene.sclGrid, projectRing(buffer, scene.grid.epsg), window, scene.offset)
        : null;
      return { ndvi, msavi };
    } catch (error) {
      throw asReadError(error);
    }
  });
}

type PixelWindow = { left: number; top: number; right: number; bottom: number };

type LoadedBand = { samples: ArrayLike<number>; width: number; height: number; originCol: number; originRow: number };

const bandLoads = new Map<string, Promise<LoadedBand | null>>();

async function readBand(
  client: S3Client,
  href: string,
  window: PixelWindow,
  band: string,
): Promise<LoadedBand | null> {
  const cacheKey = `${href}|${window.left}|${window.top}|${window.right}|${window.bottom}`;
  const cached = bandLoads.get(cacheKey);
  if (cached) return cached;
  const pending = readBandUncached(client, href, window, band).catch((error: unknown) => {
    bandLoads.delete(cacheKey);
    throw error;
  });
  bandLoads.set(cacheKey, pending);
  if (bandLoads.size > BAND_CACHE_LIMIT) {
    const oldest = bandLoads.keys().next().value;
    if (oldest && oldest !== cacheKey) bandLoads.delete(oldest);
  }
  return pending;
}

async function readBandUncached(
  client: S3Client,
  href: string,
  window: PixelWindow,
  band: string,
): Promise<LoadedBand | null> {
  const key = eodataObjectKey(href);
  if (!key) throw readFailure("asset", band, "bad-object-key");
  let prefix: Uint8Array;
  try {
    prefix = await getRange(client, key, 0, HEADER_BYTES - 1);
  } catch (error) {
    throw asReadError(error, "s3-header", band);
  }
  let indexed = readJp2Index(prefix);
  if (indexed === "need-more") {
    try {
      prefix = await getRange(client, key, 0, HEADER_LIMIT - 1);
    } catch (error) {
      throw asReadError(error, "s3-header", band);
    }
    indexed = readJp2Index(prefix);
  }
  if (indexed === "need-more") throw readFailure("jp2-index", band, "header-incomplete");
  if (indexed == null) throw readFailure("jp2-index", band, "header-unreadable");
  const covering = new Set(tilesForWindow(indexed.siz, window.left, window.top, window.right, window.bottom).map((tile) => tile.index));
  if (covering.size === 0) throw readFailure("jp2-tiles", band, "no-covering-tile");
  let downloaded: { index: number; bytes: Uint8Array }[];
  try {
    downloaded = indexed.indexed
      ? await downloadParts(client, key, indexed.tiles.filter((part) => covering.has(part.index)))
      : await downloadWholeTile(client, key, indexed.tilesStart, covering);
  } catch (error) {
    throw asReadError(error, indexed.indexed ? "s3-range" : "s3-object", band);
  }
  if (downloaded.length === 0) throw readFailure("jp2-tiles", band, "tile-bytes-missing");
  const crop = buildCroppedCodestream(indexed, groupParts(downloaded), window.left, window.top, window.right, window.bottom);
  if (!crop) throw readFailure("jp2-crop", band, "crop-failed");
  let samples: ArrayLike<number> | null;
  try {
    samples = await decodeUint16(crop.bytes, crop.width, crop.height, band);
  } catch (error) {
    throw asReadError(error, "decoder-decode", band);
  }
  if (!samples) throw readFailure("decoder-decode", band, "decode-empty");
  return { samples, width: crop.width, height: crop.height, originCol: crop.originCol, originRow: crop.originRow };
}

async function downloadWholeTile(client: S3Client, key: string, tilesStart: number, covering: Set<number>): Promise<{ index: number; bytes: Uint8Array }[]> {
  const file = await getObject(client, key);
  const walked = walkTileParts(file, tilesStart);
  if (!walked) return [];
  return sliceParts(file, walked.filter((part) => covering.has(part.index)));
}

async function downloadParts(client: S3Client, key: string, parts: TilePart[]): Promise<{ index: number; bytes: Uint8Array }[]> {
  const groups = mergeRanges(parts);
  const downloaded = await Promise.all(groups.map(async (group) => ({ group, bytes: await getRange(client, key, group.start, group.end) })));
  const out: { index: number; bytes: Uint8Array }[] = [];
  for (const { group, bytes } of downloaded) {
    for (const part of group.parts) {
      const start = part.fileOffset - group.start;
      out.push({ index: part.index, bytes: bytes.subarray(start, start + part.length) });
    }
  }
  return out;
}

function sliceParts(file: Uint8Array, parts: TilePart[]): { index: number; bytes: Uint8Array }[] {
  return parts.map((part) => ({ index: part.index, bytes: file.subarray(part.fileOffset, part.fileOffset + part.length) }));
}

function groupParts(parts: { index: number; bytes: Uint8Array }[]): { index: number; parts: Uint8Array[] }[] {
  const grouped = new Map<number, Uint8Array[]>();
  for (const part of parts) {
    const list = grouped.get(part.index) ?? [];
    list.push(part.bytes);
    grouped.set(part.index, list);
  }
  return [...grouped.entries()].map(([index, bodies]) => ({ index, parts: bodies }));
}

function mergeRanges(parts: TilePart[]): { start: number; end: number; parts: TilePart[] }[] {
  const sorted = [...parts].sort((a, b) => a.fileOffset - b.fileOffset);
  const groups: { start: number; end: number; parts: TilePart[] }[] = [];
  for (const part of sorted) {
    const end = part.fileOffset + part.length - 1;
    const last = groups[groups.length - 1];
    if (last && part.fileOffset <= last.end + 1) {
      last.end = Math.max(last.end, end);
      last.parts.push(part);
    } else {
      groups.push({ start: part.fileOffset, end, parts: [part] });
    }
  }
  return groups;
}

async function getRange(client: S3Client, key: string, start: number, end: number): Promise<Uint8Array> {
  return withS3Slot(async () => {
    const response = await client.send(new GetObjectCommand({
      Bucket: CDSE_S3_BUCKET,
      Key: key,
      Range: `bytes=${start}-${end}`,
    }), { abortSignal: satelliteSignal(CDSE_RANGE_TIMEOUT_MS) });
    return readBody(response.Body, end - start + 1);
  });
}

async function getObject(client: S3Client, key: string): Promise<Uint8Array> {
  return withS3Slot(async () => {
    const response = await client.send(new GetObjectCommand({ Bucket: CDSE_S3_BUCKET, Key: key }), { abortSignal: satelliteSignal(CDSE_OBJECT_TIMEOUT_MS) });
    const size = Number(response.ContentLength ?? 0);
    if (size > MAX_OBJECT_BYTES) throw Object.assign(new Error("object-too-large"), { code: "object-too-large" });
    return readBody(response.Body, size || MAX_OBJECT_BYTES);
  });
}

async function readBody(body: unknown, maxBytes: number): Promise<Uint8Array> {
  const transform = body as { transformToByteArray?: () => Promise<Uint8Array> } | undefined;
  if (!transform?.transformToByteArray) throw Object.assign(new Error("empty-body"), { code: "empty-body" });
  const bytes = await transform.transformToByteArray();
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) throw Object.assign(new Error("bad-body-size"), { code: "bad-body-size" });
  return bytes;
}

async function decodeUint16(codestream: Uint8Array, width: number, height: number, band: string): Promise<ArrayLike<number> | null> {
  let decoderModule: Awaited<ReturnType<typeof loadOpenJpeg>>;
  try {
    decoderModule = await openJpeg();
  } catch (error) {
    throw asReadError(error, "decoder-load", band);
  }
  const decoder = new decoderModule.J2KDecoder();
  try {
    decoder.getEncodedBuffer(codestream.byteLength).set(codestream);
    try {
      decoder.decode();
    } catch (error) {
      throw asReadError(error, "decoder-decode", band);
    }
    const info = decoder.getFrameInfo();
    if (info.width !== width || info.height !== height || info.componentCount !== 1) {
      throw readFailure("decoder-decode", band, "frame-mismatch");
    }
    if (!Number.isInteger(info.bitsPerSample) || info.bitsPerSample < 8 || info.bitsPerSample > 16) {
      throw readFailure("decoder-decode", band, "unsupported-sample-size");
    }
    const bytes = decoder.getDecodedBuffer();
    const samples = unpackDecodedSamples(bytes, width * height, info.bitsPerSample, Boolean(info.isSigned));
    if (!samples) throw readFailure("decoder-decode", band, "decoded-buffer-short");
    return samples;
  } finally {
    decoder.delete();
  }
}

/** Copernicus JP2 uses 8 to 16 bits. Precisions from 9 to 16, including Sentinel-2 15-bit, unpack as 16-bit samples. */
export function unpackDecodedSamples(
  bytes: ArrayLike<number>,
  count: number,
  bitsPerSample: number,
  signed: boolean,
): ArrayLike<number> | null {
  if (!Number.isInteger(bitsPerSample) || bitsPerSample < 8 || bitsPerSample > 16 || count < 1) return null;
  if (bitsPerSample === 8 && bytes.length >= count && bytes.length < count * 2) {
    const samples = new Uint8Array(count);
    for (let index = 0; index < count; index += 1) samples[index] = Number(bytes[index]);
    return samples;
  }
  if (bytes.length < count * 2) return null;
  const samples = signed ? new Int16Array(count) : new Uint16Array(count);
  for (let index = 0; index < count; index += 1) {
    const value = Number(bytes[index * 2]) | (Number(bytes[index * 2 + 1]) << 8);
    samples[index] = signed && value >= 0x8000 ? value - 0x10000 : value;
  }
  return samples;
}

let jpegPromise: ReturnType<typeof loadOpenJpeg> | null = null;

function openJpeg() {
  jpegPromise ??= loadOpenJpeg();
  return jpegPromise;
}

async function loadOpenJpeg() {
  const loaded = await import("@cornerstonejs/codec-openjpeg/decodewasmjs");
  return loaded.default({ print: () => undefined, printErr: () => undefined });
}

function meanNdvi(
  redBand: { samples: ArrayLike<number>; width: number; height: number; originCol: number; originRow: number },
  nirBand: { samples: ArrayLike<number> },
  grid: SceneGrid,
  projected: LngLat[],
  window: PixelWindow,
  offset: number,
): { mean: number; pixels: number } | null {
  const nativeW = window.right - window.left;
  const nativeH = window.bottom - window.top;
  const scale = Math.min(1, 48 / Math.max(nativeW, nativeH));
  const outW = Math.max(1, Math.round(nativeW * scale));
  const outH = Math.max(1, Math.round(nativeH * scale));
  let sum = 0;
  let pixels = 0;
  for (let row = 0; row < outH; row += 1) {
    for (let col = 0; col < outW; col += 1) {
      const srcCol = window.left + ((col + 0.5) / outW) * nativeW;
      const srcRow = window.top + ((row + 0.5) / outH) * nativeH;
      const redDn = bilinear(redBand.samples, redBand.width, redBand.height, srcCol - redBand.originCol, srcRow - redBand.originRow);
      const nirDn = bilinear(nirBand.samples, redBand.width, redBand.height, srcCol - redBand.originCol, srcRow - redBand.originRow);
      if (!Number.isFinite(redDn) || !Number.isFinite(nirDn) || redDn === 0 || nirDn === 0) continue;
      const red = redDn * SCALE + offset;
      const nir = nirDn * SCALE + offset;
      const denom = nir + red;
      if (!Number.isFinite(denom) || denom === 0) continue;
      const ndvi = (nir - red) / denom;
      if (!Number.isFinite(ndvi) || ndvi < -1 || ndvi > 1) continue;
      const x = grid.minX + (srcCol / grid.width) * (grid.maxX - grid.minX);
      const y = grid.maxY - (srcRow / grid.height) * (grid.maxY - grid.minY);
      if (!pointInRing(x, y, projected)) continue;
      sum += ndvi;
      pixels += 1;
    }
  }
  if (pixels < 3) return null;
  return { mean: sum / pixels, pixels };
}

function msaviOnGrid(
  redBand: { samples: ArrayLike<number>; width: number; height: number; originCol: number; originRow: number },
  nirBand: { samples: ArrayLike<number> },
  sclBand: { samples: ArrayLike<number>; width: number; height: number; originCol: number; originRow: number },
  grid: SceneGrid,
  sclGrid: SceneGrid,
  projectedBuffer: LngLat[],
  window: PixelWindow,
  offset: number,
): { median: number; validFraction: number } | null {
  const nativeW = window.right - window.left;
  const nativeH = window.bottom - window.top;
  const scale = Math.min(1, 48 / Math.max(nativeW, nativeH));
  const outW = Math.max(1, Math.round(nativeW * scale));
  const outH = Math.max(1, Math.round(nativeH * scale));
  const red: number[] = [];
  const nir: number[] = [];
  const scl: number[] = [];
  for (let row = 0; row < outH; row += 1) {
    for (let col = 0; col < outW; col += 1) {
      const srcCol = window.left + ((col + 0.5) / outW) * nativeW;
      const srcRow = window.top + ((row + 0.5) / outH) * nativeH;
      const x = grid.minX + (srcCol / grid.width) * (grid.maxX - grid.minX);
      const y = grid.maxY - (srcRow / grid.height) * (grid.maxY - grid.minY);
      if (!pointInRing(x, y, projectedBuffer)) continue;
      red.push(nearest(redBand.samples, redBand.width, redBand.height, srcCol - redBand.originCol, srcRow - redBand.originRow));
      nir.push(nearest(nirBand.samples, redBand.width, redBand.height, srcCol - redBand.originCol, srcRow - redBand.originRow));
      const sclCol = ((x - sclGrid.minX) / (sclGrid.maxX - sclGrid.minX)) * sclGrid.width;
      const sclRow = ((sclGrid.maxY - y) / (sclGrid.maxY - sclGrid.minY)) * sclGrid.height;
      scl.push(nearest(sclBand.samples, sclBand.width, sclBand.height, sclCol - sclBand.originCol, sclRow - sclBand.originRow));
    }
  }
  return medianMsavi(red, nir, scl, offset);
}

function nearest(samples: ArrayLike<number>, width: number, height: number, x: number, y: number): number {
  const col = Math.round(x - 0.5);
  const row = Math.round(y - 0.5);
  if (col < 0 || row < 0 || col >= width || row >= height) return 0;
  return Number(samples[row * width + col]);
}

function bilinear(samples: ArrayLike<number>, width: number, height: number, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 >= width || y0 >= height) return 0;
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const v00 = Number(samples[y0 * width + x0]);
  const v10 = Number(samples[y0 * width + x1]);
  const v01 = Number(samples[y1 * width + x0]);
  const v11 = Number(samples[y1 * width + x1]);
  if (v00 === 0 || v10 === 0 || v01 === 0 || v11 === 0) return 0;
  const fx = x - x0;
  const fy = y - y0;
  return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
}

function pixelWindow(grid: SceneGrid, ring: LngLat[]): PixelWindow | null {
  if (!overlaps(ring, grid.minX, grid.minY, grid.maxX, grid.maxY)) return null;
  const cols = ring.map((point) => ((point[0] - grid.minX) / (grid.maxX - grid.minX)) * grid.width);
  const rows = ring.map((point) => ((grid.maxY - point[1]) / (grid.maxY - grid.minY)) * grid.height);
  const left = clamp(Math.floor(Math.min(...cols)), 0, grid.width - 1);
  const right = clamp(Math.ceil(Math.max(...cols)), left + 1, grid.width);
  const top = clamp(Math.floor(Math.min(...rows)), 0, grid.height - 1);
  const bottom = clamp(Math.ceil(Math.max(...rows)), top + 1, grid.height);
  return { left, top, right, bottom };
}

type StacAsset = {
  href?: string;
  "proj:bbox"?: number[];
  "proj:shape"?: number[];
  "proj:transform"?: number[];
  "proj:code"?: string;
  "raster:offset"?: number;
};

type StacFeature = {
  id?: string;
  properties?: { datetime?: string; "eo:cloud_cover"?: number; "s2:processing_baseline"?: number | string };
  assets?: { B02_10m?: StacAsset; B03_10m?: StacAsset; B04_10m?: StacAsset; B05_20m?: StacAsset; B06_20m?: StacAsset; B08_10m?: StacAsset; SCL_20m?: StacAsset; SCL?: StacAsset };
};

async function stacPages(body: unknown): Promise<StacFeature[]> {
  const features: StacFeature[] = [];
  let url: string | null = CDSE_STAC_SEARCH;
  let payload: string | null = JSON.stringify(body);
  for (let page = 0; page < 5 && url; page += 1) {
    if (!isCdseStac(url)) throw new Error("stac");
    const response = await fetch(url, {
      method: payload ? "POST" : "GET",
      headers: payload ? { "content-type": "application/json", accept: "application/geo+json" } : { accept: "application/geo+json" },
      body: payload ?? undefined,
      signal: satelliteSignal(CDSE_STAC_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error("stac");
    const parsed = (await response.json()) as { features?: StacFeature[]; links?: { rel?: string; href?: string }[] };
    features.push(...(parsed.features ?? []));
    const next = parsed.links?.find((link) => link.rel === "next" && link.href && isCdseStac(link.href))?.href ?? null;
    url = next;
    payload = null;
    if ((parsed.features?.length ?? 0) < 100) break;
  }
  return features;
}

function gridOf(asset: StacAsset): SceneGrid | null {
  const bbox = asset["proj:bbox"];
  const shape = asset["proj:shape"];
  const transform = asset["proj:transform"];
  if (!bbox || bbox.length !== 4 || !shape || shape.length < 2) return null;
  if (transform && transform.length >= 6 && (transform[1] !== 0 || transform[3] !== 0)) return null;
  const epsg = Number(asset["proj:code"]?.replace("EPSG:", ""));
  const height = shape[0];
  const width = shape[1];
  if (!Number.isInteger(epsg) || epsg <= 0 || !Number.isFinite(width) || !Number.isFinite(height) || width < 2 || height < 2) return null;
  if (bbox[2] <= bbox[0] || bbox[3] <= bbox[1]) return null;
  return { epsg, minX: bbox[0], minY: bbox[1], maxX: bbox[2], maxY: bbox[3], width, height };
}

function sameGrid(left: SceneGrid, right: SceneGrid): boolean {
  return left.epsg === right.epsg && left.width === right.width && left.height === right.height && left.minX === right.minX && left.maxY === right.maxY;
}

function rasterOffset(asset: StacAsset): number | null {
  return typeof asset["raster:offset"] === "number" ? asset["raster:offset"] : null;
}

let sharedClient: S3Client | null = null;
let sharedAccessKeyId = "";

function sharedS3Client(keys: { accessKeyId: string; secretAccessKey: string }): S3Client {
  if (!sharedClient || sharedAccessKeyId !== keys.accessKeyId) {
    sharedClient = new S3Client({
      region: "default",
      endpoint: CDSE_S3_ENDPOINT,
      forcePathStyle: true,
      credentials: keys,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
    sharedAccessKeyId = keys.accessKeyId;
  }
  return sharedClient;
}

function credentials(): { accessKeyId: string; secretAccessKey: string } | null {
  const accessKeyId = secret(process.env.CDSE_S3_ACCESS_KEY);
  const secretAccessKey = secret(process.env.CDSE_S3_SECRET_KEY);
  if (!accessKeyId || !secretAccessKey) return null;
  return { accessKeyId, secretAccessKey };
}

function secret(value: string | undefined): string {
  return value?.trim() ?? "";
}

function asReadError(error: unknown, stage = "scene-read", band = "unknown"): Error {
  if (error instanceof UserError || error instanceof CdseReadError) return error;
  const diagnostic = safeCdseDiagnostic(error, stage, band);
  const named = error as { name?: string; Code?: string; code?: string; $metadata?: { httpStatusCode?: number } };
  const status = named.$metadata?.httpStatusCode;
  const code = safeToken(named.Code) || safeToken(named.code) || safeToken(named.name);
  if (status === 401 || status === 403 || code === "AccessDenied" || code === "InvalidAccessKeyId" || code === "SignatureDoesNotMatch") {
    return new UserError(`Copernicus rejected the read-only S3 keys. Check them under Apps > App Secrets. ${diagnostic}`);
  }
  return new CdseReadError(diagnostic);
}

/** Safe failure text: status, code, stage, and band. No credentials, URLs, headers, or bodies. */
export function safeCdseDiagnostic(error: unknown, stage: string, band: string): string {
  if (error instanceof CdseReadError) return error.diagnostic;
  const named = error as {
    name?: string;
    Code?: string;
    code?: string;
    message?: string;
    $metadata?: { httpStatusCode?: number };
  };
  const status = named?.$metadata?.httpStatusCode;
  const code = safeToken(named?.Code) || safeToken(named?.code);
  const name = safeToken(named?.name);
  const message = typeof named?.message === "string" ? named.message : "";
  const kind = classifyReadFailure(error, status, code, name, message, stage);
  const parts = [
    kind,
    `stage ${safeToken(stage) || "scene-read"}`,
    `band ${safeToken(band) || "unknown"}`,
  ];
  if (typeof status === "number" && status >= 100 && status <= 599) parts.push(`HTTP ${status}`);
  if (code) parts.push(`code ${code}`);
  else if (name && name !== "Error") parts.push(`name ${name}`);
  const detail = safeDetail(message);
  if (detail && detail !== code && detail !== name) parts.push(detail);
  return parts.join("; ");
}

function readFailure(stage: string, band: string, reason: string): CdseReadError {
  return new CdseReadError(safeCdseDiagnostic({ name: "CdseRead", code: reason, message: reason }, stage, band));
}

function classifyReadFailure(error: unknown, status: number | undefined, code: string, name: string, message: string, stage: string): string {
  const text = `${name} ${code} ${message}`.toLowerCase();
  if (name === "TimeoutError" || name === "AbortError" || code === "ABORT_ERR" || message === "timeout" || text.includes("timed out") || text.includes("timeout")) {
    return "timeout";
  }
  if (error instanceof RangeError || name === "RangeError" || text.includes("out of memory") || text.includes("heap") || code === "ERR_MEMORY_ALLOCATION_FAILED") {
    return "memory";
  }
  if (stage.startsWith("s3") || typeof status === "number" || code === "AccessDenied" || code === "InvalidAccessKeyId" || code === "SignatureDoesNotMatch" || code === "NoSuchKey" || name === "NoSuchKey") {
    return "s3";
  }
  if (stage.startsWith("decoder") || text.includes("wasm") || text.includes("openjpeg") || text.includes("j2k") || name === "CompileError" || name === "RuntimeError") {
    return "decoder";
  }
  if (stage.startsWith("jp2") || text.includes("jp2") || text.includes("jpeg")) return "jp2";
  return "runtime";
}

function safeToken(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9_.:-]{0,80}$/.test(value)) return "";
  return value;
}

function safeDetail(message: string): string {
  const cleaned = message
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/s3:\/\/\S+/gi, "[s3]")
    .replace(/X-Amz-[A-Za-z0-9-]+=?[^&\s]*/gi, "[signed]")
    .replace(/AWS4-HMAC-SHA256\S*/gi, "[signed]")
    .replace(/(authorization|credential|secret|access[_-]?key|signature)\s*[:=]\s*\S+/gi, "$1=[redacted]")
    .replace(/[\r\n\t]+/g, " ")
    .trim();
  if (!cleaned || cleaned.length > 160) return cleaned.slice(0, 160);
  if (/[A-Za-z0-9+/]{40,}={0,2}/.test(cleaned)) return "";
  return cleaned;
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

function overlaps(ring: LngLat[], minX: number, minY: number, maxX: number, maxY: number): boolean {
  const xs = ring.map((point) => point[0]);
  const ys = ring.map((point) => point[1]);
  return Math.max(...xs) >= minX && Math.min(...xs) <= maxX && Math.max(...ys) >= minY && Math.min(...ys) <= maxY;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

let running = 0;
const waiting: Array<() => void> = [];
let s3Running = 0;
const s3Waiting: Array<() => void> = [];

function withReadSlot<T>(task: () => Promise<T>): Promise<T> {
  return withSlot(task, () => running, (value) => { running = value; }, waiting, READ_LIMIT);
}

function withS3Slot<T>(task: () => Promise<T>): Promise<T> {
  return withSlot(task, () => s3Running, (value) => { s3Running = value; }, s3Waiting, S3_CONNECTION_LIMIT);
}

function withSlot<T>(
  task: () => Promise<T>,
  getRunning: () => number,
  setRunning: (value: number) => void,
  queue: Array<() => void>,
  limit: number,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const start = () => {
      setRunning(getRunning() + 1);
      task().then(resolve, reject).finally(() => {
        setRunning(getRunning() - 1);
        queue.shift()?.();
      });
    };
    if (getRunning() < limit) start();
    else queue.push(start);
  });
}

function isCdseStac(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "stac.dataspace.copernicus.eu" && !url.username && !url.password;
  } catch {
    return false;
  }
}
