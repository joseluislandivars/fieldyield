import { guardApi } from "@/lib/api-access";
import { PHOTON_ORIGIN } from "@/lib/hosts";
import { photonPlaces } from "@/lib/photon";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denial = await guardApi(request, "geocode");
  if (denial) return denial;
  const url = new URL(request.url);
  const language = url.searchParams.get("lang");
  const lang = language === "es" || language === "pt" ? language : "en";
  const query = url.searchParams.get("q")?.trim() ?? "";
  if (query.length < 2 || query.length > 120) return Response.json({ places: [] });
  try {
    // Photon rejects es and pt. Use the same place names as Nadir and localize countries below.
    const endpoint = `${PHOTON_ORIGIN}/api/?q=${encodeURIComponent(query)}&limit=6&lang=en`;
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(8_000) });
    if (!response.ok) throw new Error("photon");
    const places = photonPlaces(await response.json(), lang).slice(0, 6);
    return Response.json({ places }, { headers: { "cache-control": "private, no-store" } });
  } catch {
    return Response.json({ error: "Place search is unavailable. Enter latitude and longitude instead." }, { status: 502 });
  }
}
