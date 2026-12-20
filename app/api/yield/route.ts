import { guardApi } from "@/lib/api-access";
import { chicagoToday, daysBetween, isIsoDate, parseIncludedYears, seasonYears, windowsFromPlantings } from "@/lib/dates";
import { MAX_YIELD } from "@/lib/yield-units";
import { DEFAULT_CLOUD_PERCENT } from "@/lib/format";
import { asFieldRing, ringAcres, UserError } from "@/lib/geo";
import type { SceneCache } from "@/lib/planting";
import { sampleSeasons } from "@/lib/sample";
import { fetchSeasonObservations, resolvePlantingDates, type SeasonProgress } from "@/lib/sentinel";
import { estimateFromObservations, nassCropFor, readYieldAccept, type SeasonInput, type YieldDefaultSet } from "@/lib/yield";
import { readPlantingLag } from "@/lib/planting";
import { parseVegetationIndex, type VegetationIndex } from "@/lib/vegetation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// 300s is the highest duration this host can be given without a published higher cap.
export const maxDuration = 300;

export async function POST(request: Request) {
  const denial = await guardApi(request, "yield");
  if (denial) return denial;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "The estimate request could not be read." }, { status: 400 });
  }
  let input: YieldRequest;
  try {
    input = parseBody(body);
  } catch (error) {
    if (error instanceof UserError) return Response.json({ error: error.message }, { status: 400 });
    return Response.json({ error: "The estimate could not be completed." }, { status: 500 });
  }
  const mode = readYieldAccept(request.headers.get("accept"));
  if (mode === "json") {
    try {
      return Response.json(await runYield(input), { headers: { "cache-control": "private, no-store" } });
    } catch (error) {
      if (error instanceof UserError) return Response.json({ error: error.message }, { status: 400 });
      return Response.json({ error: "The estimate could not be completed." }, { status: 500 });
    }
  }
  return streamYield(input, mode);
}

function streamYield(input: YieldRequest, mode: "ndjson" | "sse"): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (value: unknown) => {
        const json = JSON.stringify(value);
        controller.enqueue(encoder.encode(mode === "sse" ? `data: ${json}\n\n` : `${json}\n`));
      };
      try {
        const years = seasonYears(input.plantingDate, input.includedYears);
        const plantingSteps = years.length * 2;
        const total = plantingSteps + years.length;
        let done = 0;
        send({ type: "progress", percent: 0 });
        const onProgress: SeasonProgress = () => {
          done += 1;
          send({ type: "progress", percent: Math.min(100, Math.round((done / Math.max(total, 1)) * 100)) });
        };
        const payload = await runYield(input, onProgress);
        send({ type: "progress", percent: 100 });
        send({ type: "result", ...payload });
      } catch (error) {
        const message = error instanceof UserError ? error.message : "The estimate could not be completed.";
        send({ type: "error", error: message });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": mode === "sse" ? "text/event-stream; charset=utf-8" : "application/x-ndjson; charset=utf-8",
      "cache-control": "private, no-store, no-transform",
      "x-accel-buffering": "no",
    },
  });
}

