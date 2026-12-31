import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EARTHDATA_TOKEN_URL,
  EARTHDATA_TOKENS_URL,
  fieldFitsHlsPixel,
  getEarthdataToken,
  hlsConfigured,
  hlsFmaskClear,
  hlsReflectance,
  jwtExpiryMs,
  longestClearGapDays,
  mergePreferSentinel,
  parseEarthdataExpiry,
  plantingNeedsHls,
  resetEarthdataTokenCache,
  seasonNeedsHls,
} from "@/lib/hls";
import { addDays } from "@/lib/dates";
import { plantingSearchWindow } from "@/lib/planting";
import { countySeasons } from "./calhoun";
import { countyRing, sentinelCounty } from "./real-data";

function seasonDates(year: number) {
  return countySeasons([year])[0].observations.map((row) => addDays(`${year}-03-15`, row.day));
}

describe("HLS trigger thresholds", () => {
  const season2022 = { start: "2022-03-15", end: addDays("2022-03-15", 150) };
  const season2025 = { start: "2025-03-15", end: addDays("2025-03-15", 150) };

  it("does not trigger HLS for the published 2022 county season", () => {
    const dates = seasonDates(2022);
    expect(longestClearGapDays(dates, season2022.start, season2022.end)).toBe(9);
    expect(seasonNeedsHls(dates, season2022, "ndvi")).toBe(false);
    expect(seasonNeedsHls(dates, season2022, "canopeo")).toBe(false);
  });

  it("triggers HLS when the published 2025 county season has a gap over 15 days", () => {
    const dates = seasonDates(2025);
    expect(longestClearGapDays(dates, season2025.start, season2025.end)).toBe(19);
    expect(seasonNeedsHls(dates, season2025, "gndvi")).toBe(true);
  });

  it("triggers HLS when fewer than 7 real clear season dates are kept", () => {
    const dates = seasonDates(2025).slice(0, 6);
    expect(seasonNeedsHls(dates, season2025, "exg")).toBe(true);
  });

  it("never uses HLS for MTCI", () => {
    expect(seasonNeedsHls([], season2025, "mtci")).toBe(false);
    expect(seasonNeedsHls(seasonDates(2025).slice(0, 1), season2025, "mtci")).toBe(false);
  });

  it("triggers HLS for planting when the real search window has a gap over 15 days or fewer than 4 clear dates", () => {
    const window = plantingSearchWindow(2025, "2025-03-15");
    const clear = sentinelCounty.plantingSeries.filter((row) => row.medianMsavi != null).map((row) => row.date);
    expect(window).toEqual({ start: "2025-02-13", end: "2025-06-08" });
    expect(plantingNeedsHls(clear, window!)).toBe(true);
    expect(plantingNeedsHls(clear.slice(0, 3), window!)).toBe(true);
    expect(longestClearGapDays(clear, window!.start, window!.end)).toBe(49);
  });

  it("keeps HLS available for the published county outline", () => {
    expect(fieldFitsHlsPixel(countyRing)).toBe(true);
  });

  it("keeps Sentinel-2 when both sensors have a clear observation on the same date", () => {
    const merged = mergePreferSentinel(
      [
        { date: "2025-03-11", msavi2: sentinelCounty.plantingSeries.find((row) => row.date === "2025-03-11")!.medianMsavi! },
        { date: "2025-04-10", msavi2: sentinelCounty.plantingSeries.find((row) => row.date === "2025-04-10")!.medianMsavi! },
      ],
      [
        { date: "2025-03-11", msavi2: sentinelCounty.plantingSeries.find((row) => row.date === "2025-03-11")!.medianMsavi! },
        { date: "2025-03-16", msavi2: sentinelCounty.plantingSeries.find((row) => row.date === "2025-03-16")!.medianMsavi! },
      ],
    );
    expect(merged).toEqual([
      { date: "2025-03-11", msavi2: sentinelCounty.plantingSeries.find((row) => row.date === "2025-03-11")!.medianMsavi! },
      { date: "2025-03-16", msavi2: sentinelCounty.plantingSeries.find((row) => row.date === "2025-03-16")!.medianMsavi! },
      { date: "2025-04-10", msavi2: sentinelCounty.plantingSeries.find((row) => row.date === "2025-04-10")!.medianMsavi! },
    ]);
  });
});

describe("HLSL30 pixels", () => {
  it("scales reflectance by 0.0001 and drops fill values", () => {
    // HLS.L30.T14RQS.2025173T165655.v2.0 B04 at the published county-island center.
    expect(hlsReflectance(354)).toBeCloseTo(0.0354, 9);
    expect(hlsReflectance(-9999)).toBeNull();
    expect(hlsFmaskClear(64)).toBe(true);
  });

  it("masks cloud, adjacent cloud/shadow, cloud shadow, snow/ice, water, and Fmask fill", () => {
    expect(hlsFmaskClear(0)).toBe(true);
    expect(hlsFmaskClear(0b1100_0000)).toBe(true); // aerosol bits only
    for (const bit of [1, 2, 3, 4, 5]) expect(hlsFmaskClear(1 << bit)).toBe(false);
    expect(hlsFmaskClear(255)).toBe(false);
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
