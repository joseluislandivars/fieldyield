const COG_HOSTS = new Set([
  "e84-earth-search-sentinel-data.s3.us-west-2.amazonaws.com",
  "sentinel-cogs.s3.us-west-2.amazonaws.com",
  "maxar-opendata.s3.amazonaws.com",
]);

export const EARTH_SEARCH_SEARCH = "https://earth-search.aws.element84.com/v1/search";
export const CDSE_STAC_SEARCH = "https://stac.dataspace.copernicus.eu/v1/search";
export const CDSE_S3_ENDPOINT = "https://eodata.dataspace.copernicus.eu";
export const CDSE_S3_BUCKET = "eodata";
export const EARTH_SEARCH_COLLECTION = "https://earth-search.aws.element84.com/v1/collections/sentinel-2-c1-l2a/items";
export const PLANETARY_COMPUTER_SEARCH = "https://planetarycomputer.microsoft.com/api/stac/v1/search";
export const PLANETARY_COMPUTER_ORIGIN = "https://planetarycomputer.microsoft.com";
export const TITILER_ORIGIN = "https://titiler.xyz";
export const PHOTON_ORIGIN = "https://photon.komoot.io";
export const OAM_API = "https://api.openaerialmap.org/meta";
export const OAM_TILE_HOST = "tiles.openaerialmap.org";
export const MAXAR_HOST = "maxar-opendata.s3.amazonaws.com";

export function isCogHref(value: string): boolean {
  return hostIs(value, COG_HOSTS);
}

export function isMaxarHref(value: string): boolean {
  return hostIs(value, new Set([MAXAR_HOST]));
}

export function isOamTileRoot(root: string): boolean {
  return /^[A-Za-z0-9]{8,64}\/\d{1,3}\/[a-f0-9-]{16,64}$/.test(root);
}

export function isSafeItemId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,180}$/.test(id);
}

export function isTileIndex(z: number, x: number, y: number): boolean {
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) return false;
  if (z < 0 || z > 22 || x < 0 || y < 0) return false;
  const size = 2 ** z;
  return x < size && y < size;
}

function hostIs(value: string, hosts: Set<string>): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    if (url.username || url.password) return false;
    return hosts.has(url.hostname);
  } catch {
    return false;
  }
}
