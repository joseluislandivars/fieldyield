import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { maxDuration } from "@/app/api/yield/route";
import {
  CDSE_OBJECT_TIMEOUT_MS,
  CDSE_RANGE_TIMEOUT_MS,
  CDSE_STAC_TIMEOUT_MS,
  readCdseFieldSamples,
  readCdseSceneStats,
  searchCdsePlantingScenes,
  searchCdseScenes,
} from "@/lib/cdse";
import type { LngLat } from "@/lib/geo";
import {
  COPERNICUS_SCENE_TIMEOUT_MS,
  EARTH_SCENE_TIMEOUT_MS,
  earthSearchMissedPlanting,
  earthSearchMissedSeason,
  fetchSeasonObservations,
  resolvePlantingDates,
} from "@/lib/sentinel";

vi.mock("geotiff", () => ({
  fromUrl: async (href: string) => ({ getImage: async () => earthImage(href) }),
}));

vi.mock("@/lib/cdse", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cdse")>();
  return {
    ...actual,
    searchCdseScenes: vi.fn(),
    readCdseFieldSamples: vi.fn(),
    searchCdsePlantingScenes: vi.fn(),
    readCdseSceneStats: vi.fn(),
  };
});

const ring: LngLat[] = [
  [-97.69684, 27.66477],
  [-97.68474, 27.66477],
  [-97.68474, 27.66804],
  [-97.69684, 27.66804],
  [-97.69684, 27.66477],
];

const window = { year: 2026, kind: "current" as const, start: "2026-03-19", end: "2026-08-16" };
const cog = (name: string) => `https://sentinel-cogs.s3.us-west-2.amazonaws.com/${name}.tif`;

function earthImage(href: string) {
  const cloudy = href.includes("scl-cloud");
  const scl = href.includes("scl");
  return {
    getWidth: () => 16,
    getHeight: () => 16,
    getBoundingBox: () => [-97.70, 27.66, -97.68, 27.67],
    getGeoKeys: () => ({ GeographicTypeGeoKey: 4326 }),
    readRasters: async ({ width, height }: { width: number; height: number }) => {
      const values = new Uint16Array(width * height);
      values.fill(scl ? (cloudy ? 9 : 4) : href.includes("nir") ? 2800 : href.includes("green") ? 1600 : 900);
      return values;
    },
  };
}

function earthFeature(date: string, cloudy = false) {
  return {
    id: `S2A_${date}`,
    properties: { datetime: `${date}T17:00:00Z`, "eo:cloud_cover": 5, "s2:processing_baseline": 5.1 },
    assets: {
      blue: { href: cog("blue") },
      green: { href: cog("green"), "raster:bands": [{ offset: 0 }] },
      red: { href: cog("red"), "raster:bands": [{ offset: 0 }] },
      nir: { href: cog("nir") },
      scl: { href: cog(cloudy ? "scl-cloud" : "scl") },
    },
  };
}

function cdseScene(date: string) {
  const grid = { epsg: 32614, minX: 0, minY: 0, maxX: 100, maxY: 100, width: 10, height: 10 };
  return {
    date,
    cloud: 4,
    red: `s3://eodata/${date}-red.jp2`,
    nir: `s3://eodata/${date}-nir.jp2`,
    blue: `s3://eodata/${date}-blue.jp2`,
    green: `s3://eodata/${date}-green.jp2`,
    scl: `s3://eodata/${date}-scl.jp2`,
    offset: -0.1,
    grid,
    sclGrid: grid,
  };
}

