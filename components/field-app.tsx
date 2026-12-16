"use client";

import { useMemo, useState } from "react";
import { MapView } from "@/components/map-view";
import { BASEMAP_OPTIONS, type BasemapId } from "@/lib/basemaps";
import { CATALOGS } from "@/lib/catalog";
import { ringAcres, interpretQuery, type LngLat } from "@/lib/geo";
import {
  formatAcres,
  formatClearDates,
  formatCloudPercent,
  formatDays,
  formatFitR2,
  formatLbsPerAcre,
  formatNdvi,
  formatRatio,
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
  seasonDays: number;
  cloudPercent: number;
  areaAcres: number;
  fetchNotes: string[];
  seasonSpans: { year: number; kind: "current" | "prior"; start: string; end: string }[];
  estimate: Estimate;
};

const COLORS = ["#0071e3", "#8e8e93", "#30a14e", "#bf5af2", "#ff9f0a", "#ff375f"];

export function FieldApp() {
  const [basemap, setBasemap] = useState<BasemapId>("satellite");
  const [query, setQuery] = useState("");
  const [places, setPlaces] = useState<Place[]>([]);
  const [searchNote, setSearchNote] = useState("");
  const [flyTo, setFlyTo] = useState<{ lng: number; lat: number } | null>(null);
  const [flyToken, setFlyToken] = useState(0);
  const [drawing, setDrawing] = useState(false);
  const [ring, setRing] = useState<LngLat[] | null>(null);
  const [plantingDate, setPlantingDate] = useState(defaultPlanting);
  const [seasonDays, setSeasonDays] = useState("150");
  const [harvestDate, setHarvestDate] = useState("");
  const [cloudPercent, setCloudPercent] = useState(25);
  const [yields, setYields] = useState<Record<number, string>>({});
  const [layersOpen, setLayersOpen] = useState(false);
  const [layerNote, setLayerNote] = useState("");
  const [scenes, setScenes] = useState<ImageryScene[]>([]);
  const [tileTemplate, setTileTemplate] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<YieldPayload | null>(null);

  const years = useMemo(() => priorYears(plantingDate), [plantingDate]);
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
    setLayersOpen(true);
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
          harvestDate: harvestDate || null,
          cloudPercent,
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

  return (
    <main>
      <MapView
        basemap={basemap}
        drawing={drawing}
        ring={ring}
        tileTemplate={tileTemplate}
        flyToken={flyToken}
        flyTo={flyTo}
        onComplete={(next) => {
          setRing(next);
          setDrawing(false);
        }}
      />
      <div className="topbar">
        <div className="brand glass">
          <strong>FieldYield</strong>
          <span>Cotton lint yield is an estimate only. Method by Dr. Juan A. Landivar.</span>
        </div>
        <form
          className="search glass"
          onSubmit={(event) => {
            event.preventDefault();
            void searchPlaces(query);
          }}
        >
          <input
            aria-label="Search a place or coordinates"
            placeholder="Place or coordinates, latitude first"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              const interpreted = interpretQuery(event.target.value);
              if (interpreted.type === "coordinates") {
                setSearchNote(`Latitude ${interpreted.lat.toFixed(5)} degrees, longitude ${interpreted.lng.toFixed(5)} degrees.`);
              }
            }}
          />
          {searchNote ? <p className="note">{searchNote}</p> : null}
          {places.length > 0 ? (
            <div className="places">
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
      </div>
      <div className="tools">
        <div className="glass layers">
          <div className="row" role="group" aria-label="Basemap">
            {BASEMAP_OPTIONS.map((option) => (
              <button key={option.id} type="button" className="chip" aria-pressed={basemap === option.id} onClick={() => setBasemap(option.id)}>
                {option.label}
              </button>
            ))}
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <button type="button" className={drawing ? "primary" : "quiet"} aria-pressed={drawing} onClick={() => { setDrawing(true); setRing(null); }}>
              Draw field
            </button>
            <button type="button" className="quiet" onClick={() => { setDrawing(false); setRing(null); }}>
              Clear field
            </button>
            <button type="button" className="quiet" aria-pressed={layersOpen} onClick={() => setLayersOpen((open) => !open)}>
              Layers
            </button>
          </div>
          <p className="help">
            {drawing
              ? "Click corners on the map. Click the first corner again, or double-click, to close the field."
              : "The map starts in the Texas coastal bend. Search your own field. It is not a saved study field."}
          </p>
          {acres != null ? <p className="note">Outline area {formatAcres(acres)}. Acreage is not an input to the yield.</p> : null}
          {layersOpen ? (
            <div>
              <h2>On the map</h2>
              {CATALOGS.filter((catalog) => catalog.role === "tiles").map((catalog) => (
                <button key={catalog.id} type="button" className="linkish" style={{ display: "block", width: "100%", marginTop: 6 }} onClick={() => void openLayer(catalog.id)}>
                  {catalog.label}
                </button>
              ))}
              <h2>Opens another site</h2>
              {CATALOGS.filter((catalog) => catalog.role === "link").map((catalog) => (
                <button key={catalog.id} type="button" className="linkish" style={{ display: "block", width: "100%", marginTop: 6 }} onClick={() => void openLayer(catalog.id)}>
                  {catalog.label}
                </button>
              ))}
              {layerNote ? <p className="help">{layerNote}</p> : null}
              {scenes.map((scene) => (
                <div key={scene.id} style={{ marginTop: 8 }}>
                  <button type="button" className="quiet" onClick={() => setTileTemplate(scene.tileTemplate)} disabled={!scene.tileTemplate}>
                    {scene.title}
                  </button>
                  <p className="note">
                    {scene.acquired ? `Acquired ${scene.acquired}. ` : ""}
                    {scene.cloudPercent != null ? `Scene cloud cover ${formatCloudPercent(scene.cloudPercent)}. ` : ""}
                    {scene.tileTemplate ? "Shown as map tiles." : "No tiles. Use the link."}
                  </p>
                  {scene.externalUrl && scene.externalLabel ? (
                    <a href={scene.externalUrl} target="_blank" rel="noreferrer">{scene.externalLabel}</a>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>
      <section className="panel glass" aria-label="Yield estimate">
        <h1>Lint yield estimate</h1>
        <p className="help">The result is an estimate only, in pounds of lint per acre. Dr. Juan A. Landivar developed the method.</p>
        <label className="field">
          Planting date
          <input type="date" value={plantingDate} onChange={(event) => setPlantingDate(event.target.value)} />
        </label>
        <p className="help">Day 0 is the planting date. Earlier seasons reuse this month and day in each prior year. February 29 uses February 28 in years without that day.</p>
        <label className="field">
          Season length (days)
          <input inputMode="numeric" value={seasonDays} onChange={(event) => setSeasonDays(event.target.value)} />
        </label>
        <p className="help">150 days is a rough Texas cotton season, not a required length.</p>
        <label className="field">
          Harvest date, optional
          <input type="date" value={harvestDate} onChange={(event) => setHarvestDate(event.target.value)} />
        </label>
        <p className="help">If you set a harvest date, it replaces the season length. The season then runs from planting to harvest, in days.</p>
        <label className="field">
          Cloud cover limit ({formatCloudPercent(cloudPercent)})
          <input type="range" min={0} max={100} value={cloudPercent} onChange={(event) => setCloudPercent(Number(event.target.value))} />
        </label>
        <p className="help">Satellite dates cloudier than this percent are dropped. NDVI is a unitless index.</p>
        <h2>Past harvested yields, optional</h2>
        <p className="help">Leave these blank if you do not know the harvest. The percent above or below the field average still shows. Yields are only used to refit the yield equation. You never type the season average NDVI.</p>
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
        {busy ? <p className="help">This reads the field and five earlier seasons. It can take a minute. The answer will be in lbs/acre.</p> : null}
        {error ? <p className="banner">{error}</p> : null}
        {result ? <Results payload={result} /> : (
          <div className="stat">
            <div className="stat-label">Predicted lint yield</div>
            <div className="stat-value">— <span className="stat-unit">lbs/acre</span></div>
            <p className="help">Draw a field, then estimate. The comparison to the field average will be a percent, including mid-season, even if past yields are blank.</p>
          </div>
        )}
      </section>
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
      <YieldComparison estimate={estimate} />
      <p className="help">{equationText(estimate)}</p>
      {estimate.refitNote ? <p className="help">{estimate.refitNote}</p> : null}
      {estimate.extrapolated && estimate.lastObservationDay != null ? (
        <p className="help">
          The last clear date is {formatDays(estimate.lastObservationDay)} after planting. The predicted yield still follows the curve out to {formatDays(payload.seasonDays)}. The percent uses only days with satellite data, {estimate.percentThroughDay == null ? "and is not available" : formatThroughDay(estimate.percentThroughDay)}.
        </p>
      ) : null}
      <p className="note">
        Cloud cover limit {formatCloudPercent(payload.cloudPercent)}. Outline area {formatAcres(payload.areaAcres)}. Planting date {payload.plantingDate}.
      </p>
      {payload.fetchNotes.map((note) => <p key={note} className="note">{note}</p>)}
      <h2>Modeled NDVI by season</h2>
      <CurveChart curves={estimate.curves} seasonDays={payload.seasonDays} />
      <ul>
        {estimate.curves.map((curve) => (
          <li key={curve.year}>
            <SeasonLine curve={curve} />
          </li>
        ))}
      </ul>
      <h2>5-day comparison</h2>
      <div style={{ overflowX: "auto" }}>
        <table>
          <caption className="note">Each step is 5 days after planting. NDVI is unitless. The percent column is this season versus the earlier-season average.</caption>
          <thead>
            <tr>
              <th>Days after planting</th>
              <th>This season NDVI (unitless)</th>
              <th>Earlier-season average NDVI (unitless)</th>
              <th>Ratio (unitless)</th>
              <th>Versus field average</th>
            </tr>
          </thead>
          <tbody>
            {estimate.series.map((point) => (
              <tr key={point.day}>
                <td>{formatDays(point.day)}{point.includedInPercent ? "" : " (not in the percent)"}</td>
                <td>{point.currentNdvi == null ? "—" : formatNdvi(point.currentNdvi)}</td>
                <td>{point.earlierMeanNdvi == null ? "—" : formatNdvi(point.earlierMeanNdvi)}</td>
                <td>{point.ratio == null ? "—" : formatRatio(point.ratio)}</td>
                <td>{point.ratio == null ? "—" : formatVersusFieldAverage((point.ratio - 1) * 100)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SeasonLine({ curve }: { curve: SeasonCurve }) {
  if (!curve.ok || curve.rAvg == null || curve.r2 == null) return <span>{curve.reason}</span>;
  return (
    <span>
      {curve.year} {curve.kind === "current" ? "(this season)" : "(earlier season)"}: {formatClearDates(curve.clearDates)}, fit {formatFitR2(curve.r2)}, season average NDVI {formatNdvi(curve.rAvg)}.
    </span>
  );
}

function YieldComparison({ estimate }: { estimate: Estimate }) {
  const comparison = estimate.yieldComparison;
  const label = comparison.source === "entered"
    ? `Average of the ${comparison.enteredCount} harvested yields you entered`
    : "Average yield in Dr. Landivar's comparison example, because no harvested yields were entered";
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{formatLbsPerAcre(comparison.averageLbsPerAcre)}</div>
      <p className="help">
        {estimate.predictedLbsPerAcre == null || comparison.relation == null || comparison.differenceLbsPerAcre == null
          ? "The predicted yield is not available to compare."
          : `The predicted yield is ${comparison.relation} this average by ${formatLbsPerAcre(Math.abs(comparison.differenceLbsPerAcre))}.`}
        {comparison.source === "landivar-example"
          ? " Those example yields are 1,380, 1,509, 1,628, 640, 912, and 1,224 lbs/acre. They are not this field, and they are not the unlabeled column that averages 75."
          : " This average uses only the lbs/acre values you entered."}
      </p>
    </div>
  );
}

function equationText(estimate: Estimate): string {
  const { a, b, c, source } = estimate.equation;
  const name = source === "refit" ? "Refit from the harvested yields you entered" : "Dr. Landivar's comparison equation";
  return `${name}: predicted lint yield (lbs/acre) = ${formatCoefficient(a)} × (season average NDVI)² + ${formatCoefficient(b)} × (season average NDVI) + ${formatCoefficient(c)}. Season average NDVI is unitless. The workbook does not store a more precise equation than the rounded video coefficients.`;
}

function formatCoefficient(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return rounded.toLocaleString("en-US");
}

function CurveChart({ curves, seasonDays }: { curves: SeasonCurve[]; seasonDays: number }) {
  const width = 360;
  const height = 180;
  const pad = 28;
  const values = curves.flatMap((curve) => curve.grid.map((point) => point.ndvi)).filter((value): value is number => value != null);
  const min = Math.min(0, ...values, 0);
  const max = Math.max(1, ...values, 0.2);
  const xOf = (day: number) => pad + (day / Math.max(seasonDays, 1)) * (width - pad - 8);
  const yOf = (ndvi: number) => height - pad - ((ndvi - min) / (max - min)) * (height - pad - 8);
  return (
    <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Modeled NDVI, unitless, against days after planting">
      <text x={pad} y={14} fontSize="11" fill="#6e6e73">NDVI (unitless)</text>
      <text x={width - 120} y={height - 6} fontSize="11" fill="#6e6e73">Days after planting</text>
      {curves.map((curve, index) => {
        const points = curve.grid.filter((point) => point.ndvi != null).map((point) => `${xOf(point.day)},${yOf(point.ndvi ?? 0)}`).join(" ");
        if (!points) return null;
        return <polyline key={curve.year} fill="none" stroke={COLORS[index % COLORS.length]} strokeWidth={curve.kind === "current" ? 2.5 : 1.4} points={points} />;
      })}
    </svg>
  );
}

function priorYears(plantingDate: string): number[] {
  const year = Number(plantingDate.slice(0, 4));
  if (!Number.isFinite(year)) return [];
  return [1, 2, 3, 4, 5].map((offset) => year - offset);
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