async function runYield(input: YieldRequest, onProgress?: SeasonProgress) {
  const years = seasonYears(input.plantingDate, input.includedYears);
  const targetYear = years.find((row) => row.kind === "current")?.year ?? Number(input.plantingDate.slice(0, 4));
  const cache: SceneCache = new Map();
  const plantings = await resolvePlantingDates(years.map((row) => row.year), input.plantingDate, input.ring, cache, onProgress, input.plantingLagDays, input.useEnteredDate);
  const resolved = plantings.find((row) => row.year === targetYear && isIsoDate(row.date));
  const plantingDate = resolved?.date ?? input.plantingDate;
  const windows = windowsFromPlantings(plantings, input.seasonDays, targetYear);
  const fetched = await Promise.all(
    windows.map(async (window) => {
      const result = await fetchSeasonObservations(window, input.ring, input.cloudPercent, cache, onProgress, input.vegetationIndex);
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
    yieldDefault: input.yieldDefault,
    crop: input.crop,
    vegetationIndex: input.vegetationIndex,
    todayDaysAfterPlanting: daysBetween(plantingDate, chicagoToday()),
  });
  return {
    dataSource,
    sampleReason: dataSource === "sample" ? "Sample data. Not this field." : null,
    vegetationIndex: input.vegetationIndex,
    plantingDate,
    plantingDates: plantings,
    seasonDays: input.seasonDays,
    cloudPercent: input.cloudPercent,
    areaAcres: ringAcres(input.ring),
    fetchNotes: dataSource === "sample" ? [] : fetched.flatMap((season) => (season.note ? [`${season.window.year}: ${season.note}`] : [])),
    seasonSpans: windows.map((window) => ({ year: window.year, kind: window.kind, start: window.start, end: window.end })),
    estimate,
  };
}

function parseBody(body: unknown) {
  if (!body || typeof body !== "object") throw new UserError("The estimate request is missing.");
  const record = body as Record<string, unknown>;
  const ring = asFieldRing(record.polygon);
  const plantingDate = typeof record.plantingDate === "string" ? record.plantingDate.trim() : "";
  if (!isIsoDate(plantingDate)) throw new UserError("Enter a planting date.");
  const year = Number(plantingDate.slice(0, 4));
  if (year < 2017 || year > new Date().getUTCFullYear() + 1) throw new UserError("Choose a planting year from 2017 onward.");
  const seasonDays = Number(record.seasonDays ?? 150);
  if (!Number.isFinite(seasonDays) || seasonDays < 30 || seasonDays > 300) {
    throw new UserError("Season length must be between 30 and 300 days.");
  }
  const crop = typeof record.crop === "string" && record.crop ? record.crop : "cotton";
  const plantingLagDays = readPlantingLag(crop, record.plantingLagDays);
  if (plantingLagDays == null) {
    throw new UserError(crop === "custom" ? "Custom lag must be a whole number from 1 to 120 days." : "Choose cotton, corn, soybean, sorghum, winter wheat, or custom.");
  }
  const cloudPercent = Number(record.cloudPercent ?? DEFAULT_CLOUD_PERCENT);
  if (!Number.isFinite(cloudPercent) || cloudPercent < 0 || cloudPercent > 100) {
    throw new UserError("Cloud cover must be between 0% and 100%.");
  }
  const includedYears = parseIncludedYears(typeof record.includedYears === "string" ? record.includedYears : "");
  const priorYears = new Set(
    seasonYears(plantingDate, includedYears)
      .filter((row) => row.kind === "prior")
      .map((row) => row.year),
  );
  // Match the Estimate yield guard: blank years use the selected default, so every
  // earlier season counts, but a regression still needs at least two of them.
  if (priorYears.size < 2) {
    throw new UserError("Enter at least two earlier seasons with harvested yields to estimate yield.");
  }
  const yields = parseYields(record.yields, priorYears);
  const yieldDefault = parseYieldDefault(record.yieldDefault, crop);
  const vegetationIndex = parseVegetationIndex(record.vegetationIndex);
  if (!vegetationIndex) throw new UserError("Choose Canopy Cover, ExG, GNDVI, NDVI, or MTCI.");
  const useEnteredDate = record.useEnteredPlantingDate === true;
  return { ring, plantingDate, crop, seasonDays: Math.round(seasonDays), cloudPercent, yields, includedYears, yieldDefault, vegetationIndex, plantingLagDays, useEnteredDate };
}

type YieldRequest = ReturnType<typeof parseBody>;

function parseYieldDefault(value: unknown, crop: string): YieldDefaultSet {
  if (value == null || value === "") return "reference_field";
  if (value === "reference_field") return value;
  if (value === "texas_nass") {
    if (!nassCropFor(crop)) throw new UserError("Choose a Texas NASS preset for this crop, or Field.");
    return value;
  }
  throw new UserError("Choose a Texas NASS preset or Field.");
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
    if (!Number.isFinite(lbsPerAcre) || lbsPerAcre < 0 || lbsPerAcre > MAX_YIELD) {
      throw new UserError("A harvested yield must be between 0 and 8,000 lbs/acre.");
    }
    yields.push({ year, lbsPerAcre });
  }
  return yields;
}
