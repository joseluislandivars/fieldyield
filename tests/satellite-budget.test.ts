import { afterEach, expect, it, vi } from "vitest";
import { bounded, prioritizeScenes, providerRead, satelliteSignal } from "@/lib/satellite-budget";
import { countySeasons } from "./calhoun";

afterEach(() => vi.useRealTimers());

it("cancels an unresponsive provider, keeping the earlier observations", async () => {
  vi.useFakeTimers();
  let signal: AbortSignal | undefined;
  const report = vi.fn();
  const activity = { year: 2023, phase: "planting", provider: "NASA HLS" } as const;
  const result = bounded(500, () => providerRead(activity, 100, async () => {
    signal = satelliteSignal();
    return new Promise<number[]>(() => {});
  }, countySeasons([2023])[0].observations.slice(0, 2).map((row) => row.day)), undefined, report);
  await vi.advanceTimersByTimeAsync(101);
  expect(await result).toEqual(countySeasons([2023])[0].observations.slice(0, 2).map((row) => row.day));
  expect(signal?.aborted).toBe(true);
  expect(report).toHaveBeenCalledWith(activity);
});

it("stops nested work on disconnect without affecting another request", async () => {
  const controller = new AbortController();
  const waiting = bounded(500, () => bounded(300, () => new Promise(() => {})), controller.signal);
  const other = bounded(500, async () => satelliteSignal());
  controller.abort();
  await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
  expect((await other)?.aborted).toBe(false);
});

it("prioritizes distinct days in long gaps across New Year before lower-cloud duplicates", () => {
  const scenes = [
    { id: "S2B_14RQS_20241201_0_L2A", date: "2024-12-01", cloud: 38.638 },
    { id: "S2A_14RQS_20241206_0_L2A", date: "2024-12-06", cloud: 72.537 },
    { id: "S2C_14RQS_20241206_1_L2A", date: "2024-12-06", cloud: 72.846 },
    { id: "S2B_14RQS_20241211_0_L2A", date: "2024-12-11", cloud: 1.356 },
    { id: "S2A_14RQS_20241216_0_L2A", date: "2024-12-16", cloud: 23.494 },
    { id: "S2C_14RQS_20241216_1_L2A", date: "2024-12-16", cloud: 23.685 },
    { id: "S2B_14RQS_20241221_0_L2A", date: "2024-12-21", cloud: 0.204 },
    { id: "S2A_14RQS_20241226_0_L2A", date: "2024-12-26", cloud: 97 },
    { id: "S2B_14RQS_20241231_0_L2A", date: "2024-12-31", cloud: 5.91 },
    { id: "S2A_14RQS_20250105_0_L2A", date: "2025-01-05", cloud: 37.338 },
    { id: "S2B_14RQS_20250110_0_L2A", date: "2025-01-10", cloud: 94.473 },
    { id: "S2A_14RQS_20250115_0_L2A", date: "2025-01-15", cloud: 99.284 },
    { id: "S2B_14RQS_20250120_0_L2A", date: "2025-01-20", cloud: 99.973 },
  ];
  const result = prioritizeScenes(scenes, { start: "2024-12-01", end: "2025-01-20" }, ["2024-12-11"], 2);
  expect(result.map((scene) => scene.id)).toEqual(["S2B_14RQS_20241221_0_L2A", "S2B_14RQS_20241231_0_L2A"]);
  const duplicates = prioritizeScenes(scenes.filter((scene) => scene.date === "2024-12-06" || scene.date === "2024-12-16" || scene.date === "2024-12-21"), { start: "2024-12-01", end: "2024-12-26" }, [], 3);
  expect(duplicates.map((scene) => scene.id)).toEqual([
    "S2B_14RQS_20241221_0_L2A",
    "S2A_14RQS_20241216_0_L2A",
    "S2A_14RQS_20241206_0_L2A",
  ]);
});
