import { guardApi } from "@/lib/api-access";
import { DEFAULT_CLOUD_PERCENT } from "@/lib/format";
import { searchImagery } from "@/lib/imagery";
import { catalogById } from "@/lib/catalog";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const denial = await guardApi(request, "imagery");
  if (denial) return denial;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "The layer request could not be read." }, { status: 400 });
  }
  if (!body || typeof body !== "object") return Response.json({ error: "The layer request is missing." }, { status: 400 });
  const record = body as Record<string, unknown>;
  const source = typeof record.source === "string" ? record.source : "";
  if (!catalogById(source)) return Response.json({ error: "Choose a layer from the list." }, { status: 400 });
  const west = Number(record.west);
  const south = Number(record.south);
  const east = Number(record.east);
  const north = Number(record.north);
  const zoom = Number(record.zoom ?? 12);
  if (![west, south, east, north].every(Number.isFinite) || Math.abs(south) > 90 || Math.abs(north) > 90 || Math.abs(west) > 180 || Math.abs(east) > 180) {
    return Response.json({ error: "The map view is not valid." }, { status: 400 });
  }
  if (east <= west || north <= south) return Response.json({ error: "Zoom to the field before loading a layer." }, { status: 400 });
  if (east - west > 3 || north - south > 3) {
    return Response.json({ error: "Zoom in closer. Layers search the current map view, not a whole state." }, { status: 400 });
  }
  const cloudPercent = Number(record.cloudPercent ?? DEFAULT_CLOUD_PERCENT);
  const cloud = Number.isFinite(cloudPercent) ? Math.min(100, Math.max(0, cloudPercent)) : DEFAULT_CLOUD_PERCENT;
  const result = await searchImagery(source, {
    west,
    south,
    east,
    north,
    lng: (west + east) / 2,
    lat: (south + north) / 2,
    zoom: Number.isFinite(zoom) ? zoom : 12,
  }, cloud);
  return Response.json(result, { headers: { "cache-control": "private, no-store" } });
}
