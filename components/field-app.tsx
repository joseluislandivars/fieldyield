"use client";

import { FileUp, Images, Layers, Minus, Pentagon, Plus, Search } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { MapView, type MapApi } from "@/components/map-view";
import { BASEMAP_OPTIONS, type BasemapId } from "@/lib/basemaps";
import { CATALOGS } from "@/lib/catalog";
import { effectivePlantingDate, isIsoDate, parseIncludedYears, pastYieldYears, type YearPlanting } from "@/lib/dates";
import { parseFieldFile } from "@/lib/files";
import { ringAcres, interpretQuery, UserError, type LngLat } from "@/lib/geo";
import {
  formatAcres,
  formatCloudPercent,
  formatDays,
  formatLbsPerAcre,
  formatNdvi,
  formatThroughDay,
  formatVersusFieldAverage,
} from "@/lib/format";
import type { Estimate, SeasonCurve } from "@/lib/yield";

type Place = { id: string; label: string; detail: string; lng: number; lat: number };

type ImageryScene = {
  id: string;
  title: string;
  acquired: string | null;
  cloudPercent: number | null;
  tileTemplate: string | null;
  externalUrl: string | null;
  externalLabel: string | null;
};

type ImageryResult = {
  label: string;
  role: "tiles" | "link";
  summary: string;
  scenes: ImageryScene[];
  message: string;
};

type YieldPayload = {
  dataSource: "sentinel-2" | "sample";
  sampleReason: string | null;
  plantingDate: string;
  plantingDates: YearPlanting[];
  seasonDays: number;
  cloudPercent: number;
  areaAcres: number;
  fetchNotes: string[];
  seasonSpans: { year: number; kind: "current" | "prior"; start: string; end: string }[];
  estimate: Estimate;
};

const COLORS = ["#0071e3", "#8e8e93", "#30a14e", "#bf5af2", "#ff9f0a", "#ff375f"];

