import { AsyncLocalStorage } from "node:async_hooks";

// Isolate concurrent requests, years and providers, including nested GeoTIFF and S3 reads.
export type Provider = "Earth Search" | "Copernicus" | "NASA HLS";
export type Activity = { year: number; phase: "planting" | "season"; provider: Provider };
type Context = {
  signal: AbortSignal;
  report?: (activity: Activity) => void;
  metrics?: { scenes: number; tokenMs: number; tokenReady?: boolean; expired: number; added?: number };
  deadline?: number;
};
const context = new AsyncLocalStorage<Context>();

export function satelliteSignal(ms?: number) {
  const parent = context.getStore()?.signal;
  if (!ms) return parent;
  const local = AbortSignal.timeout(ms);
  return parent ? AbortSignal.any([parent, local]) : local;
}

export function satelliteMetrics() { return context.getStore()?.metrics; }

// Abort network operations and also settle work whose decoder ignores cancellation.
export async function bounded<T>(ms: number, task: () => Promise<T>, parent = context.getStore()?.signal, report = context.getStore()?.report): Promise<T> {
  parent?.throwIfAborted();
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(new DOMException("Satellite deadline", "TimeoutError")), ms);
  let stop: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([cancelled, context.run({ ...context.getStore(), signal, report }, task)]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop!);
  }
}

// Stop individual reads just before the provider deadline so completed dates survive.
export async function readScene<T>(ms: number, task: () => Promise<T>): Promise<T> {
  const scope = context.getStore();
  const remaining = scope?.deadline ? scope.deadline - Date.now() - 500 : ms;
  try {
    if (remaining <= 0) throw new DOMException("Scene budget exhausted", "TimeoutError");
    return await bounded(Math.min(ms, remaining), task);
  } catch (error) {
    if (scope?.metrics && error instanceof Error && error.name === "TimeoutError") scope.metrics.expired++;
    throw error;
  }
}

export async function providerRead<T>(activity: Activity, ms: number, task: () => Promise<T>, fallback: T): Promise<T> {
  const parent = context.getStore();
  parent?.signal.throwIfAborted();
  parent?.report?.(activity);
  const start = Date.now();
  const metrics = { scenes: 0, tokenMs: 0, expired: 0 };
  let outcome = "complete";
  try {
    return await bounded(ms, async () => context.run({ ...context.getStore()!, metrics, deadline: start + ms }, task));
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "TimeoutError") {
      outcome = "failed";
      throw error;
    }
    outcome = "timeout";
    return fallback;
  } finally {
    if (metrics.expired && outcome === "complete") outcome = "partial";
    if (parent?.report) console.info("satellite", { ...activity, ...metrics, ms: Date.now() - start, outcome });
  }
}

// Spend the limited fallback reads on distinct dates in the largest uncovered intervals.
export function prioritizeScenes<T extends { date: string; cloud: number }>(
  scenes: T[], span: { start: string; end: string }, clear: string[] = [], limit = 12,
): T[] {
  const selected: T[] = [];
  const available = new Map<string, T>();
  for (const scene of scenes) {
    if (clear.includes(scene.date)) continue;
    const previous = available.get(scene.date);
    if (!previous || scene.cloud < previous.cloud) available.set(scene.date, scene);
  }
  const dates = [span.start, ...clear, span.end].map(date => Date.parse(date));
  while (available.size && selected.length < limit) {
    dates.sort((a, b) => a - b);
    const gap = (item: T) => {
      const time = Date.parse(item.date);
      const end = dates.findIndex(d => d >= time);
      return end > 0 ? dates[end] - dates[end - 1] : 0;
    };
    const next = [...available.values()].sort((a, b) => gap(b) - gap(a) || a.cloud - b.cloud)[0];
    selected.push(next);
    dates.push(Date.parse(next.date));
    available.delete(next.date);
  }
  return selected;
}
