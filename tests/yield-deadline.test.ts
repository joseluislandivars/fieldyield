import { afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/yield/route";
import { satelliteSignal } from "@/lib/satellite-budget";
import { countyPolygon } from "./real-data";
import { countyYields } from "./calhoun";

vi.mock("@/lib/api-access", async () => {
  const { claimEstimate } = await import("@/lib/api-limits");
  return {
    guardApi: async () => null,
    reserveEstimate: async () => await claimEstimate("test", true) ?? new Response(null, { status: 429 }),
  };
});
vi.mock("@/lib/sentinel", () => ({
  resolvePlantingDates: async () => {
    const signal = satelliteSignal();
    return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));
  },
}));

function request(accept: string) {
  return new Request("http://localhost/api/yield", {
    method: "POST", headers: { accept },
    body: JSON.stringify({
      plantingDate: "2025-03-15", seasonDays: 150, includedYears: "2022,2023,2024,2025",
      yields: countyYields([2022, 2023, 2024]),
      polygon: countyPolygon,
    }),
  });
}

afterEach(() => vi.useRealTimers());

it("ends stalled NDJSON streams with a readable error and no synthetic prediction", async () => {
  vi.useFakeTimers();
  const res = await POST(request("application/x-ndjson"));
  const text = res.text();
  await vi.advanceTimersByTimeAsync(240_001);
  const lines = (await text).trim().split("\n").map(line => JSON.parse(line));
  expect(lines.length).toBeGreaterThan(10);
  expect(lines.at(-1)).toMatchObject({ type: "error", error: expect.stringContaining("too long") });
  expect(lines.some(line => line.type === "result")).toBe(false);
});

it("returns an actionable JSON timeout before the proxy closes the connection", async () => {
  vi.useFakeTimers();
  const pending = POST(request("application/json"));
  await vi.advanceTimersByTimeAsync(25_100);
  const res = await pending;
  expect(res.status).toBe(504);
  expect(await res.text()).toContain("application/x-ndjson");
});

it("holds both stream slots through completion and returns them on cancel", async () => {
  const a = await POST(request("application/x-ndjson"));
  const b = await POST(request("text/event-stream"));
  expect((await POST(request("application/json"))).status).toBe(429);
  await a.body!.cancel();
  await vi.waitFor(async () => {
    const next = await POST(request("application/x-ndjson"));
    expect(next.status).toBe(200);
    await next.body!.cancel();
  });
  await b.body!.cancel();
});
