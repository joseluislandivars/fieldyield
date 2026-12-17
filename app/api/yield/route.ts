import { chicagoToday, daysBetween, isIsoDate, parseIncludedYears, seasonYears, windowsFromPlantings } from "@/lib/dates";
import { asFieldRing, ringAcres, UserError } from "@/lib/geo";
import type { SceneCache } from "@/lib/planting";
import { sampleSeasons } from "@/lib/sample";
import { fetchSeasonObservations, resolvePlantingDates } from "@/lib/sentinel";
import { estimateFromObservations, type SeasonInput } from "@/lib/yield";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

const hits = new Map<string, number[]>();

export async function POST(request: Request) {
  if (!allow(clientKey(request), 8, 60_000)) {
    return Response.json({ error: "Too many estimates. Wait a moment and try again." }, { status: 429 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "The estimate request could not be read." }, { status: 400 });
  }
  try {
    const input = parseBody(body);
    const years = seasonYears(input.plantingDate, input.includedYears);
    const cache: SceneCache = new Map();
    const plantings = await resolvePlantingDates(years.map((row) => row.year), input.plantingDate, input.ring, cache);
    const windows = windowsFromPlantings(plantings, input.seasonDays, Number(input.plantingDate.slice(0, 4)));
    const fetched = await Promise.all(
      windows.map(async (window) => {
        const result = await fetchSeasonObservations(window, input.ring, input.cloudPercent, cache);
        return { window, ...result };
      }),
    );
    const upstreamOnly = fetched.every((season) => season.upstreamError);
    const dataSource = upstreamOnly ? "sample" : "sentinel-2";
    const seasons: SeasonInput[] =
      dataSource === "sample"
        ? sampleSeasons(windows)
        : fetched.map((season) => ({
            year: season.window.year,
            kind: season.window.kind,
            observations: season.observations,
          }));
    const estimate = estimateFromObservations({
      seasonDays: input.seasonDays,
      seasons,
      harvestedYieldsLbsPerAcre: input.yields,
      todayDaysAfterPlanting: daysBetween(input.plantingDate, chicagoToday()),
    });
    return Response.json({
      dataSource,
      sampleReason: dataSource === "sample" ? "The satellite service did not return this field. The numbers below are sample data, not this field." : null,
      plantingDate: input.plantingDate,
      plantingDates: plantings,
      seasonDays: input.seasonDays,
      cloudPercent: input.cloudPercent,
      areaAcres: ringAcres(input.ring),
      fetchNotes: dataSource === "sample" ? [] : fetched.flatMap((season) => (season.note ? [`${season.window.year}: ${season.note}`] : [])),
      seasonSpans: windows.map((window) => ({ year: window.year, kind: window.kind, start: window.start, end: window.end })),
      estimate,
    });
  } catch (error) {
    if (error instanceof UserError) return Response.json({ error: error.message }, { status: 400 });
    return Response.json({ error: "The estimate could not be completed." }, { status: 500 });
  }
}

function parseBody(body: unknown) {
  if (!body || typeof body !== "object") throw new UserError("The estimate request is missing.");
  const record = body as Record<string, unknown>;
  const ring = asFieldRing(record.polygon);
  const plantingDate = typeof record.plantingDate === "string" ? record.plantingDate : "";
  if (!isIsoDate(plantingDate)) throw new UserError("Enter a planting date.");
  const year = Number(plantingDate.slice(0, 4));
  if (year < 2017 || year > new Date().getUTCFullYear() + 1) throw new UserError("Choose a planting year from 2017 onward.");
  const seasonDays = Number(record.seasonDays ?? 150);
  if (!Number.isFinite(seasonDays) || seasonDays < 30 || seasonDays > 220) {
    throw new UserError("Season length must be between 30 and 220 days.");
  }
  const cloudPercent = Number(record.cloudPercent ?? 25);
  if (!Number.isFinite(cloudPercent) || cloudPercent < 0 || cloudPercent > 100) {
    throw new UserError("Cloud cover must be between 0 and 100 percent.");
  }
  const includedYears = parseIncludedYears(typeof record.includedYears === "string" ? record.includedYears : "");
  const priorYears = new Set(
    seasonYears(plantingDate, includedYears)
      .filter((row) => row.kind === "prior")
      .map((row) => row.year),
  );
  const yields = parseYields(record.yields, priorYears);
  return { ring, plantingDate, seasonDays: Math.round(seasonDays), cloudPercent, yields, includedYears };
}

function parseYields(value: unknown, allowed: Set<number>): { year: number; lbsPerAcre: number }[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new UserError("Past yields were not a list.");
  const yields: { year: number; lbsPerAcre: number }[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    const year = Number((row as { year?: unknown }).year);
    const raw = (row as { lbsPerAcre?: unknown }).lbsPerAcre;
    if (raw == null || raw === "") continue;
    const lbsPerAcre = Number(raw);
    if (!allowed.has(year)) continue;
    if (!Number.isFinite(lbsPerAcre) || lbsPerAcre < 0 || lbsPerAcre > 8000) {
      throw new UserError("A harvested yield must be between 0 and 8,000 lbs/acre.");
    }
    yields.push({ year, lbsPerAcre });
  }
  return yields;
}

function allow(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((time) => now - time < windowMs);
  if (recent.length >= limit) return false;
  recent.push(now);
  hits.set(key, recent);
  return true;
}

function clientKey(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}
