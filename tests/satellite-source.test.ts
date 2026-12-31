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
import {
  COPERNICUS_SCENE_TIMEOUT_MS,
  EARTH_SCENE_TIMEOUT_MS,
  earthSearchMissedPlanting,
  earthSearchMissedSeason,
  fetchSeasonObservations,
  resolvePlantingDates,
} from "@/lib/sentinel";
import { ndviPixel, reflectanceFromDigitalNumber } from "@/lib/vegetation";
import { countyRing, sentinelCounty } from "./real-data";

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

const window = { year: 2025, kind: "current" as const, start: "2025-03-15", end: "2025-08-12" };

function realSamples() {
  return sentinelCounty.june.pixels.map((pixel) => ({
    scl: pixel.scl,
    ndvi: ndviPixel(
      reflectanceFromDigitalNumber(pixel.nir, sentinelCounty.offset) ?? Number.NaN,
      reflectanceFromDigitalNumber(pixel.red, sentinelCounty.offset) ?? Number.NaN,
    ),
  }));
}

const CDSE_SCENES: Record<string, { cloud: number; stamp: string; granule: string }> = {
  "2025-06-19": { cloud: 28.021991, stamp: "20250619T165849", granule: "L2A_T14RQS_A043281_20250619T171528" },
  "2025-03-11": { cloud: 0.039612, stamp: "20250311T170019", granule: "L2A_T14RQS_A041851_20250311T170554" },
  "2025-04-10": { cloud: 0.028281, stamp: "20250410T165849", granule: "L2A_T14RQS_A042280_20250410T170853" },
  "2025-04-20": { cloud: 35.406557, stamp: "20250420T165849", granule: "L2A_T14RQS_A042423_20250420T171251" },
};

const CDSE_PRODUCT: Record<string, string> = {
  "2025-06-19": "S2B_MSIL2A_20250619T165849_N0511_R069_T14RQS_20250619T215706",
  "2025-03-11": "S2B_MSIL2A_20250311T170019_N0511_R069_T14RQS_20250311T221232",
  "2025-04-10": "S2B_MSIL2A_20250410T165849_N0511_R069_T14RQS_20250410T210301",
  "2025-04-20": "S2B_MSIL2A_20250420T165849_N0511_R069_T14RQS_20250420T220222",
};

function cdseScene(date: string) {
  const scene = CDSE_SCENES[date];
  const product = CDSE_PRODUCT[date];
  if (!scene || !product) throw new Error("Missing real Copernicus scene for " + date);
  const [year, month, day] = date.split("-");
  const prefix = `s3://eodata/Sentinel-2/MSI/L2A/${year}/${month}/${day}/${product}.SAFE/GRANULE/${scene.granule}/IMG_DATA`;
  const band = (name: string, res: "10m" | "20m") => `${prefix}/R${res}/T14RQS_${scene.stamp}_${name}_${res}.jp2`;
  const grid = { epsg: 32614, minX: 699960, minY: 3090240, maxX: 809760, maxY: 3200040, width: 10980, height: 10980 };
  return {
    date,
    cloud: scene.cloud,
    red: band("B04", "10m"),
    nir: band("B08", "10m"),
    blue: band("B02", "10m"),
    green: band("B03", "10m"),
    scl: band("SCL", "20m"),
    offset: -0.1,
    grid,
    sclGrid: { ...grid, width: 5490, height: 5490 },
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
    vi.mocked(searchCdseScenes).mockResolvedValue([cdseScene("2025-06-19")]);
    vi.mocked(readCdseFieldSamples).mockResolvedValue({ hasScl: true, samples: realSamples() });
    vi.mocked(searchCdsePlantingScenes).mockResolvedValue([
      cdseScene("2025-03-11"),
      cdseScene("2025-04-10"),
      cdseScene("2025-04-20"),
    ]);
    vi.mocked(readCdseSceneStats).mockImplementation(async (scene) => {
      const row = sentinelCounty.plantingSeries.find((item) => item.date === scene.date);
      if (row?.medianMsavi == null) throw new Error("Missing real planting median for " + scene.date);
      return {
        ndvi: { mean: row.medianMsavi, pixels: sentinelCounty.june.pixels.length },
        msavi: { median: row.medianMsavi, validFraction: 1 },
      };
    });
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

  it("keeps a season on Earth Search when the real county pixels can be read", async () => {
    const result = await fetchSeasonObservations(window, countyRing, 100, undefined, undefined, "canopeo");
    expect(result.observations.length).toBeGreaterThan(0);
    expect(result.observations.every((row) => row.ndvi >= 0 && row.ndvi <= 1)).toBe(true);
    expect(result.upstreamError).toBe(false);
    expect(searchCdseScenes).not.toHaveBeenCalled();
  }, 180_000);

  it("falls back to Copernicus when Earth Search fails or returns no scenes", async () => {
    stubEarthSearch({ status: 503 });
    const failed = await fetchSeasonObservations(window, countyRing, 100, undefined, undefined, "ndvi");
    expect(failed.observations.length).toBeGreaterThan(0);
    expect(failed.observations[0]?.day).toBe(96);
    expect(searchCdseScenes).toHaveBeenCalledTimes(1);

    vi.mocked(searchCdseScenes).mockClear();
    stubEarthSearch({ features: [] });
    const empty = await fetchSeasonObservations(window, countyRing, 100, undefined, undefined, "ndvi");
    expect(empty.observations[0]?.day).toBe(96);
    expect(searchCdseScenes).toHaveBeenCalledTimes(1);
  });

  it("does not call Copernicus when the fallback keys are absent", async () => {
    delete process.env.CDSE_S3_ACCESS_KEY;
    delete process.env.CDSE_S3_SECRET_KEY;
    stubEarthSearch({ features: [] });
    const result = await fetchSeasonObservations(window, countyRing, 25, undefined, undefined, "canopeo");
    expect(result.observations).toEqual([]);
    expect(searchCdseScenes).not.toHaveBeenCalled();
  });

  it("uses the entered date for the target year and still estimates earlier seasons", async () => {
    stubEarthSearch({ features: [] });
    const plantings = await resolvePlantingDates([2025], "2025-03-15", countyRing, new Map(), undefined, 40, true);
    expect(plantings.find((row) => row.year === 2025)).toEqual({ year: 2025, date: "2025-03-15", source: "entered" });
  });
});

describe("satellite timeout budgets", () => {
  it("keeps the yield route at 300 seconds and gives Copernicus JP2 reads a longer budget than Earth Search", () => {
    expect(maxDuration).toBe(300);
    expect(EARTH_SCENE_TIMEOUT_MS).toBe(25_000);
    expect(COPERNICUS_SCENE_TIMEOUT_MS).toBe(30_000);
    expect(CDSE_STAC_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
    expect(CDSE_RANGE_TIMEOUT_MS).toBeLessThanOrEqual(20_000);
    expect(CDSE_OBJECT_TIMEOUT_MS).toBeLessThanOrEqual(25_000);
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
