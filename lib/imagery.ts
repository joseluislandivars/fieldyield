import maxarIndex from "@/data/maxar-events.json";
import { catalogById } from "@/lib/catalog";
import { bboxOf, type BBox, type LngLat } from "@/lib/geo";
import {
  EARTH_SEARCH_COLLECTION,
  EARTH_SEARCH_SEARCH,
  isCogHref,
  isMaxarHref,
  isOamTileRoot,
  isSafeItemId,
  MAXAR_HOST,
  OAM_API,
  OAM_TILE_HOST,
  PLANETARY_COMPUTER_ORIGIN,
  PLANETARY_COMPUTER_SEARCH,
  TITILER_ORIGIN,
} from "@/lib/hosts";
import { portalHref, type PortalTarget } from "@/lib/portals";

const LANDSAT_FORMULA = "gamma RGB 2.7, saturation 1.5, sigmoidal RGB 15 0.55";

export type ImageryScene = {
  id: string;
  title: string;
  acquired: string | null;
  cloudPercent: number | null;
  tileTemplate: string | null;
  externalUrl: string | null;
  externalLabel: string | null;
};

export type ImagerySearch = {
  source: string;
  label: string;
  role: "tiles" | "link";
  summary: string;
  scenes: ImageryScene[];
  message: string;
};

type View = PortalTarget;

export async function searchImagery(source: string, view: View, cloudPercent: number): Promise<ImagerySearch> {
  const catalog = catalogById(source);
  if (!catalog) throw new Error("unknown");
  if (catalog.role === "link") {
    const link = portalHref(source, view);
    return {
      source,
      label: catalog.label,
      role: "link",
      summary: catalog.summary,
      scenes: link
        ? [{ id: source, title: catalog.label, acquired: null, cloudPercent: null, tileTemplate: null, externalUrl: link.href, externalLabel: link.label }]
        : [],
      message: "This is a link to the provider. FieldYield does not search or download this catalog.",
    };
  }
  try {
    if (source === "sentinel-2") return await searchStac(catalog, view, cloudPercent, "sentinel-2");
    if (source === "landsat") return await searchStac(catalog, view, cloudPercent, "landsat");
    if (source === "naip") return await searchStac(catalog, view, null, "naip");
    if (source === "sentinel-1") return await searchStac(catalog, view, null, "sentinel-1");
    if (source === "aerial") return await searchOam(catalog, view);
    if (source === "maxar-open") return searchMaxar(catalog, view);
  } catch {
    return {
      source,
      label: catalog.label,
      role: "tiles",
      summary: catalog.summary,
      scenes: [],
      message: "That catalog did not respond. The other layers are unchanged.",
    };
  }
  return empty(catalog, "That layer is not available.");
}

export async function imageryTileUpstream(source: string, item: string, z: number, x: number, y: number): Promise<string> {
  if (source !== "aerial" && !isSafeItemId(item)) throw new Error("bad item");
  if (source === "sentinel-2") {
    const href = await sentinelVisual(item);
    if (!href) throw new Error("no visual");
    const params = new URLSearchParams({ url: href });
    return `${TITILER_ORIGIN}/cog/tiles/WebMercatorQuad/${z}/${x}/${y}.png?${params.toString()}`;
  }
  if (source === "landsat") {
    const params = new URLSearchParams();
    params.append("assets", "red");
    params.append("assets", "green");
    params.append("assets", "blue");
    params.set("color_formula", LANDSAT_FORMULA);
    return `${PLANETARY_COMPUTER_ORIGIN}/api/data/v1/collections/landsat-c2-l2/items/${encodeURIComponent(item)}/tiles/WebMercatorQuad/${z}/${x}/${y}@1x.png?${params.toString()}`;
  }
  if (source === "naip") {
    const params = new URLSearchParams();
    params.set("assets", "image");
    params.set("asset_bidx", "image|1,2,3");
    return `${PLANETARY_COMPUTER_ORIGIN}/api/data/v1/collections/naip/items/${encodeURIComponent(item)}/tiles/WebMercatorQuad/${z}/${x}/${y}@1x.png?${params.toString()}`;
  }
  if (source === "sentinel-1") {
    const params = new URLSearchParams();
    params.append("assets", "vv");
    params.append("assets", "vh");
    params.set("asset_as_band", "true");
    params.set("expression", "10*log10(vv);10*log10(vh);10*log10(vv/vh)");
    params.set("resampling", "bilinear");
    params.append("rescale", "-20,0");
    params.append("rescale", "-27,-9");
    params.append("rescale", "5,11");
    return `${PLANETARY_COMPUTER_ORIGIN}/api/data/v1/collections/sentinel-1-rtc/items/${encodeURIComponent(item)}/tiles/WebMercatorQuad/${z}/${x}/${y}@1x.png?${params.toString()}`;
  }
  if (source === "aerial") {
    const [root, ext] = item.split("|");
    if (!root || !isOamTileRoot(root)) throw new Error("bad tile");
    const suffix = ext === "png" || ext === "jpg" || ext === "jpeg" || ext === "webp" ? `.${ext}` : "";
    return `https://${OAM_TILE_HOST}/${root}/${z}/${x}/${y}${suffix}`;
  }
  if (source === "maxar-open") {
    const href = await maxarVisual(item);
    if (!href) throw new Error("no visual");
    const params = new URLSearchParams({ url: href });
    return `${TITILER_ORIGIN}/cog/tiles/WebMercatorQuad/${z}/${x}/${y}.png?${params.toString()}`;
  }
  throw new Error("no tiles");
}

