import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EARTHDATA_TOKEN_URL,
  EARTHDATA_TOKENS_URL,
  fieldFitsHlsPixel,
  getEarthdataToken,
  hlsConfigured,
  hlsFmaskClear,
  hlsPlantingMsavi,
  hlsReflectance,
  hlsSeasonIndex,
  jwtExpiryMs,
  longestClearGapDays,
  mergePreferSentinel,
  parseEarthdataExpiry,
  plantingNeedsHls,
  resetEarthdataTokenCache,
  seasonNeedsHls,
} from "@/lib/hls";
import type { LngLat } from "@/lib/geo";

/** Rectangle of about widthM by heightM meters centered near Corpus Christi. */
function rectangle(widthM: number, heightM: number): LngLat[] {
  const lat = 27.67;
  const dLat = heightM / 110_540 / 2;
  const dLng = widthM / (111_320 * Math.cos((lat * Math.PI) / 180)) / 2;
  const lng = -97.69;
  return [[lng - dLng, lat - dLat], [lng + dLng, lat - dLat], [lng + dLng, lat + dLat], [lng - dLng, lat + dLat], [lng - dLng, lat - dLat]];
}

describe("HLS trigger thresholds", () => {
  const season = { start: "2025-04-01", end: "2025-08-29" };

  it("does not trigger HLS for a clear Sentinel-2 season", () => {
    const dates: string[] = [];
    for (let day = 0; day <= 150; day += 5) dates.push(new Date(Date.UTC(2025, 3, 1 + day)).toISOString().slice(0, 10));
    expect(seasonNeedsHls(dates, season, "ndvi")).toBe(false);
    expect(seasonNeedsHls(dates, season, "canopeo")).toBe(false);
  });

  it("triggers HLS when Sentinel-2 has a cloud gap over 15 days", () => {
    const dates = ["2025-04-02", "2025-04-07", "2025-04-12", "2025-04-17", "2025-05-10", "2025-05-15", "2025-05-20", "2025-05-25", "2025-06-01", "2025-06-10", "2025-06-20", "2025-07-01", "2025-07-10", "2025-07-20", "2025-08-01", "2025-08-10", "2025-08-20", "2025-08-28"];
    expect(longestClearGapDays(dates, season.start, season.end)).toBe(22);
    expect(seasonNeedsHls(dates, season, "gndvi")).toBe(true);
  });

  it("triggers HLS when Sentinel-2 has fewer than 7 clear season observations", () => {
    const dates = ["2025-04-01", "2025-04-10", "2025-04-20", "2025-05-01", "2025-05-10", "2025-05-20"];
    expect(seasonNeedsHls(dates, season, "exg")).toBe(true);
  });

  it("never uses HLS for MTCI", () => {
    expect(seasonNeedsHls([], season, "mtci")).toBe(false);
    expect(seasonNeedsHls(["2025-05-01"], season, "mtci")).toBe(false);
  });

  it("triggers HLS for planting when the search window has a gap over 15 days or fewer than 4 clear dates", () => {
    const window = { start: "2025-02-17", end: "2025-06-12" };
    const dense: string[] = [];
    for (let day = 0; day <= 115; day += 5) dense.push(new Date(Date.UTC(2025, 1, 17 + day)).toISOString().slice(0, 10));
    expect(plantingNeedsHls(dense, window)).toBe(false);
    expect(plantingNeedsHls(["2025-03-01", "2025-03-20", "2025-04-01"], window)).toBe(true);
    const gapped = dense.filter((date) => date < "2025-04-01" || date > "2025-04-20");
    expect(plantingNeedsHls(gapped, window)).toBe(true);
  });

  it("skips HLS for tiny fields", () => {
    expect(fieldFitsHlsPixel(rectangle(400, 400))).toBe(true);
    expect(fieldFitsHlsPixel(rectangle(80, 80))).toBe(false); // under 1 ha
    expect(fieldFitsHlsPixel(rectangle(50, 2000))).toBe(false); // narrower than 60 m
  });

  it("keeps Sentinel-2 when both sensors have a clear observation on the same date", () => {
    const merged = mergePreferSentinel(
      [{ date: "2025-05-01", msavi2: 0.3 }, { date: "2025-05-11", msavi2: 0.4 }],
      [{ date: "2025-05-01", msavi2: 0.9 }, { date: "2025-05-06", msavi2: 0.35 }],
    );
    expect(merged).toEqual([
      { date: "2025-05-01", msavi2: 0.3 },
      { date: "2025-05-06", msavi2: 0.35 },
      { date: "2025-05-11", msavi2: 0.4 },
    ]);
  });
});

