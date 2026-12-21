export type CatalogRole = "tiles" | "link";

export type Catalog = {
  id: string;
  label: string;
  role: CatalogRole;
  summary: string;
};

export const CATALOGS: Catalog[] = [
  { id: "sentinel-2", label: "Sentinel-2", role: "tiles", summary: "Public 10 meter color tiles from the scene file." },
  { id: "landsat", label: "Landsat", role: "tiles", summary: "Color tiles rendered from the public Landsat scene." },
  { id: "naip", label: "NAIP", role: "tiles", summary: "US aerial photo tiles. Many places have none for a short date range." },
  { id: "sentinel-1", label: "Sentinel-1", role: "tiles", summary: "Radar tiles. This is not a color photo." },
  { id: "aerial", label: "OpenAerialMap", role: "tiles", summary: "Community uploads. Tiles when the contributor published them, otherwise a link." },
  { id: "maxar-open", label: "Maxar Open Data", role: "tiles", summary: "Disaster-response events. Tiles when a visual image is published." },
  { id: "copernicus-dataspace", label: "Copernicus Data Space", role: "link", summary: "Official Sentinel portal. FieldYield does not search it. A free account is required there." },
  { id: "usgs-earthexplorer", label: "USGS EarthExplorer", role: "link", summary: "Official USGS catalog. FieldYield does not search it. A free account is required there." },
  { id: "planet", label: "PlanetScope", role: "link", summary: "Commercial daily imagery. Quote only. FieldYield does not search it." },
  { id: "skysat", label: "SkySat", role: "link", summary: "Commercial high-resolution imagery. Quote only. FieldYield does not search it." },
  { id: "maxar", label: "Maxar", role: "link", summary: "Commercial WorldView and GeoEye. Quote only. Separate from Maxar Open Data." },
  { id: "airbus", label: "Airbus", role: "link", summary: "Commercial Pléiades Neo and SPOT. Quote only. FieldYield does not search it." },
];

export function catalogById(id: string): Catalog | undefined {
  return CATALOGS.find((catalog) => catalog.id === id);
}