async function searchStac(
  catalog: NonNullable<ReturnType<typeof catalogById>>,
  view: View,
  cloudPercent: number | null,
  source: "sentinel-2" | "landsat" | "naip" | "sentinel-1",
): Promise<ImagerySearch> {
  const profile = STAC[source];
  const end = new Date();
  const start = new Date(end.getTime() - 1000 * 60 * 60 * 24 * 365 * 3);
  const body: Record<string, unknown> = {
    collections: [profile.collection],
    bbox: [view.west, view.south, view.east, view.north],
    datetime: `${start.toISOString()}/${end.toISOString()}`,
    limit: 5,
    };
  if (cloudPercent != null) body.query = { "eo:cloud_cover": { lte: cloudPercent } };
  const response = await fetch(profile.endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/geo+json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("stac");
  const payload = (await response.json()) as {
    features?: { id?: string; properties?: { datetime?: string; "eo:cloud_cover"?: number } }[];
  };
  const scenes: ImageryScene[] = [];
  for (const feature of payload.features ?? []) {
    if (!feature.id || !isSafeItemId(feature.id)) continue;
    const cloud = feature.properties?.["eo:cloud_cover"];
    scenes.push({
      id: feature.id,
      title: feature.id,
      acquired: feature.properties?.datetime?.slice(0, 10) ?? null,
      cloudPercent: typeof cloud === "number" ? cloud : null,
      tileTemplate: `/api/imagery/tiles/{z}/{x}/{y}?source=${source}&item=${encodeURIComponent(feature.id)}`,
      externalUrl: null,
      externalLabel: null,
    });
  }
  scenes.sort((a, b) => (b.acquired ?? "").localeCompare(a.acquired ?? ""));
  return {
    source,
    label: catalog.label,
    role: "tiles",
    summary: catalog.summary,
    scenes: scenes.slice(0, 5),
    message: scenes.length === 0 ? "No scene in this view for the current cloud limit and the last 3 years." : "Newest scenes. Select one to draw it on the map.",
  };
}

const STAC = {
  "sentinel-2": { endpoint: EARTH_SEARCH_SEARCH, collection: "sentinel-2-c1-l2a" },
  landsat: { endpoint: PLANETARY_COMPUTER_SEARCH, collection: "landsat-c2-l2" },
  naip: { endpoint: PLANETARY_COMPUTER_SEARCH, collection: "naip" },
  "sentinel-1": { endpoint: PLANETARY_COMPUTER_SEARCH, collection: "sentinel-1-rtc" },
} as const;

async function sentinelVisual(item: string): Promise<string | null> {
  const response = await fetch(`${EARTH_SEARCH_COLLECTION}/${encodeURIComponent(item)}`, {
    signal: AbortSignal.timeout(15_000),
    headers: { accept: "application/geo+json" },
  });
  if (!response.ok) return null;
  const feature = (await response.json()) as { assets?: { visual?: { href?: string } } };
  const href = feature.assets?.visual?.href;
  return href && isCogHref(href) ? href : null;
}

async function searchOam(catalog: NonNullable<ReturnType<typeof catalogById>>, view: View): Promise<ImagerySearch> {
  const url = new URL(OAM_API);
  url.searchParams.set("bbox", [view.west, view.south, view.east, view.north].join(","));
  url.searchParams.set("limit", "5");
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error("oam");
  const payload = (await response.json()) as {
    results?: {
      _id?: string;
      title?: string;
      acquisition_start?: string;
      properties?: { tms?: string };
    }[];
  };
  const scenes: ImageryScene[] = [];
  for (const record of payload.results ?? []) {
    const tiles = oamTiles(record.properties?.tms);
    const browse = new URL("https://imagery.hotosm.org/browse");
    browse.searchParams.set("lat", view.lat.toFixed(5));
    browse.searchParams.set("lon", view.lng.toFixed(5));
    browse.searchParams.set("zoom", String(Math.max(5, Math.min(16, Math.round(view.zoom)))));
    scenes.push({
      id: tiles ? `${tiles.root}|${tiles.ext}` : record._id || "oam",
      title: record.title?.trim() || "Community upload",
      acquired: record.acquisition_start?.slice(0, 10) ?? null,
      cloudPercent: null,
      tileTemplate: tiles ? `/api/imagery/tiles/{z}/{x}/{y}?source=aerial&item=${encodeURIComponent(`${tiles.root}|${tiles.ext}`)}` : null,
      externalUrl: browse.toString(),
      externalLabel: "Open OpenAerialMap",
    });
  }
  const withTiles = scenes.filter((scene) => scene.tileTemplate);
  const chosen = withTiles.length > 0 ? withTiles : scenes.slice(0, 1);
  return {
    source: "aerial",
    label: catalog.label,
    role: "tiles",
    summary: catalog.summary,
    scenes: chosen.slice(0, 3),
    message:
      chosen.length === 0
        ? "No community upload in this view."
        : withTiles.length === 0
          ? "An upload is listed, but it has no map tiles. Open it on OpenAerialMap."
          : "Community tiles for this view.",
  };
}

function searchMaxar(catalog: NonNullable<ReturnType<typeof catalogById>>, view: View): ImagerySearch {
  const events = (maxarIndex.events as unknown as MaxarEvent[])
    .filter((event) => intersects(event.bbox, [view.west, view.south, view.east, view.north]))
    .slice(0, 5);
  const scenes: ImageryScene[] = events.map((event) => ({
    id: event.id,
    title: event.title,
    acquired: event.end?.slice(0, 10) ?? event.start?.slice(0, 10) ?? null,
    cloudPercent: null,
    tileTemplate: isSafeItemId(event.id) ? `/api/imagery/tiles/{z}/{x}/{y}?source=maxar-open&item=${encodeURIComponent(event.id)}` : null,
    externalUrl: event.collectionUrl.startsWith(`https://${MAXAR_HOST}/`)
      ? `https://radiantearth.github.io/stac-browser/#/external/${encodeURIComponent(event.collectionUrl)}`
      : null,
    externalLabel: "Open event catalog",
  }));
  return {
    source: "maxar-open",
    label: catalog.label,
    role: "tiles",
    summary: catalog.summary,
    scenes,
    message:
      scenes.length === 0
        ? "No Maxar Open Data disaster event meets this view. This is not Maxar's commercial archive."
        : "Disaster-response events. Tiles load when the event publishes a visual image. Commercial Maxar is the separate link.",
  };
}

async function maxarVisual(eventId: string): Promise<string | null> {
  const event = (maxarIndex.events as unknown as MaxarEvent[]).find((entry) => entry.id === eventId);
  if (!event || !isMaxarHref(event.collectionUrl)) return null;
  const collection = await readJson<{ links?: { rel?: string; href?: string }[] }>(event.collectionUrl);
  const childHref = resolveMaxar(collection.links?.find((link) => link.rel === "child")?.href, event.collectionUrl);
  if (!childHref) return null;
  const child = await readJson<{ links?: { rel?: string; href?: string }[] }>(childHref);
  const itemHref = resolveMaxar(child.links?.find((link) => link.rel === "item")?.href, childHref);
  if (!itemHref) return null;
  const item = await readJson<{ assets?: { visual?: { href?: string } } }>(itemHref);
  const visual = item.assets?.visual?.href;
  if (!visual) return null;
  const href = new URL(visual, itemHref).href;
  return isMaxarHref(href) ? href : null;
}

function resolveMaxar(href: string | undefined, base: string): string | null {
  if (!href) return null;
  const url = new URL(href, base).href;
  return isMaxarHref(url) ? url : null;
}

async function readJson<T>(href: string): Promise<T> {
  const response = await fetch(href, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error("maxar");
  return (await response.json()) as T;
}

function oamTiles(tms: string | undefined): { root: string; ext: string } | null {
  if (!tms) return null;
  const match = tms.match(/^https:\/\/tiles\.openaerialmap\.org\/([A-Za-z0-9]{8,64}\/\d{1,3}\/[a-f0-9-]{16,64})\/\{z\}\/\{x\}\/\{y\}(?:\.(png|jpe?g|webp))?$/);
  if (!match?.[1] || !isOamTileRoot(match[1])) return null;
  return { root: match[1], ext: match[2] ?? "" };
}

function intersects(event: [number, number, number, number], view: BBox): boolean {
  return event[0] < view[2] && event[2] > view[0] && event[1] < view[3] && event[3] > view[1];
}

function empty(catalog: NonNullable<ReturnType<typeof catalogById>>, message: string): ImagerySearch {
  return { source: catalog.id, label: catalog.label, role: catalog.role, summary: catalog.summary, scenes: [], message };
}

type MaxarEvent = {
  id: string;
  title: string;
  bbox: [number, number, number, number];
  start: string | null;
  end: string | null;
  collectionUrl: string;
};

export function viewFromRing(ring: LngLat[], zoom: number): View {
  const [west, south, east, north] = bboxOf(ring);
  return { west, south, east, north, lng: (west + east) / 2, lat: (south + north) / 2, zoom };
}