describe("HLSL30 pixels", () => {
  it("scales reflectance by 0.0001 and drops fill values", () => {
    expect(hlsReflectance(2500)).toBeCloseTo(0.25, 9);
    expect(hlsReflectance(-9999)).toBeNull();
    expect(hlsReflectance(12000)).toBe(1);
  });

  it("masks cloud, adjacent cloud/shadow, cloud shadow, snow/ice, water, and Fmask fill", () => {
    expect(hlsFmaskClear(0)).toBe(true);
    expect(hlsFmaskClear(0b1100_0000)).toBe(true); // aerosol bits only
    for (const bit of [1, 2, 3, 4, 5]) expect(hlsFmaskClear(1 << bit)).toBe(false);
    expect(hlsFmaskClear(255)).toBe(false);
  });

  const frame = { minX: 0, minY: 0, maxX: 120, maxY: 120, width: 4, height: 4 };
  const ring: LngLat[] = [[1, 1], [119, 1], [119, 119], [1, 119], [1, 1]];

  it("computes the field median MSAVI2 from clear pixels and applies the 70 percent floor", () => {
    const red = new Array(16).fill(1000);
    const nir = new Array(16).fill(3000);
    const clear = hlsPlantingMsavi({ frame, red, nir, fmask: new Array(16).fill(0), ring });
    expect(clear?.validFraction).toBe(1);
    expect(clear?.median).toBeGreaterThan(0.3);
    const cloudy = new Array(16).fill(0);
    for (let i = 0; i < 5; i += 1) cloudy[i] = 1 << 1;
    expect(hlsPlantingMsavi({ frame, red, nir, fmask: cloudy, ring })).toBeNull();
  });

  it("averages the season index over clear pixels only", () => {
    const red = new Array(16).fill(1000);
    const nir = new Array(16).fill(3000);
    const fmask = new Array(16).fill(0);
    fmask[0] = 1 << 3;
    const stats = hlsSeasonIndex({ frame, red, nir, fmask, ring }, "ndvi");
    expect(stats?.clearFraction).toBeCloseTo(15 / 16, 9);
    expect(stats?.mean).toBeCloseTo((0.3 - 0.1) / (0.3 + 0.1), 6);
    expect(hlsSeasonIndex({ frame, red, nir, fmask, ring }, "mtci")).toBeNull();
  });
});

describe("Earthdata token caching and renewal", () => {
  const now = Date.UTC(2026, 0, 1);
  const env = { EARTHDATA_USERNAME: "user", EARTHDATA_PASSWORD: "pass" } as unknown as NodeJS.ProcessEnv;

  function jwt(expMs: number): string {
    const payload = Buffer.from(JSON.stringify({ exp: Math.floor(expMs / 1000) })).toString("base64url");
    return "header." + payload + ".sig";
  }
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  beforeEach(() => resetEarthdataTokenCache());
  afterEach(() => vi.restoreAllMocks());

  it("is not configured without credentials", async () => {
    expect(hlsConfigured({} as NodeJS.ProcessEnv)).toBe(false);
    expect(hlsConfigured(env)).toBe(true);
    expect(await getEarthdataToken({ env: {} as NodeJS.ProcessEnv, now })).toBeNull();
  });

  it("reads JWT expiry and Earthdata expiration dates", () => {
    expect(jwtExpiryMs(jwt(now))).toBe(Math.floor(now / 1000) * 1000);
    expect(parseEarthdataExpiry("01/11/2026")).toBe(Date.UTC(2026, 0, 12));
  });

  it("reuses a listed token with at least 2 days left and caches it", async () => {
    const good = jwt(now + 30 * 86_400_000);
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe(EARTHDATA_TOKENS_URL);
      return json([{ access_token: jwt(now + 86_400_000), expiration_date: "01/02/2026" }, { access_token: good, expiration_date: "01/31/2026" }]);
    }) as unknown as typeof fetch;
    expect(await getEarthdataToken({ env, fetcher, now })).toBe(good);
    expect(await getEarthdataToken({ env, fetcher, now })).toBe(good);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("revokes near-expiry tokens and creates a new one", async () => {
    const fresh = jwt(now + 60 * 86_400_000);
    const calls: string[] = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const href = String(url);
      calls.push((init?.method ?? "GET") + " " + href.split("?")[0]);
      if (href === EARTHDATA_TOKENS_URL) return json([{ access_token: "old-a", expiration_date: "01/01/2026" }, { access_token: "old-b", expiration_date: "12/31/2025" }]);
      if (href.startsWith("https://urs.earthdata.nasa.gov/api/users/revoke_token")) return json({});
      if (href === EARTHDATA_TOKEN_URL) return json({ access_token: fresh, expiration_date: "03/02/2026" });
      return json({}, 404);
    }) as unknown as typeof fetch;
    expect(await getEarthdataToken({ env, fetcher, now })).toBe(fresh);
    expect(calls.filter((call) => call.includes("revoke_token"))).toHaveLength(2);
  });

  it("refreshes after a forced refresh and skips the rejected token", async () => {
    const first = jwt(now + 30 * 86_400_000);
    const second = jwt(now + 50 * 86_400_000);
    let created = false;
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      const href = String(url);
      if (href === EARTHDATA_TOKENS_URL) return json(created ? [{ access_token: second }] : [{ access_token: first }]);
      if (href.startsWith("https://urs.earthdata.nasa.gov/api/users/revoke_token")) return json({});
      if (href === EARTHDATA_TOKEN_URL) { created = true; return json({ access_token: second }); }
      return json({}, 404);
    }) as unknown as typeof fetch;
    expect(await getEarthdataToken({ env, fetcher, now })).toBe(first);
    expect(await getEarthdataToken({ env, fetcher, now, forceRefresh: true })).toBe(second);
  });

  it("uses the EARTHDATA_TOKEN override without calling Earthdata Login", async () => {
    const override = jwt(now + 20 * 86_400_000);
    const fetcher = vi.fn() as unknown as typeof fetch;
    expect(await getEarthdataToken({ env: { EARTHDATA_TOKEN: override } as unknown as NodeJS.ProcessEnv, fetcher, now })).toBe(override);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
