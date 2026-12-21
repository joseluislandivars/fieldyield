import type { Observation, SeasonInput } from "@/lib/yield";

/** A smooth cotton-shaped curve used only when the satellite service fails. */
export function sampleSeasons(windows: { year: number; kind: "current" | "prior" }[]): SeasonInput[] {
  return windows.map((window, index) => ({
    year: window.year,
    kind: window.kind,
    observations: sampleObservations(index),
  }));
}

function sampleObservations(offset: number): Observation[] {
  const days = [0, 15, 30, 45, 60, 75, 90, 105, 120, 135, 150];
  return days.map((day) => {
    const peak = Math.exp(-((day - 100) ** 2) / (2 * 32 ** 2));
    const ndvi = Math.min(0.9, Math.max(0.08, 0.16 + 0.7 * peak + (offset - 2) * 0.015));
    return { day, ndvi };
  });
}
