import { guardApi, reserveEstimate } from "@/lib/api-access";
import { capCurrentSeason, chicagoToday, daysBetween, isIsoDate, parseIncludedYears, seasonYears, windowsFromPlantings } from "@/lib/dates";
import { isValidHarvestedYield, readYield, YIELD_RANGE_ERROR } from "@/lib/yield-units";
import { DEFAULT_CLOUD_PERCENT } from "@/lib/format";
import { asFieldRing, ringAcres, UserError } from "@/lib/geo";
import type { SceneCache } from "@/lib/planting";
import { bounded, type Activity } from "@/lib/satellite-budget";
import { fetchSeasonObservations, resolvePlantingDates, type SeasonProgress } from "@/lib/sentinel";
import { forecastEstimates, defaultHarvestedYield, hasYieldDefault, readYieldAccept, type SeasonInput, type YieldDefaultSet } from "@/lib/yield";
import { readPlantingLag } from "@/lib/planting";
import { parseVegetationIndex, type VegetationIndex } from "@/lib/vegetation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// 300s is the highest duration this host can be given without a published higher cap.
export const maxDuration = 300;

const timeoutMessage = "Satellite imagery took too long. Try fewer seasons or retry later.";
const jsonTimeout = "This estimate needs more time. Retry with application/x-ndjson.";
function timedOut(error: unknown) {
  return error instanceof Error && error.name === "TimeoutError";
}

export async function POST(request: Request) {
  let subject = "";
  const denial = await guardApi(request, "yield", id => { subject = id; });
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
  const release = await reserveEstimate(subject);
  if (release instanceof Response) return release;
  const mode = readYieldAccept(request.headers.get("accept"));
  if (mode === "json") {
    try {
      // Non-streaming responses have a shorter proxy deadline.
      return Response.json(await bounded(25_000, () => runYield(input), request.signal, () => {}), { headers: { "cache-control": "private, no-store" } });
    } catch (error) {
      if (timedOut(error)) return Response.json({ error: jsonTimeout }, { status: 504 });
      if (error instanceof UserError) return Response.json({ error: error.message }, { status: 400 });
      return Response.json({ error: "The estimate could not be completed." }, { status: 500 });
    } finally {
      await release();
    }
  }
  return streamYield(input, mode, request.signal, release);
}

