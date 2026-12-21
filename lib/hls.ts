import { readScene, prioritizeScenes, satelliteMetrics, satelliteSignal } from "@/lib/satellite-budget";
/**
 * NASA HLS Landsat (HLSL30 v2.0, 30 m) gap-filling for FieldYield.
 *
 * HLS is only used when 10 m Sentinel-2 leaves a long cloud gap or too few clear dates.
 * Combining Landsat and Sentinel-2 to follow crop calendars, and shrinking uncertain
 * planting-date estimates toward prior information, follows dos Santos, Puntel, Bullock
 * and Miguez (2026), Agronomy Journal 118, e70646, https://doi.org/10.1002/agj2.70646.
 *
 * Verified against the LP DAAC CMR metadata and the HLS V2.0 User Guide:
 * STAC collection HLSL30_2.0; B02 blue, B03 green, B04 red, B05 NIR narrow; reflectance
 * scale 0.0001, fill -9999; Fmask bits 1 cloud, 2 adjacent to cloud/shadow, 3 cloud shadow,
 * 4 snow/ice, 5 water, fill 255.
 */
import { fromUrl } from "geotiff";
import proj4 from "proj4";
import { daysBetween, isIsoDate } from "@/lib/dates";
import { closeRing, pointInRing, ringAreaKm2, type LngLat } from "@/lib/geo";
import { msavi2, MIN_VALID_FRACTION, type MsaviSample } from "@/lib/planting";
import { indexAtPixel, type VegetationIndex } from "@/lib/vegetation";

export const HLS_STAC_SEARCH = "https://cmr.earthdata.nasa.gov/stac/LPCLOUD/search";
export const HLS_COLLECTION = "HLSL30_2.0";
export const EARTHDATA_TOKENS_URL = "https://urs.earthdata.nasa.gov/api/users/tokens";
export const EARTHDATA_TOKEN_URL = "https://urs.earthdata.nasa.gov/api/users/token";
export const EARTHDATA_REVOKE_URL = "https://urs.earthdata.nasa.gov/api/users/revoke_token";
const HLS_DATA_HOST = "data.lpdaac.earthdatacloud.nasa.gov";

export const HLS_SCALE = 0.0001;
export const HLS_FILL = -9999;
export const HLS_FMASK_FILL = 255;
/** Bits 1 to 5: cloud, adjacent to cloud/shadow, cloud shadow, snow/ice, water. */
export const HLS_FMASK_BAD_BITS = 0b0011_1110;

export const HLS_MIN_FIELD_HECTARES = 1;
export const HLS_MIN_BBOX_SPAN_METERS = 60;
export const HLS_GAP_DAYS = 15;
export const HLS_PLANTING_MIN_CLEAR = 4;
export const HLS_SEASON_MIN_CLEAR = 7;
const HLS_SEARCH_CLOUD_CAP = 90;
const HLS_SCENE_CONCURRENCY = 4;
const HLS_TIMEOUT_MS = 30_000;
const TOKEN_MIN_REMAINING_MS = 2 * 86_400_000;
const DAY_MS = 86_400_000;

type FetchLike = typeof fetch;

// ---------------------------------------------------------------------------
// Earthdata token
// ---------------------------------------------------------------------------

type TokenCache = { token: string; expiresAt: number; source: "override" | "login" };
let tokenCache: TokenCache | null = null;
let pendingToken: Promise<string | null> | null = null;

function envText(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  return typeof value === "string" ? value.trim() : "";
}

function hasLogin(env: NodeJS.ProcessEnv): boolean {
  return Boolean(envText(env, "EARTHDATA_USERNAME") && envText(env, "EARTHDATA_PASSWORD"));
}

/** HLS can run when an Earthdata token override or username and password are set. */
export function hlsConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(envText(env, "EARTHDATA_TOKEN")) || hasLogin(env);
}

export function resetEarthdataTokenCache(): void {
  tokenCache = null;
  pendingToken = null;
}

/** Expiry from the JWT exp claim, or null when the token is not a readable JWT. */
export function jwtExpiryMs(token: string): number | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const json = JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as { exp?: unknown };
    return typeof json.exp === "number" && Number.isFinite(json.exp) ? json.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** Earthdata lists expiration_date as MM/DD/YYYY. Treat the token as valid through the end of that UTC day. */
