import { kml } from "@tmcw/togeojson";
import { asFieldRing, closeRing, ringAreaKm2, UserError, type LngLat } from "@/lib/geo";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_CORNERS = 180;

export type ParsedField = {
  ring: LngLat[];
  name: string | null;
  warning: string | null;
};

export async function parseFieldFile(file: File): Promise<ParsedField> {
  if (file.size <= 0) throw new UserError("The file is empty.");
  if (file.size > MAX_FILE_BYTES) throw new UserError("Files need to be 20 MB or smaller.");
  const name = file.name.toLowerCase();
  if (name.endsWith(".geojson") || name.endsWith(".json")) return fieldFromGeoJSONText(await file.text());
  if (name.endsWith(".kml")) return fieldFromKmlText(await file.text());
  if (name.endsWith(".kmz") || name.endsWith(".zip")) return fieldFromZip(await file.arrayBuffer(), name.endsWith(".kmz"));
  throw new UserError("Use a GeoJSON, KML, KMZ, or zipped shapefile.");
}

export function fieldFromGeoJSONText(text: string): ParsedField {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new UserError("This GeoJSON file could not be read.");
  }
  return fieldFromUnknown(parsed);
}

export function fieldFromKmlText(text: string): ParsedField {
  if (typeof DOMParser === "undefined") throw new UserError("This KML file could not be read.");
  const document = new DOMParser().parseFromString(text, "text/xml");
  if (document.getElementsByTagName("parsererror").length > 0) throw new UserError("This KML file could not be read.");
  return fieldFromUnknown(kml(document));
}

export function fieldFromUnknown(value: unknown): ParsedField {
  const collected: LngLat[][] = [];
  let name: string | null = null;
  let skipped = 0;
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (!node || typeof node !== "object") return;
    const record = node as {
      type?: string;
      geometry?: unknown;
      features?: unknown[];
      geometries?: unknown[];
      coordinates?: unknown;
      properties?: Record<string, unknown> | null;
    };
    if (record.type === "FeatureCollection" && Array.isArray(record.features)) {
      record.features.forEach(visit);
      return;
    }
    if (record.type === "Feature") {
      name = name ?? featureName(record.properties);
      visit(record.geometry);
      return;
    }
    if (record.type === "GeometryCollection" && Array.isArray(record.geometries)) {
      record.geometries.forEach(visit);
      return;
    }
    if (record.type === "Polygon" && Array.isArray(record.coordinates)) {
      const ring = exterior(record.coordinates[0]);
      if (ring) collected.push(ring);
      return;
    }
    if (record.type === "MultiPolygon" && Array.isArray(record.coordinates)) {
      for (const polygon of record.coordinates) {
        if (!Array.isArray(polygon)) continue;
        const ring = exterior(polygon[0]);
        if (ring) collected.push(ring);
      }
      return;
    }
    if (record.type === "Point" || record.type === "LineString" || record.type === "MultiLineString" || record.type === "MultiPoint") {
      skipped += 1;
    }
  };
  visit(value);
  if (collected.length === 0) {
    throw new UserError(skipped > 0 ? "No polygon was found. Points and lines cannot define a field." : "No polygon was found in this file.");
  }
  const ranked = collected
    .map((ring) => ({ ring: simplifyRing(closeRing(ring), MAX_CORNERS), area: ringAreaKm2(closeRing(ring)) }))
    .sort((a, b) => b.area - a.area);
  let chosen: LngLat[] | null = null;
  let lastError: UserError | null = null;
  for (const candidate of ranked) {
    try {
      chosen = asFieldRing({ type: "Polygon", coordinates: [candidate.ring] });
      break;
    } catch (error) {
      lastError = error instanceof UserError ? error : new UserError("The field outline could not be used.");
    }
  }
  if (!chosen) throw lastError ?? new UserError("The field outline could not be used.");
  const warnings: string[] = [];
  if (collected.length > 1) warnings.push("Only the largest polygon was used as the field.");
  if (skipped > 0) warnings.push("Points and lines in the file were ignored.");
  return { ring: chosen, name, warning: warnings.length > 0 ? warnings.join(" ") : null };
}