describe("Earth Search first, Copernicus fallback", () => {
  const previousAccess = process.env.CDSE_S3_ACCESS_KEY;
  const previousSecret = process.env.CDSE_S3_SECRET_KEY;

  beforeEach(() => {
    process.env.CDSE_S3_ACCESS_KEY = "test-access";
    process.env.CDSE_S3_SECRET_KEY = "test-secret";
    vi.mocked(searchCdseScenes).mockReset();
    vi.mocked(readCdseFieldSamples).mockReset();
    vi.mocked(searchCdsePlantingScenes).mockReset();
    vi.mocked(readCdseSceneStats).mockReset();
    vi.mocked(searchCdseScenes).mockResolvedValue([cdseScene("2026-04-02")]);
    vi.mocked(readCdseFieldSamples).mockResolvedValue({
      hasScl: true,
      samples: [
        { scl: 4, ndvi: 0.41 },
        { scl: 4, ndvi: 0.42 },
        { scl: 4, ndvi: 0.43 },
      ],
    });
    vi.mocked(searchCdsePlantingScenes).mockResolvedValue([cdseScene("2024-03-01"), cdseScene("2024-03-20"), cdseScene("2024-04-15")]);
    vi.mocked(readCdseSceneStats).mockImplementation(async (scene) => ({
      ndvi: { mean: 0.3, pixels: 8 },
      msavi: { median: scene.date.endsWith("03-01") ? 0.12 : scene.date.endsWith("03-20") ? 0.2 : 0.26, validFraction: 1 },
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    restore("CDSE_S3_ACCESS_KEY", previousAccess);
    restore("CDSE_S3_SECRET_KEY", previousSecret);
  });

  it("treats a failed catalog, an empty season, and a season with no observations as a miss", () => {
    expect(earthSearchMissedSeason({ searchFailed: true, sceneCount: 0, observationCount: 0 })).toBe(true);
    expect(earthSearchMissedSeason({ searchFailed: false, sceneCount: 0, observationCount: 0 })).toBe(true);
    expect(earthSearchMissedSeason({ searchFailed: false, sceneCount: 4, observationCount: 0 })).toBe(true);
    expect(earthSearchMissedSeason({ searchFailed: false, sceneCount: 4, observationCount: 2 })).toBe(false);
    expect(earthSearchMissedPlanting({ searchFailed: true, sceneCount: 0, sampleCount: 0 })).toBe(true);
    expect(earthSearchMissedPlanting({ searchFailed: false, sceneCount: 3, sampleCount: 0 })).toBe(true);
    expect(earthSearchMissedPlanting({ searchFailed: false, sceneCount: 3, sampleCount: 2 })).toBe(false);
  });

  it("keeps a season on Earth Search when the COG reads succeed", async () => {
    stubEarthSearch({ features: [earthFeature("2026-04-01")] });
    const result = await fetchSeasonObservations(window, ring, 25, undefined, undefined, "canopeo");
    expect(result.observations.length).toBeGreaterThan(0);
    expect(result.upstreamError).toBe(false);
    expect(searchCdseScenes).not.toHaveBeenCalled();
    expect(readCdseFieldSamples).not.toHaveBeenCalled();
  });

  it("falls back to Copernicus when Earth Search fails, returns no scenes, or misses the season", async () => {
    stubEarthSearch({ status: 503 });
    const failed = await fetchSeasonObservations(window, ring, 25, undefined, undefined, "canopeo");
    expect(failed.observations).toEqual([{ day: 14, ndvi: 0.42 }]);
    expect(searchCdseScenes).toHaveBeenCalledTimes(1);

    vi.mocked(searchCdseScenes).mockClear();
    stubEarthSearch({ features: [] });
    const empty = await fetchSeasonObservations(window, ring, 25, undefined, undefined, "canopeo");
    expect(empty.observations).toEqual([{ day: 14, ndvi: 0.42 }]);
    expect(searchCdseScenes).toHaveBeenCalledTimes(1);

    vi.mocked(searchCdseScenes).mockClear();
    stubEarthSearch({ features: [earthFeature("2026-04-01", true)] });
    const missed = await fetchSeasonObservations(window, ring, 25, undefined, undefined, "canopeo");
    expect(missed.observations).toEqual([{ day: 14, ndvi: 0.42 }]);
    expect(searchCdseScenes).toHaveBeenCalledTimes(1);
  });

  it("does not call Copernicus when the fallback keys are absent", async () => {
    delete process.env.CDSE_S3_ACCESS_KEY;
    delete process.env.CDSE_S3_SECRET_KEY;
    stubEarthSearch({ features: [] });
    const result = await fetchSeasonObservations(window, ring, 25, undefined, undefined, "canopeo");
    expect(result.observations).toEqual([]);
    expect(searchCdseScenes).not.toHaveBeenCalled();
  });

  it("uses the entered date for the target year and still estimates earlier seasons", async () => {
    stubEarthSearch({ features: [] });
    const plantings = await resolvePlantingDates([2024, 2026], "2026-03-19", ring, new Map(), undefined, 40, true);
    expect(plantings.find((row) => row.year === 2026)).toEqual({ year: 2026, date: "2026-03-19", source: "entered" });
    expect(plantings.find((row) => row.year === 2024)?.source).not.toBe("entered");
    expect(searchCdsePlantingScenes).toHaveBeenCalled();
  });

  it("estimates every season from satellite when the entered date is not forced", async () => {
    stubEarthSearch({ features: [] });
    const plantings = await resolvePlantingDates([2024, 2026], "2026-03-19", ring, new Map(), undefined, 40, false);
    expect(searchCdsePlantingScenes).toHaveBeenCalled();
    expect(plantings.find((row) => row.year === 2024)?.source).toBe("estimated");
    expect(plantings.find((row) => row.year === 2026)?.date).toBe("2026-03-19");
  });

  it("falls back to Copernicus planting scenes when Earth Search misses the year", async () => {
    stubEarthSearch({ features: [] });
    const plantings = await resolvePlantingDates([2024, 2026], "2026-03-19", ring, new Map());
    expect(searchCdsePlantingScenes).toHaveBeenCalled();
    expect(plantings.find((row) => row.year === 2024)?.source).toBe("estimated");
    expect(plantings.find((row) => row.year === 2026)?.date).toBe("2026-03-19");
  });
});

describe("satellite timeout budgets", () => {
  it("keeps the yield route at 300 seconds and gives Copernicus JP2 reads a longer budget than Earth Search", () => {
    expect(maxDuration).toBe(300);
    expect(EARTH_SCENE_TIMEOUT_MS).toBe(25_000);
    expect(COPERNICUS_SCENE_TIMEOUT_MS).toBeGreaterThanOrEqual(120_000);
    expect(CDSE_STAC_TIMEOUT_MS).toBeGreaterThanOrEqual(45_000);
    expect(CDSE_RANGE_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
    expect(CDSE_OBJECT_TIMEOUT_MS).toBeGreaterThanOrEqual(90_000);
    expect(COPERNICUS_SCENE_TIMEOUT_MS).toBeGreaterThan(CDSE_OBJECT_TIMEOUT_MS);
    expect(COPERNICUS_SCENE_TIMEOUT_MS).toBeGreaterThan(EARTH_SCENE_TIMEOUT_MS);
    expect(maxDuration * 1000).toBeGreaterThan(COPERNICUS_SCENE_TIMEOUT_MS);
  });
});

function stubEarthSearch(reply: { status?: number; features?: unknown[] }) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.startsWith("https://earth-search.aws.element84.com/")) throw new Error(`unexpected fetch ${url}`);
    if (reply.status && reply.status >= 400) return new Response("no", { status: reply.status });
    return Response.json({ features: reply.features ?? [], links: [] });
  });
}

function restore(name: "CDSE_S3_ACCESS_KEY" | "CDSE_S3_SECRET_KEY", value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
