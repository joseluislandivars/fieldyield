export type PlaceSuggestion = {
  id: string;
  label: string;
  detail: string;
  lng: number;
  lat: number;
};

type PhotonFeature = {
  type?: string;
  geometry?: { coordinates?: number[] };
  properties?: {
    osm_id?: number;
    osm_type?: string;
    name?: string;
    housenumber?: string;
    street?: string;
    city?: string;
    state?: string;
    country?: string;
    type?: string;
  };
  features?: PhotonFeature[];
};

export function photonPlaces(payload: PhotonFeature): PlaceSuggestion[] {
  const features = payload.type === "FeatureCollection" ? payload.features ?? [] : [payload];
  return features.flatMap((feature, index) => {
    const coordinates = feature.geometry?.coordinates;
    if (!coordinates || coordinates.length < 2) return [];
    const lng = Number(coordinates[0]);
    const lat = Number(coordinates[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return [];
    const properties = feature.properties ?? {};
    const label = [properties.housenumber, properties.name].filter(Boolean).join(" ").trim() || "Unnamed place";
    const detail = [properties.street, properties.city, properties.state, properties.country]
      .filter((part): part is string => Boolean(part) && part !== properties.name)
      .filter((part, index, all) => all.indexOf(part) === index)
      .join(", ");
    return [{
      id: `${properties.osm_type ?? "x"}:${properties.osm_id ?? index}`,
      label,
      detail: detail || properties.type || "Place",
      lng,
      lat,
    }];
  });
}
