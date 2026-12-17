import { PHOTON_ORIGIN } from "@/lib/hosts";
import { photonPlaces } from "@/lib/photon";

export const dynamic = "force-dynamic";

const hits = new Map<string, number[]>();

export async function GET(request: Request) {
  if (!allow(clientKey(request), 40, 60_000)) {
    return Response.json({ error: "Too many place searches. Wait a moment and try again." }, { status: 429 });
  }
  const url = new URL(request.url);
  const language = url.searchParams.get("lang");
  const lang = language === "es" || language === "pt" ? language : "en";
  const query = url.searchParams.get("q")?.trim() ?? "";
  if (query.length < 2 || query.length > 120) return Response.json({ places: [] });
  try {
    const endpoint = `${PHOTON_ORIGIN}/api/?q=${encodeURIComponent(query)}&limit=6&lang=${lang}`;
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(8_000) });
    if (!response.ok) throw new Error("photon");
    const places = photonPlaces(await response.json()).slice(0, 6);
    return Response.json({ places }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "Place search is unavailable. Enter latitude and longitude instead." }, { status: 502 });
  }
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