async function fieldFromZip(buffer: ArrayBuffer, forceKml: boolean): Promise<ParsedField> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(buffer).catch(() => {
    throw new UserError("This archive could not be opened. Shapefiles need to be a zip of the component files.");
  });
  const paths = Object.keys(zip.files).filter((path) => !zip.files[path]?.dir);
  const kmlPath = paths.find((path) => path.toLowerCase().endsWith(".kml"));
  const shpPath = paths.find((path) => path.toLowerCase().endsWith(".shp"));
  if (!forceKml && shpPath) {
    const missing = [".shp", ".dbf", ".shx"].filter((extension) => !paths.some((path) => path.toLowerCase().endsWith(extension)));
    if (missing.length > 0) throw new UserError(`The shapefile zip is missing ${missing.join(", ")}. Include the .shp, .dbf, .shx, and .prj files.`);
    const shp = (await import("shpjs")).default as (data: ArrayBuffer) => Promise<unknown>;
    const geojson = await shp(buffer).catch(() => {
      throw new UserError("The shapefile could not be read. Export it as WGS84 (EPSG:4326) and zip the component files.");
    });
    const parsed = fieldFromUnknown(geojson);
    return {
      ...parsed,
      warning: [parsed.warning, "If the shapefile included a .prj, coordinates were reprojected to longitude and latitude when possible."].filter(Boolean).join(" "),
    };
  }
  if (kmlPath) {
    const file = zip.file(kmlPath);
    if (!file) throw new UserError("The KML inside the archive could not be read.");
    return fieldFromKmlText(await file.async("string"));
  }
  throw new UserError(forceKml ? "This KMZ archive does not contain a KML file." : "This zip does not contain a shapefile or KML. Include the .shp, .dbf, and .shx files.");
}

function exterior(value: unknown): LngLat[] | null {
  if (!Array.isArray(value) || value.length < 3) return null;
  const ring: LngLat[] = [];
  for (const pair of value) {
    if (!Array.isArray(pair) || pair.length < 2) return null;
    const lng = Number(pair[0]);
    const lat = Number(pair[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    ring.push([lng, lat]);
  }
  return ring;
}

function featureName(properties: Record<string, unknown> | null | undefined): string | null {
  if (!properties) return null;
  for (const key of ["name", "Name", "NAME", "title", "id"]) {
    const value = properties[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 120);
  }
  return null;
}

function simplifyRing(ring: LngLat[], maxPoints: number): LngLat[] {
  const open = samePoint(ring[0], ring[ring.length - 1]) ? ring.slice(0, -1) : ring.slice();
  if (open.length <= maxPoints) return closeRing(open);
  let tolerance = 0.00001;
  let current = open;
  while (current.length > maxPoints && tolerance < 1) {
    current = douglasPeucker(current, tolerance);
    tolerance *= 2;
  }
  if (current.length > maxPoints) {
    const sampled: LngLat[] = [];
    const step = current.length / maxPoints;
    for (let index = 0; index < maxPoints; index += 1) sampled.push(current[Math.floor(index * step)] as LngLat);
    current = sampled;
  }
  return closeRing(current);
}

function douglasPeucker(points: LngLat[], tolerance: number): LngLat[] {
  if (points.length < 3) return points;
  let farthest = 0;
  let index = 0;
  const start = points[0] as LngLat;
  const end = points[points.length - 1] as LngLat;
  for (let cursor = 1; cursor < points.length - 1; cursor += 1) {
    const distance = perpendicularDistance(points[cursor] as LngLat, start, end);
    if (distance > farthest) {
      farthest = distance;
      index = cursor;
    }
  }
  if (farthest <= tolerance) return [start, end];
  const left = douglasPeucker(points.slice(0, index + 1), tolerance);
  const right = douglasPeucker(points.slice(index), tolerance);
  return [...left.slice(0, -1), ...right];
}

function perpendicularDistance(point: LngLat, start: LngLat, end: LngLat): number {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const length = Math.hypot(dx, dy);
  if (length === 0) return Math.hypot(point[0] - start[0], point[1] - start[1]);
  return Math.abs(dy * point[0] - dx * point[1] + end[0] * start[1] - end[1] * start[0]) / length;
}

function samePoint(a: LngLat | undefined, b: LngLat | undefined): boolean {
  return Boolean(a && b && a[0] === b[0] && a[1] === b[1]);
}
