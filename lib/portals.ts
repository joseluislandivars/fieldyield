export type PortalTarget = {
  lng: number;
  lat: number;
  zoom: number;
  west: number;
  south: number;
  east: number;
  north: number;
};

const COPERNICUS = "https://browser.dataspace.copernicus.eu/";
const EARTH_EXPLORER = "https://earthexplorer.usgs.gov/criteria";
const PLANET = "https://www.planet.com/explorer/";

export function portalHref(source: string, target: PortalTarget): { href: string; label: string } | null {
  if (source === "copernicus-dataspace") {
    const url = new URL(COPERNICUS);
    url.searchParams.set("lat", target.lat.toFixed(5));
    url.searchParams.set("lng", target.lng.toFixed(5));
    url.searchParams.set("zoom", String(Math.max(0, Math.min(18, Math.round(target.zoom)))));
    url.searchParams.set("datasetId", "S2_L2A_CDAS");
    url.searchParams.set("layerId", "1_TRUE_COLOR");
    return { href: url.toString(), label: "Open Copernicus Browser" };
  }
  if (source === "usgs-earthexplorer") {
    const filter = JSON.stringify([
      [round5(target.south), round5(target.west)],
      [round5(target.south), round5(target.east)],
      [round5(target.north), round5(target.east)],
      [round5(target.north), round5(target.west)],
      [round5(target.south), round5(target.west)],
    ]);
    const params = new URLSearchParams({ node: "EE", dataset_name: "landsat_ot_c2_l2", aoiFilter: filter });
    return { href: `${EARTH_EXPLORER}/${params.toString()}`, label: "Open EarthExplorer" };
  }
  if (source === "planet" || source === "skysat") {
    const types = source === "planet" ? "PSScene" : "SkySatCollect,SkySatScene";
    const segments = [
      "center",
      `${target.lng.toFixed(3)},${target.lat.toFixed(3)}`,
      "zoom",
      String(Math.max(0, Math.min(22, Math.round(target.zoom)))),
      "types",
      types,
    ];
    return { href: `${PLANET}#/${segments.map((segment) => encodeURIComponent(segment)).join("/")}`, label: "Open Planet Explorer" };
  }
  if (source === "maxar") return { href: "https://xpress.maxar.com/", label: "Open Maxar Discover" };
  if (source === "airbus") return { href: "https://data.oneatlas.airbus.com/", label: "Open Airbus OneAtlas" };
  return null;
}

function round5(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}
