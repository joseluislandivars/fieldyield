"use client";

import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, LayerSpecification, Map, MapMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import { messages, type Language } from "@/lib/i18n";
import { BASEMAPS, basemapStyle, type BasemapId } from "@/lib/basemaps";

maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");

type LngLat = [number, number];

export type MapApi = {
  zoomIn: () => void;
  zoomOut: () => void;
  fitRing: (ring: LngLat[]) => void;
};

type Props = {
  lang: Language;
  basemap: BasemapId;
  drawing: boolean;
  ring: LngLat[] | null;
  flyToken: number;
  flyTo: { lng: number; lat: number } | null;
  fitToken: number;
  fitRing: LngLat[] | null;
  onReady: (api: MapApi) => void;
  onComplete: (ring: LngLat[]) => void;
};

export function MapView({ lang, basemap, drawing, ring, flyToken, flyTo, fitToken, fitRing, onReady, onComplete }: Props) {
  const holder = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<Map | null>(null);
  const draftRef = useRef<LngLat[]>([]);
  const drawingRef = useRef(drawing);
  const ringRef = useRef(ring);
  const onCompleteRef = useRef(onComplete);
  const onReadyRef = useRef(onReady);

  function redraw() {
    paint(mapRef.current, draftRef.current, ringRef.current);
  }

  useEffect(() => {
    drawingRef.current = drawing;
    if (drawing) draftRef.current = [];
    redraw();
  }, [drawing]);

  useEffect(() => {
    ringRef.current = ring;
    redraw();
  }, [ring]);

  useEffect(() => {
    onCompleteRef.current = onComplete;
    onReadyRef.current = onReady;
  }, [onComplete, onReady]);

  useEffect(() => {
    if (!holder.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: holder.current,
      style: BASEMAPS.satellite,
      center: [-97.75, 27.68],
      zoom: 12,
      attributionControl: { compact: true },
    });
    map.doubleClickZoom.disable();
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: "imperial" }), "bottom-left");
    onReadyRef.current({
      zoomIn: () => map.zoomIn(),
      zoomOut: () => map.zoomOut(),
      fitRing: (next) => fit(map, next),
    });
    const collapseOnce = () => {
      if (!collapseAttribution(map)) return;
      map.off("idle", collapseOnce);
      map.off("sourcedata", collapseOnce);
    };
    map.on("load", () => {
      collapseOnce();
      paint(map, draftRef.current, ringRef.current);
    });
    map.on("idle", collapseOnce);
    map.on("sourcedata", collapseOnce);
    map.on("click", (event: MapMouseEvent) => {
      if (!drawingRef.current) return;
      const point: LngLat = [event.lngLat.lng, event.lngLat.lat];
      const draft = draftRef.current;
      const first = draft[0];
      if (first && draft.length >= 3 && near(first, point, map)) {
        const closed = [...draft, first];
        draftRef.current = [];
        drawingRef.current = false;
        ringRef.current = closed;
        paint(map, [], closed);
        onCompleteRef.current(closed);
        return;
      }
      draftRef.current = [...draft, point];
      paint(map, draftRef.current, ringRef.current);
    });
    map.on("dblclick", (event: MapMouseEvent) => {
      if (!drawingRef.current) return;
      event.preventDefault();
      const draft = draftRef.current;
      const first = draft[0];
      if (draft.length >= 3 && first) {
        const closed = [...draft, first];
        draftRef.current = [];
        drawingRef.current = false;
        ringRef.current = closed;
        paint(map, [], closed);
        onCompleteRef.current(closed);
      }
    });
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const t = messages[lang];
    mapRef.current?.getCanvas().setAttribute("aria-label", t.map);
    const credits = holder.current?.querySelector(".maplibregl-ctrl-attrib-button");
    credits?.setAttribute("aria-label", t.attribution);
    credits?.setAttribute("title", t.attribution);
  }, [lang]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.setStyle(basemapStyle(basemap, lang));
    map.once("style.load", () => paint(map, draftRef.current, ringRef.current));
  }, [basemap, lang]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !flyTo) return;
    map.flyTo({ center: [flyTo.lng, flyTo.lat], zoom: Math.max(map.getZoom(), 13) });
  }, [flyTo, flyToken]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !fitRing || fitRing.length < 3) return;
    fit(map, fitRing);
  }, [fitRing, fitToken]);

  return (
    <div className="map-shell">
      <div ref={holder} className="map-root" />
    </div>
  );
}

function collapseAttribution(map: Map): boolean {
  const attrib = map.getContainer().querySelector(".maplibregl-ctrl-attrib");
  if (!attrib?.classList.contains("maplibregl-compact")) return false;
  attrib.classList.remove("maplibregl-compact-show");
  return true;
}

function paint(map: Map | null, draft: LngLat[], ring: LngLat[] | null) {
  if (!map) return;
  if (!map.isStyleLoaded()) {
    map.once("idle", () => paint(map, draft, ring));
    return;
  }
  const line = draft.length > 1 ? draft : ring && ring.length > 1 ? ring : [];
  const polygon = ring && ring.length >= 4 ? [ring] : [];
  const corners = draft.length > 0 ? draft : ring ? ring.slice(0, -1) : [];
  setGeo(map, "field-line", {
    type: "Feature",
    properties: {},
    geometry: { type: "LineString", coordinates: line },
  });
  setGeo(map, "field-fill", {
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: polygon },
  });
  setGeo(map, "field-points", {
    type: "FeatureCollection",
    features: corners.map((position) => ({
      type: "Feature",
      properties: {},
      geometry: { type: "Point", coordinates: position },
    })),
  });
  ensureLayer(map, "field-fill", {
    id: "field-fill",
    type: "fill",
    source: "field-fill",
    paint: { "fill-color": "#0071e3", "fill-opacity": 0.18 },
  });
  ensureLayer(map, "field-line", {
    id: "field-line",
    type: "line",
    source: "field-line",
    paint: { "line-color": "#0071e3", "line-width": 2.5 },
  });
  ensureLayer(map, "field-points", {
    id: "field-points",
    type: "circle",
    source: "field-points",
    paint: {
      "circle-radius": 5,
      "circle-color": "#ffffff",
      "circle-stroke-color": "#0071e3",
      "circle-stroke-width": 2,
    },
  });
}

function setGeo(map: Map, id: string, data: GeoJSON.Feature | GeoJSON.FeatureCollection) {
  const source = map.getSource(id) as GeoJSONSource | undefined;
  if (source) source.setData(data);
  else map.addSource(id, { type: "geojson", data });
}

function ensureLayer(map: Map, id: string, layer: LayerSpecification) {
  if (!map.getLayer(id)) map.addLayer(layer);
}

function fit(map: Map, ring: LngLat[]) {
  const first = ring[0];
  if (!first) return;
  const bounds = new maplibregl.LngLatBounds(first, first);
  for (const point of ring) bounds.extend(point);
  map.fitBounds(bounds, { padding: 80, maxZoom: 16, duration: 700 });
}

function near(a: LngLat, b: LngLat, map: Map): boolean {
  const first = map.project(a);
  const next = map.project(b);
  return Math.hypot(first.x - next.x, first.y - next.y) < 14;
}
