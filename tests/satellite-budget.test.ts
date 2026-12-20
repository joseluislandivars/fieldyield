import { afterEach, expect, it, vi } from "vitest";
import { bounded, prioritizeScenes, providerRead, satelliteSignal } from "@/lib/satellite-budget";

afterEach(() => vi.useRealTimers());

it("cancels an unresponsive provider, keeping the earlier observations", async () => {
  vi.useFakeTimers();
  let signal: AbortSignal | undefined;
  const report = vi.fn();
  const activity = { year: 2023, phase: "planting", provider: "NASA HLS" } as const;
  const result = bounded(500, () => providerRead(activity, 100, async () => {
    signal = satelliteSignal();
    return new Promise<number[]>(() => {});
  }, [3, 6]), undefined, report);
  await vi.advanceTimersByTimeAsync(101);
  expect(await result).toEqual([3, 6]);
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
    { date: "2024-12-07", cloud: 0 }, { date: "2024-12-10", cloud: 0 },
    { date: "2025-01-10", cloud: 34 }, { date: "2025-01-10", cloud: 3 },
    { date: "2025-01-22", cloud: 8 },
  ];
  const result = prioritizeScenes(scenes, { start: "2024-12-01", end: "2025-02-01" }, ["2024-12-10"], 2);
  expect(result).toEqual([scenes[3], scenes[4]]);
});