export function FieldApp() {
  const mapApi = useRef<MapApi | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [basemap, setBasemap] = useState<BasemapId>("satellite");
  const [query, setQuery] = useState("");
  const [places, setPlaces] = useState<Place[]>([]);
  const [searchNote, setSearchNote] = useState("");
  const [flyTo, setFlyTo] = useState<{ lng: number; lat: number } | null>(null);
  const [flyToken, setFlyToken] = useState(0);
  const [fitRing, setFitRing] = useState<LngLat[] | null>(null);
  const [fitToken, setFitToken] = useState(0);
  const [drawing, setDrawing] = useState(false);
  const [ring, setRing] = useState<LngLat[] | null>(null);
  const [plantingDate, setPlantingDate] = useState(defaultPlanting);
  const [lastValidPlantingDate, setLastValidPlantingDate] = useState(defaultPlanting);
  const [seasonDays, setSeasonDays] = useState("150");
  const [includedYears, setIncludedYears] = useState("");
  const [cloudPercent, setCloudPercent] = useState(25);
  const [yields, setYields] = useState<Record<number, string>>({});
  const [menu, setMenu] = useState<"basemap" | "imagery" | "upload" | null>(null);
  const [layerNote, setLayerNote] = useState("");
  const [scenes, setScenes] = useState<ImageryScene[]>([]);
  const [tileTemplate, setTileTemplate] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<YieldPayload | null>(null);

  const seasonPlantingDate = effectivePlantingDate(plantingDate, lastValidPlantingDate);
  const years = useMemo(() => pastYieldYears(seasonPlantingDate, includedYears), [seasonPlantingDate, includedYears]);
  const acres = ring ? ringAcres(ring) : null;

  async function searchPlaces(text: string) {
    const interpreted = interpretQuery(text);
    if (interpreted.type === "coordinates") {
      setPlaces([]);
      setSearchNote(`Latitude ${interpreted.lat.toFixed(5)} degrees, longitude ${interpreted.lng.toFixed(5)} degrees.`);
      go(interpreted.lng, interpreted.lat);
      return;
    }
    if (interpreted.type === "invalid-coordinates") {
      setPlaces([]);
      setSearchNote(interpreted.message);
      return;
    }
    setSearchNote("");
    if (text.trim().length < 2) {
      setPlaces([]);
      return;
    }
    const response = await fetch(`/api/geocode?q=${encodeURIComponent(text.trim())}`);
    const body = (await response.json()) as { places?: Place[]; error?: string };
    setPlaces(body.places ?? []);
    if (body.error) setSearchNote(body.error);
  }

  function go(lng: number, lat: number) {
    setFlyTo({ lng, lat });
    setFlyToken((token) => token + 1);
    setPlaces([]);
  }

  async function openLayer(source: string) {
    setMenu("imagery");
    setLayerNote("Looking up that layer…");
    setScenes([]);
    const mapBounds = currentBounds(ring, flyTo);
    const response = await fetch("/api/imagery/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...mapBounds, source, cloudPercent, zoom: 13 }),
    });
    const body = (await response.json()) as ImageryResult & { error?: string };
    if (!response.ok) {
      setLayerNote(body.error ?? "That layer did not load.");
      setTileTemplate(null);
      return;
    }
    setLayerNote(`${body.label}. ${body.message} ${body.summary}`);
    setScenes(body.scenes);
    const firstTiles = body.scenes.find((scene) => scene.tileTemplate);
    setTileTemplate(firstTiles?.tileTemplate ?? null);
  }

  async function estimate() {
    setError("");
    if (!isIsoDate(plantingDate)) {
      setError("Enter a planting date.");
      return;
    }
    try {
      parseIncludedYears(includedYears);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Those years could not be used.");
      return;
    }
    if (!ring) {
      setError("Draw the field on the map first.");
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const response = await fetch("/api/yield", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          polygon: { type: "Polygon", coordinates: [ring] },
          plantingDate,
          seasonDays: Number(seasonDays),
          cloudPercent,
          includedYears,
          yields: years.map((year) => ({
            year,
            lbsPerAcre: yields[year]?.trim() ? Number(yields[year]) : null,
          })),
        }),
      });
      const body = (await response.json()) as YieldPayload & { error?: string };
      if (!response.ok) {
        setError(body.error ?? "The estimate did not finish.");
        return;
      }
      setResult(body);
    } catch {
      setError("The estimate did not finish. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function useFile(file: File) {
    setMenu(null);
    setError("");
    try {
      const parsed = await parseFieldFile(file);
      setDrawing(false);
      setRing(parsed.ring);
      setFitRing(parsed.ring);
      setFitToken((token) => token + 1);
      setSearchNote(parsed.warning ?? (parsed.name ? `Using ${parsed.name} as the field.` : "Using the uploaded boundary as the field."));
    } catch (caught) {
      setSearchNote(caught instanceof UserError || caught instanceof Error ? caught.message : "The file could not be used.");
    }
  }

  const reading = interpretQuery(query);
  const coordinateHint = reading.type === "coordinates" ? `${reading.lat.toFixed(2)}°, ${reading.lng.toFixed(2)}°` : "lat, lon";

  return (
    <main>
      <MapView
        basemap={basemap}
        drawing={drawing}
        ring={ring}
        tileTemplate={tileTemplate}
        flyToken={flyToken}
        flyTo={flyTo}
        fitToken={fitToken}
        fitRing={fitRing}
        onReady={(api) => {
          mapApi.current = api;
        }}
        onComplete={(next) => {
          setRing(next);
          setDrawing(false);
        }}
      />
      <div className="map-chrome">
        <form
          className="search-pill glass"
          onSubmit={(event) => {
            event.preventDefault();
            void searchPlaces(query);
          }}
        >
          <Search className="h-4 w-4 shrink-0" aria-hidden style={{ color: "#6e6e73" }} />
          <input
            aria-label="Search places or coordinates"
            placeholder="Search places or coordinates"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              const interpreted = interpretQuery(event.target.value);
              if (interpreted.type === "coordinates") {
                setSearchNote(`Latitude ${interpreted.lat.toFixed(5)} degrees, longitude ${interpreted.lng.toFixed(5)} degrees.`);
              } else if (interpreted.type === "invalid-coordinates") {
                setSearchNote(interpreted.message);
              } else {
                setSearchNote("");
              }
            }}
          />
          <span className="coord-hint">{coordinateHint}</span>
          {places.length > 0 || searchNote ? (
            <div className="places glass">
              {searchNote ? <p className="note" style={{ padding: "8px 12px" }}>{searchNote}</p> : null}
              {places.map((place) => (
                <button
                  key={place.id}
                  type="button"
                  onClick={() => {
                    setQuery(place.label);
                    setSearchNote(`${place.label}. ${place.detail}. Latitude ${place.lat.toFixed(5)} degrees, longitude ${place.lng.toFixed(5)} degrees.`);
                    go(place.lng, place.lat);
                  }}
                >
                  <strong>{place.label}</strong>
                  <span className="note"> {place.detail}</span>
                </button>
              ))}
            </div>
          ) : null}
        </form>
        <div className="toolbar">
          <div className="tool-group glass" role="group" aria-label="Zoom">
            <button type="button" className="tool" data-tip="Zoom in" aria-label="Zoom in" onClick={() => mapApi.current?.zoomIn()}>
              <Plus className="h-4 w-4" />
            </button>
            <button type="button" className="tool" data-tip="Zoom out" aria-label="Zoom out" onClick={() => mapApi.current?.zoomOut()}>
              <Minus className="h-4 w-4" />
            </button>
          </div>
          <div className="tool-group glass" role="group" aria-label="Field tools">
            <button type="button" className="tool" data-tip="Map style" aria-label="Map style" aria-pressed={menu === "basemap"} onClick={() => setMenu((current) => current === "basemap" ? null : "basemap")}>
              <Layers className="h-4 w-4" />
            </button>
            <button type="button" className="tool" data-tip={drawing ? "Cancel drawing" : "Draw a field"} aria-label={drawing ? "Cancel drawing" : "Draw a field"} aria-pressed={drawing} onClick={() => { setDrawing((value) => !value); setMenu(null); if (!drawing) setRing(null); }}>
              <Pentagon className="h-4 w-4" />
            </button>
            <button type="button" className="tool" data-tip="Upload an area" aria-label="Upload an area" aria-pressed={menu === "upload"} onClick={() => setMenu((current) => current === "upload" ? null : "upload")}>
              <FileUp className="h-4 w-4" />
            </button>
            <button type="button" className="tool" data-tip="Imagery" aria-label="Imagery" aria-pressed={menu === "imagery"} onClick={() => setMenu((current) => current === "imagery" ? null : "imagery")}>
              <Images className="h-4 w-4" />
            </button>
            {menu === "basemap" ? (
              <div className="popover glass" role="menu" aria-label="Map style">
                {BASEMAP_OPTIONS.map((option) => (
                  <button key={option.id} type="button" className="menu-item" role="menuitemradio" aria-checked={basemap === option.id} onClick={() => { setBasemap(option.id); setMenu(null); }}>
                    {option.label}
                  </button>
                ))}
              </div>
            ) : null}
            {menu === "upload" ? (
              <div className="popover glass">
                <p className="text-sm" style={{ fontWeight: 600 }}>Boundary</p>
                <p className="help">GeoJSON, KML, KMZ, or zipped shapefile.</p>
                <button type="button" className="primary" style={{ marginTop: 12, width: "100%" }} onClick={() => fileRef.current?.click()}>Choose file</button>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".geojson,.json,.kml,.kmz,.zip,application/json,application/geo+json,application/zip"
                  className="hidden"
                  style={{ display: "none" }}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void useFile(file);
                  }}
                />
              </div>
            ) : null}
            {menu === "imagery" ? (
              <div className="popover glass">
                <p className="help">On the map</p>
                {CATALOGS.filter((catalog) => catalog.role === "tiles").map((catalog) => (
                  <button key={catalog.id} type="button" className="menu-item" onClick={() => void openLayer(catalog.id)}>{catalog.label}</button>
                ))}
                <p className="help" style={{ marginTop: 8 }}>Opens another site</p>
                {CATALOGS.filter((catalog) => catalog.role === "link").map((catalog) => (
                  <button key={catalog.id} type="button" className="menu-item" onClick={() => void openLayer(catalog.id)}>{catalog.label}</button>
                ))}
                {layerNote ? <p className="help">{layerNote}</p> : null}
                {scenes.map((scene) => (
                  <div key={scene.id} style={{ marginTop: 8 }}>
                    <button type="button" className="menu-item" onClick={() => setTileTemplate(scene.tileTemplate)} disabled={!scene.tileTemplate}>{scene.title}</button>
                    <p className="note">
                      {scene.acquired ? `Acquired ${scene.acquired}. ` : ""}
                      {scene.cloudPercent != null ? `Scene cloud cover ${formatCloudPercent(scene.cloudPercent)}. ` : ""}
                      {scene.tileTemplate ? "Shown as map tiles." : "No tiles. Use the link."}
                    </p>
                    {scene.externalUrl && scene.externalLabel ? <a href={scene.externalUrl} target="_blank" rel="noreferrer">{scene.externalLabel}</a> : null}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
          {drawing ? <p className="hint-pill glass">Click corners. Click the first corner again, or double-click, to close the field.</p> : null}
          {acres != null ? (
            <div className="area-pill glass">
              <span>Field · {formatAcres(acres)}</span>
              <button type="button" style={{ color: "#6e6e73" }} onClick={() => { setDrawing(false); setRing(null); setFitRing(null); }}>Clear</button>
            </div>
          ) : null}
        </div>
      </div>
      <div className="sheet-frame">
      <section className="results-sheet glass" aria-label="Yield estimate">
        <h1>Lint yield estimate</h1>
        <p className="help">The result is an estimate only, in pounds of lint per acre. Dr. Juan A. Landivar developed the method.</p>
        <label className="field">
          Planting date
          <input
            type="date"
            value={plantingDate}
            onChange={(event) => {
              const value = event.target.value;
              setPlantingDate(value);
              if (isIsoDate(value)) setLastValidPlantingDate(value);
            }}
          />
        </label>
        <p className="help">Day 0 is this date, and only for the year you enter. Each other included year gets a planting date from Sentinel-2 MSAVI2. If that estimate cannot be made, that year uses this month and day. February 29 uses February 28 in a year without that day.</p>
        <label className="field">
          Years to include
          <input value={includedYears} placeholder="2020, 2022, 2024, 2026" onChange={(event) => setIncludedYears(event.target.value)} />
        </label>
        <p className="help">Leave blank for this season and the previous five. Years you list are the earlier seasons for the field average. This season still comes from the planting date if you leave that year out. Yield is still an estimate only. Method by Dr. Juan A. Landivar.</p>
        <label className="field">
          Season length (days)
          <input inputMode="numeric" value={seasonDays} onChange={(event) => setSeasonDays(event.target.value)} />
        </label>
        <p className="help">150 days is a rough Texas cotton season, not a required length. Each included year runs from its own planting date through this many days.</p>
        <label className="field">
          Cloud cover limit ({formatCloudPercent(cloudPercent)})
          <input type="range" min={0} max={100} value={cloudPercent} onChange={(event) => setCloudPercent(Number(event.target.value))} />
        </label>
        <p className="help">Yield dates cloudier than this percent are dropped. Planting-date estimates use a wider scene list, then keep vegetation and bare-soil pixels.</p>
        <h2>Past harvested yields, optional</h2>
        <p className="help">Leave these blank if you do not know the harvest. The percent above or below the field average still shows, using only the years that are included. You never type the season average NDVI.</p>
        {years.map((year) => (
          <label className="field" key={year}>
            {year} harvested lint yield (lbs/acre)
            <input
              inputMode="decimal"
              placeholder="lbs/acre"
              value={yields[year] ?? ""}
              onChange={(event) => setYields((current) => ({ ...current, [year]: event.target.value }))}
            />
          </label>
        ))}
        <button type="button" className="primary" onClick={() => void estimate()} disabled={busy}>
          {busy ? "Reading satellite dates…" : "Estimate lint yield"}
        </button>
        {busy ? <p className="help">This reads Sentinel-2 to estimate planting dates and lint yield for the included years. It can take a minute. The answer will be in lbs/acre.</p> : null}
        {error ? <p className="banner">{error}</p> : null}
        {result ? <Results payload={result} /> : (
          <div className="stat">
            <div className="stat-label">Predicted lint yield</div>
            <div className="stat-value">— <span className="stat-unit">lbs/acre</span></div>
            <p className="help">Draw or upload a field, then estimate. The comparison to the field average will be a percent, including mid-season, even if past yields are blank.</p>
          </div>
        )}
      </section>
      </div>
    </main>
  );
}

function Results({ payload }: { payload: YieldPayload }) {
  const estimate = payload.estimate;
  const percent = estimate.percent;
  const through = estimate.percentThroughDay;
  return (
    <div>
      {payload.dataSource === "sample" ? <p className="banner">{payload.sampleReason}</p> : null}
      <div className="stat">
        <div className="stat-label">Predicted lint yield</div>
        <div className="stat-value">
          {estimate.predictedLbsPerAcre == null ? "Not available" : formatLbsPerAcre(estimate.predictedLbsPerAcre)}
        </div>
        <p className="help">Pounds of lint per acre. This is an estimate only. Method by Dr. Juan A. Landivar.</p>
      </div>
      <div className="stat">
        <div className="stat-label">Compared with the field average</div>
        <div className="stat-value">
          {percent == null || through == null ? "Not available" : formatVersusFieldAverage(percent)}
        </div>
        <p className="help">
          {percent == null || through == null
            ? estimate.percentUnavailable
            : `${formatVersusFieldAverage(percent)}, ${formatThroughDay(through)}. This uses modeled NDVI only. It does not use harvested yields.`}
        </p>
        <p className="help">
          The field average is the mean modeled NDVI of the earlier seasons on the same days after planting.
          {estimate.earlierSeasonsFailed.length > 0
            ? ` ${estimate.earlierSeasonsFit} earlier seasons had a curve. These did not: ${estimate.earlierSeasonsFailed.join(", ")}.`
            : ` All ${estimate.earlierSeasonsFit} earlier seasons with a curve are included.`}
        </p>
      </div>
      <div className="stat">
        <div className="stat-label">Season average NDVI</div>
        <div className="stat-value">{estimate.currentRAvg == null ? "Not available" : formatNdvi(estimate.currentRAvg)}</div>
        <p className="help">
          This is the average modeled NDVI on the 5-day grid through {formatDays(payload.seasonDays)}. It is calculated, not typed.
          The yield equation uses this number. It is not the percent above or below the field average.
        </p>
      </div>
      {estimate.yieldComparison ? <YieldComparison estimate={estimate} comparison={estimate.yieldComparison} /> : null}
      <p className="help">{equationText(estimate)}</p>
      {estimate.refitNote ? <p className="help">{estimate.refitNote}</p> : null}
      {estimate.extrapolated && estimate.lastObservationDay != null ? (
        <p className="help">
          The last clear date is {formatDays(estimate.lastObservationDay)} after planting. The predicted yield still follows the curve out to {formatDays(payload.seasonDays)}. The percent uses only days with satellite data, {estimate.percentThroughDay == null ? "and is not available" : formatThroughDay(estimate.percentThroughDay)}.
        </p>
      ) : null}
      <p className="note">
        Cloud cover limit {formatCloudPercent(payload.cloudPercent)}. Outline area {formatAcres(payload.areaAcres)}. Entered planting date {payload.plantingDate}. Season length {formatDays(payload.seasonDays)}.
      </p>
      {payload.fetchNotes.map((note) => <p key={note} className="note">{note}</p>)}
      <h2>Modeled NDVI by season</h2>
      <CurveChart curves={estimate.curves} seasonDays={payload.seasonDays} />
      <SeasonTable curves={estimate.curves} plantings={payload.plantingDates} spans={payload.seasonSpans} />
      <h2>5-day comparison</h2>
      <div className="table-scroll">
        <table className="dense">
          <caption className="note">Each step is 5 days after planting. Δ is this year minus the earlier-year mean. % diff is that gap as a percent. — is outside the percent.</caption>
          <thead>
            <tr>
              <th className="num">DAP</th>
              <th className="num">This yr</th>
              <th className="num">Mean</th>
              <th className="num">Δ</th>
              <th className="num">% diff</th>
            </tr>
          </thead>
          <tbody>
            {estimate.series.map((point) => (
              <tr key={point.day}>
                <td className="num">{point.day}</td>
                <td className="num">{ndviDigits(point.currentNdvi)}</td>
                <td className="num">{ndviDigits(point.earlierMeanNdvi)}</td>
                <td className="num">{deltaDigits(point.currentNdvi, point.earlierMeanNdvi)}</td>
                <td className="num">{percentDiff(point.ratio, point.includedInPercent)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SeasonTable({
  curves,
  plantings,
  spans,
}: {
  curves: SeasonCurve[];
  plantings: YearPlanting[];
  spans: { year: number; start: string; end: string }[];
}) {
  return (
    <div className="table-scroll">
      <table className="dense">
        <thead>
          <tr>
            <th>Year</th>
            <th>Planting</th>
            <th>Season</th>
            <th className="num">Clear</th>
            <th className="num">Fit</th>
            <th className="num">Avg NDVI</th>
          </tr>
        </thead>
        <tbody>
          {curves.map((curve) => {
            const planting = plantings.find((row) => row.year === curve.year);
            const span = spans.find((row) => row.year === curve.year);
            return (
              <tr key={curve.year} title={curve.reason ?? undefined}>
                <td>
                  {curve.year}
                  {curve.kind === "current" ? <span className="current-mark">Current</span> : null}
                </td>
                <td>{plantingCell(planting)}</td>
                <td>{span ? seasonRange(span.start, span.end) : "—"}</td>
                <td className="num">{curve.clearDates}</td>
                <td className="num">{curve.ok && curve.r2 != null ? curve.r2.toFixed(2) : "—"}</td>
                <td className="num">{curve.ok && curve.rAvg != null ? curve.rAvg.toFixed(3) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function plantingCell(planting: YearPlanting | undefined): string {
  if (!planting) return "—";
  if (planting.source === "estimated") return `${planting.date} (MSAVI2)`;
  if (planting.source === "fallback") return `${planting.date} (Fallback)`;
  return `${planting.date} (Entered)`;
}

function seasonRange(start: string, end: string): string {
  if (start.slice(0, 4) === end.slice(0, 4)) return `${shortDate(start)} – ${shortDate(end)}`;
  return `${shortDate(start)} – ${shortDate(end)} ${end.slice(0, 4)}`;
}

function shortDate(iso: string): string {
  const month = Number(iso.slice(5, 7));
  const day = Number(iso.slice(8, 10));
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${names[month - 1] ?? ""} ${day}`;
}

function ndviDigits(value: number | null): string {
  return value == null ? "—" : value.toFixed(3);
}

function deltaDigits(current: number | null, mean: number | null): string {
  if (current == null || mean == null) return "—";
  const delta = current - mean;
  const text = Math.abs(delta).toFixed(3);
  if (Math.abs(delta) < 0.0005) return "0.000";
  return delta > 0 ? `+${text}` : `−${text}`;
}

function percentDiff(ratio: number | null, included: boolean): string {
  if (ratio == null || !included) return "—";
  const percent = (ratio - 1) * 100;
  if (Math.abs(percent) < 0.05) return "0%";
  const digits = Math.abs(percent) >= 10 ? 0 : 1;
  const text = Math.abs(percent).toFixed(digits);
  return percent > 0 ? `+${text}%` : `−${text}%`;
}

function YieldComparison({
  estimate,
  comparison,
}: {
  estimate: Estimate;
  comparison: NonNullable<Estimate["yieldComparison"]>;
}) {
  const countLabel = comparison.enteredCount === 1 ? "harvested yield you entered" : "harvested yields you entered";
  return (
    <div className="stat">
      <div className="stat-label">Average of the {comparison.enteredCount} {countLabel}</div>
      <div className="stat-value">{formatLbsPerAcre(comparison.averageLbsPerAcre)}</div>
      <p className="help">
        {estimate.predictedLbsPerAcre == null || comparison.relation == null || comparison.differenceLbsPerAcre == null
          ? "The predicted yield is not available to compare."
          : `The predicted yield is ${comparison.relation} this average by ${formatLbsPerAcre(Math.abs(comparison.differenceLbsPerAcre))}. This average uses only the lbs/acre values you entered.`}
      </p>
    </div>
  );
}

function equationText(estimate: Estimate): string {
  const { a, b, c, source } = estimate.equation;
  const name = source === "refit" ? "Refit from the harvested yields you entered" : "Dr. Landivar's comparison equation";
  return `${name}: predicted lint yield (lbs/acre) = ${formatCoefficient(a)} × (season average NDVI)² + ${formatCoefficient(b)} × (season average NDVI) + ${formatCoefficient(c)}. The workbook does not store a more precise equation than the rounded video coefficients.`;
}

function formatCoefficient(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return rounded.toLocaleString("en-US");
}

function CurveChart({ curves, seasonDays }: { curves: SeasonCurve[]; seasonDays: number }) {
  const width = 420;
  const height = 252;
  const left = 58;
  const right = 16;
  const top = 18;
  const bottom = 46;
  const plotRight = width - right;
  const plotBottom = height - bottom;
  const spanDays = Math.max(seasonDays, 1);
  const values = curves.flatMap((curve) => curve.grid.map((point) => point.ndvi)).filter((value): value is number => value != null);
  const yMin = Math.min(0, ...values, 0);
  const yMax = Math.max(1, ...values, 0.2);
  const ySpan = yMax - yMin || 1;
  const xOf = (day: number) => left + (day / spanDays) * (plotRight - left);
  const yOf = (ndvi: number) => plotBottom - ((ndvi - yMin) / ySpan) * (plotBottom - top);
  const xTicks = dayTicks(spanDays);
  const yTicks = decimalTicks(yMin, yMax, ySpan <= 0.6 ? 0.1 : 0.2);
  const plotted = curves.flatMap((curve, index) => {
    const points = curve.grid.filter((point) => point.ndvi != null).map((point) => `${xOf(point.day)},${yOf(point.ndvi ?? 0)}`).join(" ");
    if (!points) return [];
    return [{ curve, color: COLORS[index % COLORS.length] ?? "#0071e3", points, bold: curve.kind === "current" }];
  });
  const meanPoints = meanNdviPoints(plotted.map((series) => series.curve))
    .map((point) => `${xOf(point.day)},${yOf(point.ndvi)}`)
    .join(" ");
  return (
    <figure className="chart-block">
      <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Modeled NDVI against days after planting">
        {yTicks.map((tick) => (
          <line key={`grid-${tick}`} x1={left} x2={plotRight} y1={yOf(tick)} y2={yOf(tick)} stroke="#e6e6ea" strokeWidth={1} />
        ))}
        <line x1={left} y1={top} x2={left} y2={plotBottom} stroke="#1d1d1f" strokeWidth={1} />
        <line x1={left} y1={plotBottom} x2={plotRight} y2={plotBottom} stroke="#1d1d1f" strokeWidth={1} />
        {yTicks.map((tick) => (
          <g key={`y-${tick}`}>
            <line x1={left - 5} x2={left} y1={yOf(tick)} y2={yOf(tick)} stroke="#1d1d1f" strokeWidth={1} />
            <text x={left - 8} y={yOf(tick)} textAnchor="end" dominantBaseline="middle" fontSize="11" fill="#6e6e73">{tick.toFixed(1)}</text>
          </g>
        ))}
        {xTicks.map((tick) => (
          <g key={`x-${tick}`}>
            <line x1={xOf(tick)} x2={xOf(tick)} y1={plotBottom} y2={plotBottom + 5} stroke="#1d1d1f" strokeWidth={1} />
            <text x={xOf(tick)} y={plotBottom + 18} textAnchor="middle" fontSize="11" fill="#6e6e73">{tick}</text>
          </g>
        ))}
        <text x={16} y={top + (plotBottom - top) / 2} textAnchor="middle" fontSize="11" fill="#6e6e73" transform={`rotate(-90 16 ${top + (plotBottom - top) / 2})`}>NDVI</text>
        <text x={left + (plotRight - left) / 2} y={height - 8} textAnchor="middle" fontSize="11" fill="#6e6e73">Days after planting</text>
        {plotted.map((series) => (
          <polyline key={series.curve.year} fill="none" stroke={series.color} strokeWidth={series.bold ? 2.5 : 1.4} strokeLinejoin="round" strokeLinecap="round" points={series.points} />
        ))}
        {meanPoints ? (
          <polyline fill="none" stroke="#1d1d1f" strokeWidth={1.75} strokeDasharray="6 4" strokeLinejoin="miter" strokeLinecap="butt" points={meanPoints} />
        ) : null}
      </svg>
      <ul className="chart-legend">
        {plotted.map((series) => (
          <li key={series.curve.year} className={series.bold ? "is-current" : undefined}>
            <svg width="22" height="10" aria-hidden="true">
              <line x1="1" y1="5" x2="21" y2="5" stroke={series.color} strokeWidth={series.bold ? 2.5 : 1.4} strokeLinecap="round" />
            </svg>
            <span>{series.curve.year}</span>
          </li>
        ))}
        {meanPoints ? (
          <li>
            <svg width="22" height="10" aria-hidden="true">
              <line x1="1" y1="5" x2="21" y2="5" stroke="#1d1d1f" strokeWidth={1.75} strokeDasharray="6 4" strokeLinecap="butt" />
            </svg>
            <span>Mean (all years)</span>
          </li>
        ) : null}
      </ul>
    </figure>
  );
}

/** Mean modeled NDVI at each day. Hidden unless two or more years have a curve. */
function meanNdviPoints(curves: SeasonCurve[]): { day: number; ndvi: number }[] {
  const modeled = curves.filter((curve) => curve.grid.some((point) => point.ndvi != null));
  if (modeled.length < 2) return [];
  const byDay = new Map<number, number[]>();
  for (const curve of modeled) {
    for (const point of curve.grid) {
      if (point.ndvi == null) continue;
      const samples = byDay.get(point.day) ?? [];
      samples.push(point.ndvi);
      byDay.set(point.day, samples);
    }
  }
  return [...byDay.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([day, samples]) => ({ day, ndvi: samples.reduce((sum, value) => sum + value, 0) / samples.length }));
}

function dayTicks(seasonDays: number): number[] {
  const end = Math.max(Math.round(seasonDays), 1);
  const step = end <= 70 ? 10 : end <= 140 ? 20 : 30;
  const ticks: number[] = [];
  for (let day = 0; day <= end; day += step) ticks.push(day);
  if (ticks[ticks.length - 1] !== end) ticks.push(end);
  return ticks;
}

function decimalTicks(min: number, max: number, step: number): number[] {
  const start = Math.round(Math.floor((min + 1e-9) / step) * step * 10) / 10;
  const end = Math.round(Math.ceil((max - 1e-9) / step) * step * 10) / 10;
  const count = Math.max(0, Math.round((end - start) / step));
  return Array.from({ length: count + 1 }, (_, index) => Math.round((start + index * step) * 10) / 10);
}

function defaultPlanting(): string {
  const year = new Date().getFullYear();
  return `${year}-05-01`;
}

function currentBounds(ring: LngLat[] | null, flyTo: { lng: number; lat: number } | null) {
  if (ring && ring.length > 2) {
    const lngs = ring.map((point) => point[0]);
    const lats = ring.map((point) => point[1]);
    const pad = 0.02;
    return {
      west: Math.min(...lngs) - pad,
      south: Math.min(...lats) - pad,
      east: Math.max(...lngs) + pad,
      north: Math.max(...lats) + pad,
    };
  }
  const lng = flyTo?.lng ?? -97.75;
  const lat = flyTo?.lat ?? 27.68;
  return { west: lng - 0.08, south: lat - 0.06, east: lng + 0.08, north: lat + 0.06 };
}