export function parseEarthdataExpiry(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!match) return null;
  const ms = Date.UTC(Number(match[3]), Number(match[1]) - 1, Number(match[2]) + 1);
  return Number.isFinite(ms) ? ms : null;
}

type ListedToken = { token: string; expiresAt: number };

function listedTokens(value: unknown): ListedToken[] {
  if (!Array.isArray(value)) return [];
  const rows: ListedToken[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const token = (item as { access_token?: unknown }).access_token;
    if (typeof token !== "string" || !token) continue;
    const expiresAt = jwtExpiryMs(token) ?? parseEarthdataExpiry((item as { expiration_date?: unknown }).expiration_date);
    if (expiresAt == null) continue;
    rows.push({ token, expiresAt });
  }
  return rows;
}

function basicAuth(env: NodeJS.ProcessEnv): string {
  return "Basic " + Buffer.from(envText(env, "EARTHDATA_USERNAME") + ":" + envText(env, "EARTHDATA_PASSWORD")).toString("base64");
}

async function revokeToken(token: string, env: NodeJS.ProcessEnv, fetcher: FetchLike): Promise<void> {
  await fetcher(EARTHDATA_REVOKE_URL + "?token=" + encodeURIComponent(token), {
    method: "POST",
    headers: { authorization: basicAuth(env), accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
}

async function createToken(env: NodeJS.ProcessEnv, fetcher: FetchLike): Promise<ListedToken | null> {
  const response = await fetcher(EARTHDATA_TOKEN_URL, {
    method: "POST",
    headers: { authorization: basicAuth(env), accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return null;
  const body = (await response.json()) as { access_token?: unknown; expiration_date?: unknown };
  if (typeof body.access_token !== "string" || !body.access_token) return null;
  const expiresAt = jwtExpiryMs(body.access_token) ?? parseEarthdataExpiry(body.expiration_date) ?? Date.now() + 60 * DAY_MS;
  return { token: body.access_token, expiresAt };
}

async function loginToken(env: NodeJS.ProcessEnv, fetcher: FetchLike, now: number, avoid: string | null): Promise<ListedToken | null> {
  let listed: ListedToken[] = [];
  try {
    const response = await fetcher(EARTHDATA_TOKENS_URL, {
      headers: { authorization: basicAuth(env), accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 401 || response.status === 403) {
      console.warn("NASA Earthdata sign-in was not accepted; HLS gap-filling is skipped.");
      return null;
    }
    if (response.ok) listed = listedTokens(await response.json());
  } catch {
    listed = [];
  }
  const usable = listed
    .filter((row) => row.expiresAt - now >= TOKEN_MIN_REMAINING_MS && row.token !== avoid)
    .sort((a, b) => b.expiresAt - a.expiresAt);
  if (usable[0]) return usable[0];
  // Earthdata allows two tokens. Free a slot by revoking tokens that are near or past expiry.
  const stale = listed.filter((row) => row.expiresAt - now < TOKEN_MIN_REMAINING_MS || row.token === avoid);
  for (const row of stale) {
    try {
      await revokeToken(row.token, env, fetcher);
    } catch {
      // Revoking is best effort; creation below reports if no slot is free.
    }
  }
  let remaining = listed.length - stale.length;
  let created = await createToken(env, fetcher);
  if (!created && remaining >= 2) {
    const oldest = [...listed].sort((a, b) => a.expiresAt - b.expiresAt)[0];
    if (oldest) {
      try {
        await revokeToken(oldest.token, env, fetcher);
        remaining -= 1;
      } catch {
        // Fall through; creation retry reports the failure.
      }
      created = await createToken(env, fetcher);
    }
  }
  if (!created) console.warn("NASA Earthdata did not issue a token; HLS gap-filling is skipped.");
  return created;
}

/**
 * Bearer token for LP DAAC reads. Reuses a cached token with at least 2 days left.
 * forceRefresh discards the cache, for example after an HTTP 401 from the data host.
 */
export async function getEarthdataToken(options: { forceRefresh?: boolean; env?: NodeJS.ProcessEnv; fetcher?: FetchLike; now?: number } = {}): Promise<string | null> {
  const env = options.env ?? process.env;
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now();
  if (!hlsConfigured(env)) return null;
  const override = envText(env, "EARTHDATA_TOKEN");
  if (!options.forceRefresh && tokenCache && tokenCache.expiresAt - now >= TOKEN_MIN_REMAINING_MS) return tokenCache.token;
  if (override && !options.forceRefresh) {
    tokenCache = { token: override, expiresAt: jwtExpiryMs(override) ?? now + 60 * DAY_MS, source: "override" };
    if (tokenCache.expiresAt - now >= TOKEN_MIN_REMAINING_MS || !hasLogin(env)) return override;
  }
  if (override && options.forceRefresh && !hasLogin(env)) return null;
  if (!hasLogin(env)) return null;
  if (pendingToken) return pendingToken;
  const avoid = options.forceRefresh ? tokenCache?.token ?? null : null;
  if (options.forceRefresh) tokenCache = null;
  pendingToken = loginToken(env, fetcher, now, avoid)
    .then((result) => {
      if (result) tokenCache = { token: result.token, expiresAt: result.expiresAt, source: "login" };
      return result?.token ?? null;
    })
    .catch(() => {
      console.warn("NASA Earthdata token request failed; HLS gap-filling is skipped.");
      return null;
    })
    .finally(() => {
      pendingToken = null;
    });
  return pendingToken;
}

// ---------------------------------------------------------------------------
// Trigger thresholds
// ---------------------------------------------------------------------------

function bboxSpanMeters(ring: LngLat[]): { width: number; height: number } {
  const lngs = ring.map((point) => point[0]);
  const lats = ring.map((point) => point[1]);
  const lat0 = ((Math.min(...lats) + Math.max(...lats)) / 2) * (Math.PI / 180);
  return {
    width: (Math.max(...lngs) - Math.min(...lngs)) * 111_320 * Math.cos(lat0),
    height: (Math.max(...lats) - Math.min(...lats)) * 110_540,
  };
}

/** A 30 m pixel should fit cleanly inside the field: at least 1 ha and at least 60 m across each way. */
export function fieldFitsHlsPixel(ring: LngLat[]): boolean {
  if (ring.length < 3) return false;
  const hectares = ringAreaKm2(closeRing(ring)) * 100;
  if (hectares < HLS_MIN_FIELD_HECTARES) return false;
  const span = bboxSpanMeters(ring);
  return span.width >= HLS_MIN_BBOX_SPAN_METERS && span.height >= HLS_MIN_BBOX_SPAN_METERS;
}

/** Longest run without a clear date inside [start, end], counting from the window edges. */
export function longestClearGapDays(dates: readonly string[], start: string, end: string): number {
  if (!isIsoDate(start) || !isIsoDate(end) || end < start) return 0;
  const inside = [...new Set(dates.filter((date) => isIsoDate(date) && date >= start && date <= end))].sort();
  if (inside.length === 0) return daysBetween(start, end) + 1;
  let longest = daysBetween(start, inside[0] as string);
  for (let index = 1; index < inside.length; index += 1) {
    longest = Math.max(longest, daysBetween(inside[index - 1] as string, inside[index] as string) - 1);
  }
  longest = Math.max(longest, daysBetween(inside[inside.length - 1] as string, end));
  return longest;
}

function clearCount(dates: readonly string[], start: string, end: string): number {
  return new Set(dates.filter((date) => isIsoDate(date) && date >= start && date <= end)).size;
}

/** Planting: HLS only when the search window has a cloud gap over 15 days or fewer than 4 clear Sentinel-2 dates. */
export function plantingNeedsHls(clearDates: readonly string[], window: { start: string; end: string }): boolean {
  if (clearCount(clearDates, window.start, window.end) < HLS_PLANTING_MIN_CLEAR) return true;
  return longestClearGapDays(clearDates, window.start, window.end) > HLS_GAP_DAYS;
}

/** Season: never for MTCI; otherwise HLS only with fewer than 7 clear Sentinel-2 dates or a cloud gap over 15 days. */
export function seasonNeedsHls(clearDates: readonly string[], window: { start: string; end: string }, index: VegetationIndex): boolean {
  if (index === "mtci") return false;
  if (clearCount(clearDates, window.start, window.end) < HLS_SEASON_MIN_CLEAR) return true;
  return longestClearGapDays(clearDates, window.start, window.end) > HLS_GAP_DAYS;
}

/** Sentinel-2 always wins on a date both sensors observed. */
export function mergePreferSentinel<T extends { date: string }>(sentinel: readonly T[], hls: readonly T[]): T[] {
  const taken = new Set(sentinel.map((row) => row.date));
  const extra = new Map<string, T>();
  for (const row of hls) if (!taken.has(row.date) && !extra.has(row.date)) extra.set(row.date, row);
  return [...sentinel, ...extra.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// ---------------------------------------------------------------------------
// Pixels
// ---------------------------------------------------------------------------

export function hlsReflectance(dn: number): number | null {
  if (!Number.isFinite(dn) || dn === HLS_FILL || dn <= -1000) return null;
  const value = dn * HLS_SCALE;
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.min(1, value));
}

/** Clear when Fmask is present and none of bits 1 to 5 is set. */
export function hlsFmaskClear(value: number): boolean {
  if (!Number.isFinite(value)) return false;
  const code = Math.round(value);
  if (code === HLS_FMASK_FILL || code < 0) return false;
  return (code & HLS_FMASK_BAD_BITS) === 0;
}

type Frame = { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number };

export type HlsPixelGrids = {
  frame: Frame;
  blue?: ArrayLike<number>;
  green?: ArrayLike<number>;
  red?: ArrayLike<number>;
  nir?: ArrayLike<number>;
  fmask: ArrayLike<number>;
  /** Projected field outline, and for planting the inward buffer. */
  ring: LngLat[];
  buffer?: LngLat[] | null;
};

function pixelAt(frame: Frame, col: number, row: number): { x: number; y: number } {
  return {
    x: frame.minX + ((col + 0.5) / frame.width) * (frame.maxX - frame.minX),
    y: frame.maxY - ((row + 0.5) / frame.height) * (frame.maxY - frame.minY),
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] as number;
  return ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/** Field median MSAVI2 from clear HLSL30 pixels in the buffered outline. Dropped below 70 percent clear. */
export function hlsPlantingMsavi(grids: HlsPixelGrids): { median: number; validFraction: number } | null {
  const { frame, red, nir, fmask } = grids;
  const area = grids.buffer ?? grids.ring;
  if (!red || !nir) return null;
  let inside = 0;
  const values: number[] = [];
  for (let row = 0; row < frame.height; row += 1) {
    for (let col = 0; col < frame.width; col += 1) {
      const { x, y } = pixelAt(frame, col, row);
      if (!pointInRing(x, y, area)) continue;
      inside += 1;
      const index = row * frame.width + col;
      if (!hlsFmaskClear(Number(fmask[index]))) continue;
      const redValue = hlsReflectance(Number(red[index]));
      const nirValue = hlsReflectance(Number(nir[index]));
      if (redValue == null || nirValue == null) continue;
      const value = msavi2(nirValue, redValue);
      if (value != null) values.push(value);
    }
  }
  if (inside < 1) return null;
  const validFraction = values.length / inside;
  if (validFraction < MIN_VALID_FRACTION || values.length === 0) return null;
  return { median: median(values), validFraction };
}

/** Field mean index from HLSL30 pixels inside the outline, with the clear-pixel share. */
export function hlsSeasonIndex(grids: HlsPixelGrids, index: VegetationIndex): { mean: number; clearFraction: number; fieldCloudPercent: number } | null {
  if (index === "mtci") return null;
  const { frame, fmask } = grids;
  let inside = 0;
  let clear = 0;
  const values: number[] = [];
  for (let row = 0; row < frame.height; row += 1) {
    for (let col = 0; col < frame.width; col += 1) {
      const { x, y } = pixelAt(frame, col, row);
      if (!pointInRing(x, y, grids.ring)) continue;
      inside += 1;
      const at = row * frame.width + col;
      const code = Number(fmask[at]);
      if (!hlsFmaskClear(code)) continue;
      const reflectance = (band: ArrayLike<number> | undefined) => (band ? hlsReflectance(Number(band[at])) : null);
      const value = indexAtPixel(index, {
        scl: null,
        blue: reflectance(grids.blue),
        green: reflectance(grids.green),
        red: reflectance(grids.red),
        nir: reflectance(grids.nir),
        rededge1: null,
        rededge2: null,
      });
      // A fill or missing band still counts as clear but adds no value, matching Sentinel-2 handling of empty pixels.
      clear += 1;
      if (value != null && Number.isFinite(value)) values.push(value);
    }
  }
  if (inside < 1) return null;
  const clearFraction = clear / inside;
  if (clearFraction < MIN_VALID_FRACTION || values.length === 0) return null;
  return {
    mean: values.reduce((sum, value) => sum + value, 0) / values.length,
    clearFraction,
    fieldCloudPercent: (1 - clearFraction) * 100,
  };
}

// ---------------------------------------------------------------------------
// Search and read
// ---------------------------------------------------------------------------

export type HlsScene = {
  id: string;
  date: string;
  cloud: number;
  blue?: string;
  green?: string;
  red?: string;
  nir?: string;
  fmask?: string;
};

type HlsFeature = {
  id?: string;
  properties?: { datetime?: string; "eo:cloud_cover"?: number };
  assets?: Record<string, { href?: string } | undefined>;
};

export function isHlsDataHref(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === HLS_DATA_HOST && !url.username && !url.password;
  } catch {
    return false;
  }
}

export async function searchHlsScenes(span: { start: string; end: string }, ring: LngLat[], fetcher: FetchLike = fetch): Promise<HlsScene[]> {
  const body = {
    collections: [HLS_COLLECTION],
    intersects: { type: "Polygon", coordinates: [closeRing(ring)] },
    datetime: span.start + "T00:00:00Z/" + span.end + "T23:59:59Z",
    limit: 200,
  };
  const response = await fetcher(HLS_STAC_SEARCH, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/geo+json" },
    body: JSON.stringify(body),
    signal: satelliteSignal(20_000),
  });
  if (!response.ok) throw new Error("hls-search");
  const parsed = (await response.json()) as { features?: HlsFeature[] };
  const scenes: HlsScene[] = [];
  for (const feature of parsed.features ?? []) {
    const date = feature.properties?.datetime?.slice(0, 10) ?? "";
    if (!isIsoDate(date)) continue;
    const cloud = feature.properties?.["eo:cloud_cover"];
    const href = (key: string) => {
      const value = feature.assets?.[key]?.href;
      return value && isHlsDataHref(value) ? value : undefined;
    };
    const fmask = href("Fmask");
    if (!fmask) continue;
    scenes.push({
      id: feature.id ?? "",
      date,
      cloud: typeof cloud === "number" ? cloud : 0,
      blue: href("B02"),
      green: href("B03"),
      red: href("B04"),
      nir: href("B05"),
      fmask,
    });
  }
  return scenes.sort((a, b) => a.date.localeCompare(b.date) || a.cloud - b.cloud);
}

class HlsAuthError extends Error {}

async function openHlsImage(href: string, token: string) {
  try {
    const tiff = await fromUrl(href, { headers: { Authorization: "Bearer " + token } }, satelliteSignal(HLS_TIMEOUT_MS));
    return await tiff.getImage();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/\b(401|403)\b/.test(message)) throw new HlsAuthError("hls-auth");
    throw error;
  }
}

function utmDef(epsg: number): string | null {
  if (epsg >= 32601 && epsg <= 32660) return "+proj=utm +zone=" + (epsg - 32600) + " +datum=WGS84 +units=m +no_defs";
  if (epsg >= 32701 && epsg <= 32760) return "+proj=utm +zone=" + (epsg - 32700) + " +south +datum=WGS84 +units=m +no_defs";
  return null;
}

function projectRing(ring: LngLat[], epsg: number): LngLat[] {
  if (epsg === 4326) return ring;
  const def = utmDef(epsg);
  if (!def) throw new Error("hls-crs");
  const key = "EPSG:" + epsg;
  proj4.defs(key, def);
  return ring.map((point) => {
    const projected = proj4("EPSG:4326", key, [point[0], point[1]]) as [number, number];
    return [projected[0], projected[1]];
  });
}

async function readBandWindow(image: Awaited<ReturnType<typeof openHlsImage>>, window: [number, number, number, number], nearest: boolean): Promise<ArrayLike<number>> {
  const raster = await image.readRasters({
    signal: satelliteSignal(),
    window,
    width: window[2] - window[0],
    height: window[3] - window[1],
    samples: [0],
    interleave: true,
    fillValue: nearest ? HLS_FMASK_FILL : HLS_FILL,
    resampleMethod: nearest ? "nearest" : "bilinear",
  });
  const values = Array.isArray(raster) ? raster[0] : raster;
  if (!values) throw new Error("hls-empty");
  return values as ArrayLike<number>;
}

type Bands = { blue?: boolean; green?: boolean; red?: boolean; nir?: boolean };

/** Reads the field window of one HLS scene at native 30 m, with Fmask nearest-sampled. */
async function readSceneGrids(scene: HlsScene, ring: LngLat[], buffer: LngLat[] | null, bands: Bands, token: string): Promise<HlsPixelGrids | null> {
  if (!scene.fmask) return null;
  const hrefs: Partial<Record<keyof Bands, string>> = {};
  for (const band of ["blue", "green", "red", "nir"] as const) {
    if (!bands[band]) continue;
    const href = scene[band];
    if (!href) return null;
    hrefs[band] = href;
  }
  const fmaskImage = await openHlsImage(scene.fmask, token);
  const width = fmaskImage.getWidth();
  const height = fmaskImage.getHeight();
  const box = fmaskImage.getBoundingBox();
  const keys = fmaskImage.getGeoKeys() as { ProjectedCSTypeGeoKey?: number; GeographicTypeGeoKey?: number };
  const epsg = keys.ProjectedCSTypeGeoKey && keys.ProjectedCSTypeGeoKey > 0 ? keys.ProjectedCSTypeGeoKey : keys.GeographicTypeGeoKey ?? 0;
  const frameAll: Frame = { minX: box[0] ?? 0, minY: box[1] ?? 0, maxX: box[2] ?? 0, maxY: box[3] ?? 0, width, height };
  const projected = projectRing(ring, epsg);
  const projectedBuffer = buffer ? projectRing(buffer, epsg) : null;
  const extent = projectedBuffer ?? projected;
  const cols = extent.map((point) => ((point[0] - frameAll.minX) / (frameAll.maxX - frameAll.minX)) * width);
  const rows = extent.map((point) => ((frameAll.maxY - point[1]) / (frameAll.maxY - frameAll.minY)) * height);
  const left = Math.max(0, Math.floor(Math.min(...cols)) - 1);
  const right = Math.min(width, Math.ceil(Math.max(...cols)) + 1);
  const top = Math.max(0, Math.floor(Math.min(...rows)) - 1);
  const bottom = Math.min(height, Math.ceil(Math.max(...rows)) + 1);
  if (right <= left || bottom <= top) return null;
  const window: [number, number, number, number] = [left, top, right, bottom];
  const grids: HlsPixelGrids = {
    frame: {
      minX: frameAll.minX + (left / width) * (frameAll.maxX - frameAll.minX),
      maxX: frameAll.minX + (right / width) * (frameAll.maxX - frameAll.minX),
      maxY: frameAll.maxY - (top / height) * (frameAll.maxY - frameAll.minY),
      minY: frameAll.maxY - (bottom / height) * (frameAll.maxY - frameAll.minY),
      width: right - left,
      height: bottom - top,
    },
    fmask: await readBandWindow(fmaskImage, window, true),
    ring: projected,
    buffer: projectedBuffer,
  };
  // A window can include clear pixels outside the field. Only count pixels inside.
  let usable = false;
  for (let i = 0; i < grids.fmask.length; i++) {
    if (!hlsFmaskClear(Number(grids.fmask[i]))) continue;
    const { x, y } = pixelAt(grids.frame, i % grids.frame.width, Math.floor(i / grids.frame.width));
    if (pointInRing(x, y, grids.buffer ?? grids.ring)) { usable = true; break; }
  }
  if (!usable) return null;
  for (const band of ["blue", "green", "red", "nir"] as const) {
    satelliteSignal()?.throwIfAborted();
    const href = hrefs[band];
    if (!href) continue;
    const image = await openHlsImage(href, token);
    if (image.getWidth() !== width || image.getHeight() !== height) return null;
    grids[band] = await readBandWindow(image, window, false);
  }
  return grids;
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

async function gapScenes(span: { start: string; end: string }, ring: LngLat[], clear: string[]) {
  const start = Date.now();
  const token = await getEarthdataToken();
  satelliteSignal()?.throwIfAborted();
  const metrics = satelliteMetrics();
  if (metrics) {
    metrics.tokenMs = Date.now() - start;
    metrics.tokenReady = !!token;
  }
  if (!token) return [];
  const candidates = await searchHlsScenes(span, ring);
  const scenes = prioritizeScenes(candidates.filter(scene => scene.cloud <= HLS_SEARCH_CLOUD_CAP), span, clear);
  if (metrics) metrics.scenes = scenes.length;
  return scenes;
}

/** Runs one scene read, refreshing the token once after an authorization failure. */
async function withToken<T>(read: (token: string) => Promise<T>): Promise<T> {
  const token = await getEarthdataToken();
  if (!token) throw new Error("hls-no-token");
  try {
    return await read(token);
  } catch (error) {
    if (!(error instanceof HlsAuthError)) throw error;
    satelliteSignal()?.throwIfAborted();
    const fresh = await getEarthdataToken({ forceRefresh: true });
    if (!fresh) throw error;
    return read(fresh);
  }
}

function warnHls(stage: string, error: unknown): void {
  const name = error instanceof Error ? error.name : "Error";
  console.warn("HLS gap-filling skipped (" + stage + ", " + name + "); using Sentinel-2 only.");
}

/** Clear HLSL30 planting samples for one search window. Any failure returns an empty list. */
export async function hlsPlantingSamples(span: { start: string; end: string }, ring: LngLat[], buffer: LngLat[], clear: string[] = []): Promise<MsaviSample[]> {
  if (!hlsConfigured() || !fieldFitsHlsPixel(ring)) return [];
  try {
    const scenes = await gapScenes(span, ring, clear);
    const reads = await pool(scenes, HLS_SCENE_CONCURRENCY, async (scene) => {
      try {
        const grids = await readScene(22_000, () => withToken((token) => readSceneGrids(scene, ring, buffer, { red: true, nir: true }, token)));
        const stats = grids ? hlsPlantingMsavi(grids) : null;
        return stats ? { date: scene.date, msavi2: stats.median } : null;
      } catch {
        return null;
      }
    });
    const samples = reads.filter((row): row is MsaviSample => row != null);
    const metrics = satelliteMetrics();
    if (metrics) metrics.added = new Set(samples.map(sample => sample.date)).size;
    return samples;
  } catch (error) {
    warnHls("planting", error);
    return [];
  }
}

export type HlsSeasonSample = { date: string; value: number; fieldCloudPercent: number };

/** Clear HLSL30 season samples for one index. Any failure, or MTCI, returns an empty list. */
export async function hlsSeasonSamples(span: { start: string; end: string }, ring: LngLat[], index: VegetationIndex, cloudPercent: number, clear: string[] = []): Promise<HlsSeasonSample[]> {
  if (index === "mtci" || !hlsConfigured() || !fieldFitsHlsPixel(ring)) return [];
  try {
    const bands: Bands = index === "canopeo" || index === "exg" ? { blue: true, green: true, red: true } : index === "gndvi" ? { green: true, nir: true } : { red: true, nir: true };
    const scenes = await gapScenes(span, ring, clear);
    const reads = await pool(scenes, HLS_SCENE_CONCURRENCY, async (scene) => {
      try {
        const grids = await readScene(22_000, () => withToken((token) => readSceneGrids(scene, ring, null, bands, token)));
        const stats = grids ? hlsSeasonIndex(grids, index) : null;
        if (!stats || stats.fieldCloudPercent > cloudPercent) return null;
        return { date: scene.date, value: stats.mean, fieldCloudPercent: stats.fieldCloudPercent };
      } catch {
        return null;
      }
    });
    const byDate = new Map<string, HlsSeasonSample>();
    for (const row of reads) {
      if (!row) continue;
      const current = byDate.get(row.date);
      if (!current || row.fieldCloudPercent < current.fieldCloudPercent) byDate.set(row.date, row);
    }
    const metrics = satelliteMetrics();
    if (metrics) metrics.added = byDate.size;
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  } catch (error) {
    warnHls("season", error);
    return [];
  }
}
