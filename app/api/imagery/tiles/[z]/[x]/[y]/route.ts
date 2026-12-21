import { guardApi } from "@/lib/api-access";
import { imageryTileUpstream } from "@/lib/imagery";
import { isTileIndex } from "@/lib/hosts";

export const dynamic = "force-dynamic";

const SOURCES = new Set(["sentinel-2", "landsat", "naip", "sentinel-1", "aerial", "maxar-open"]);

export async function GET(request: Request, context: { params: Promise<{ z: string; x: string; y: string }> }) {
  const denial = await guardApi(request, "tile");
  if (denial) return denial;
  const { z: zText, x: xText, y: yText } = await context.params;
  const z = Number(zText);
  const x = Number(xText);
  const y = Number(yText);
  if (!isTileIndex(z, x, y)) return new Response(null, { status: 400 });
  const url = new URL(request.url);
  const source = url.searchParams.get("source") ?? "";
  const item = url.searchParams.get("item") ?? "";
  if (!SOURCES.has(source) || item.length > 240) return new Response(null, { status: 400 });
  try {
    const upstream = await imageryTileUpstream(source, item, z, x, y);
    const response = await fetch(upstream, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) return new Response(null, { status: 502 });
    const type = response.headers.get("content-type") ?? "";
    if (!type.startsWith("image/")) return new Response(null, { status: 502 });
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > 5_000_000) return new Response(null, { status: 502 });
    return new Response(bytes, {
      headers: {
        "content-type": type,
        "cache-control": "private, no-store",
      },
    });
  } catch {
    return new Response(null, { status: 502 });
  }
}