function streamYield(input: YieldRequest, mode: "ndjson" | "sse", requestSignal: AbortSignal, release: () => Promise<void>): Response {
  const disconnect = new AbortController();
  const signal = AbortSignal.any([requestSignal, disconnect.signal]);
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    cancel() { disconnect.abort(); },
    start(controller) {
      let ended = false;
      const send = (value: unknown) => {
        if (ended || signal.aborted) return;
        const json = JSON.stringify(value);
        controller.enqueue(encoder.encode(mode === "sse" ? `data: ${json}\n\n` : `${json}\n`));
      };
      const total = seasonYears(input.plantingDate, input.includedYears).length * 3;
      let done = 0;
      let activity: Activity | undefined;
      const tick = () => send({ type: "progress", percent: Math.min(99, Math.round(done * 100 / total)), ...activity });
      const heartbeat = setInterval(tick, 10_000);
      tick();
      void bounded(240_000, () => runYield(input, () => { done++; tick(); }), signal, update => {
        activity = update;
        tick();
      }).then(payload => {
        send({ type: "progress", percent: 100 });
        send({ type: "result", ...payload });
      }).catch(error => {
        const message = timedOut(error) ? timeoutMessage : error instanceof UserError ? error.message : "The estimate could not be completed.";
        send({ type: "error", error: message });
      }).finally(async () => {
        ended = true;
        clearInterval(heartbeat);
        await release();
        if (!disconnect.signal.aborted) controller.close();
      });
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
  const today = chicagoToday();
  const through = input.asOfDate && input.asOfDate < today ? input.asOfDate : today;
  const plantings = await resolvePlantingDates(years.map((row) => row.year), input.plantingDate, input.ring, cache, onProgress, input.plantingLagDays, input.useEnteredDate, through);
  const resolved = plantings.find((row) => row.year === targetYear && isIsoDate(row.date));
  const plantingDate = resolved?.date ?? input.plantingDate;
  const windows = capCurrentSeason(windowsFromPlantings(plantings, input.seasonDays, targetYear), through);
  const fetched = await Promise.all(
    windows.map(async (window) => {
      const result = await fetchSeasonObservations(window, input.ring, input.cloudPercent, cache, onProgress, input.vegetationIndex);
      return { window, ...result };
    }),
  );
  if (fetched.every(season => season.upstreamError) || fetched.some(season => season.window.kind === "current" && season.upstreamError)) {
    throw new UserError("Satellite data could not be read. Please try again later.");
  }
  const seasons: SeasonInput[] = fetched.map(season => ({
    year: season.window.year,
    kind: season.window.kind,
    observations: season.observations,
  }));
  const { estimate, experimental } = forecastEstimates({
    seasonDays: input.seasonDays,
    seasons,
    harvestedYieldsLbsPerAcre: input.yields,
    yieldDefault: input.yieldDefault,
    crop: input.crop,
    vegetationIndex: input.vegetationIndex,
    todayDaysAfterPlanting: daysBetween(plantingDate, through),
  });
  return {
    dataSource: "sentinel-2",
    sampleReason: null,
    vegetationIndex: input.vegetationIndex,
    plantingDate,
    plantingDates: plantings,
    seasonDays: input.seasonDays,
    cloudPercent: input.cloudPercent,
    areaAcres: ringAcres(input.ring),
    fetchNotes: fetched.flatMap((season) => (season.note ? [`${season.window.year}: ${season.note}`] : [])),
    seasonSpans: windows.map((window) => ({ year: window.year, kind: window.kind, start: window.start, end: window.end })),
    estimate,
    experimental,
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
  if (includedYears?.some(value => value > year)) throw new UserError("Use only years up to the planting year.");
  const priorYears = new Set(
    seasonYears(plantingDate, includedYears)
      .filter((row) => row.kind === "prior")
      .map((row) => row.year),
  );
  if (priorYears.size < 2) {
    throw new UserError("Enter at least two earlier seasons with harvested yields to estimate yield.");
  }
  const yields = parseYields(record.yields, priorYears);
  const yieldDefault = parseYieldDefault(record.yieldDefault);
  if (yieldDefault !== "field" && !hasYieldDefault(yieldDefault, crop)) {
    throw new UserError("Texas averages require a matching crop.");
  }
  const entered = new Set(yields.map(row => row.year));
  if ([...priorYears].some(year => !entered.has(year) && !defaultHarvestedYield(year, yieldDefault, crop))) {
    throw new UserError("Enter a field yield for every earlier season of this crop.");
  }
  const vegetationIndex = parseVegetationIndex(record.vegetationIndex);
  if (!vegetationIndex) throw new UserError("Choose Canopy Cover, ExG, GNDVI, NDVI, or MTCI.");
  const useEnteredDate = record.useEnteredPlantingDate === true;
  const asOfDate = typeof record.asOfDate === "string" ? record.asOfDate.trim() : "";
  if (asOfDate && !isIsoDate(asOfDate)) throw new UserError("Enter an as-of date, or leave it blank.");
  if (asOfDate && asOfDate < plantingDate) throw new UserError("The as-of date must be on or after the planting date.");
  return { ring, plantingDate, crop, seasonDays: Math.round(seasonDays), cloudPercent, yields, includedYears, yieldDefault, vegetationIndex, plantingLagDays, useEnteredDate, asOfDate: asOfDate || null };
}

type YieldRequest = ReturnType<typeof parseBody>;

function parseYieldDefault(value: unknown): YieldDefaultSet {
  if (value == null || value === "" || value === "field") return "field";
  if (value === "texas_nass") return value;
  throw new UserError("Choose a valid yield source.");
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
    if (!allowed.has(year)) continue;
    const lbsPerAcre = typeof raw === "string" ? readYield(raw, "lbs/acre").lbsPerAcre : raw;
    if (!isValidHarvestedYield(lbsPerAcre)) throw new UserError(YIELD_RANGE_ERROR);
    yields.push({ year, lbsPerAcre });
  }
  return yields;
}
