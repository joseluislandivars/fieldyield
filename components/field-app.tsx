"use client";

import { ChevronDown, FileUp, Layers, Minus, Pentagon, Plus, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { MapView, type MapApi } from "@/components/map-view";
import { BASEMAP_OPTIONS, type BasemapId } from "@/lib/basemaps";
import { isIsoDate, parseIncludedYears, pastYieldYears, type YearPlanting } from "@/lib/dates";
import { parseFieldFile } from "@/lib/files";
import { ringAcres, interpretQuery, UserError, type LngLat } from "@/lib/geo";
import { predictionReliability } from "@/lib/reliability";
import { DEFAULT_CLOUD_PERCENT } from "@/lib/format";
import { LANGUAGES, messages, equationText, fitSummary, indexName, type Language, type Labels } from "@/lib/i18n";
import { notice, YIELD_RANGE_ERROR } from "@/lib/notices";
import {
  DEFAULT_YIELD_UNIT, MAX_YIELD, YIELD_UNITS, formatYield, readYield, yieldInput, yieldNumber,
  type YieldEntry, type YieldUnit,
} from "@/lib/yield-units";
import {
  buildNdviChart,
  downloadNdviPng,
  ndviDownloadButton,
  ndviPngFilename,
  ndviPngPixelSize,
  ndviTargetYear,
  renderNdviPngSvg,
} from "@/lib/ndvi-chart";
import { defaultHarvestedYield, type Estimate, type SeasonCurve, type YieldDefaultSet } from "@/lib/yield";
import {
  DEFAULT_VEGETATION_INDEX,
  VEGETATION_INDEXES,
  chooseVegetationIndex,
  type VegetationIndex,
} from "@/lib/vegetation";

type Place = { id: string; label: string; detail: string; lng: number; lat: number };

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
  vegetationIndex?: VegetationIndex;
};

function usePreference<T extends string>(key: string, choices: readonly T[], fallback: T) {
  const [value, setValue] = useState<T>(fallback);
  useEffect(() => {
    try {
      const stored = localStorage.getItem(key);
      const saved = choices.find(choice => choice === stored);
      if (saved) setValue(saved);
    } catch {
      // Browser storage may be blocked.
    }
  }, [key, choices]);
  function update(next: T) {
    setValue(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      // Keep the selection for this session.
    }
  }
  return [value, update] as const;
}

export function FieldApp() {
  const [lang, setLang] = usePreference<Language>("fieldyield.language", LANGUAGES, "EN");
  const [unit, setUnit] = usePreference<YieldUnit>("fieldyield.unit", YIELD_UNITS, DEFAULT_YIELD_UNIT);
  const t = messages[lang];
  useEffect(() => {
    document.documentElement.lang = t.locale;
    document.querySelector('meta[name="description"]')?.setAttribute("content", `${t.estimate} · Sentinel-2. ${t.credit}`);
  }, [t]);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 409px), (min-width: 768px) and (max-width: 879px)");
    if (!media) return;
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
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
  const [plantingDate, setPlantingDate] = useState("");
  const [seasonDays, setSeasonDays] = useState("150");
  const [includedYears, setIncludedYears] = useState("");
  const [cloudPercent, setCloudPercent] = useState(DEFAULT_CLOUD_PERCENT);
  const [yields, setYields] = useState<Record<number, YieldEntry>>({});
  const [yieldDefault, setYieldDefault] = useState<YieldDefaultSet>("texas_nass");
  const [vegetationIndex, setVegetationIndex] = useState<VegetationIndex>(DEFAULT_VEGETATION_INDEX);
  const [progress, setProgress] = useState(0);
  const [menu, setMenu] = useState<"basemap" | "upload" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [completed, setCompleted] = useState<{ request: string; payload: YieldPayload } | null>(null);

  const years = useMemo(
    () => pastYieldYears(isIsoDate(plantingDate) ? plantingDate : "", includedYears),
    [plantingDate, includedYears],
  );
  const acres = ring ? ringAcres(ring) : null;

  // Compare against exactly what was submitted, even if inputs changed while streaming.
  const history = years.map(year => ({ year, lbsPerAcre: yields[year]?.lbsPerAcre ?? null }));
  const invalidYield = history.some(({ lbsPerAcre: value }) =>
    value != null && (!Number.isFinite(value) || value < 0 || value > MAX_YIELD));
  const request = JSON.stringify({
    polygon: { type: "Polygon", coordinates: [ring] },
    plantingDate, seasonDays: Number(seasonDays), cloudPercent, includedYears,
    yieldDefault, vegetationIndex, yields: history,
  });
  const result = !invalidYield && completed?.request === request ? completed.payload : null;

  async function searchPlaces(text: string) {
    const interpreted = interpretQuery(text);
    if (interpreted.type === "coordinates") {
      setPlaces([]);
      setSearchNote("");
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
    const response = await fetch(`/api/geocode?lang=${lang.toLowerCase()}&q=${encodeURIComponent(text.trim())}`);
    const body = (await response.json()) as { places?: Place[]; error?: string };
    setPlaces(body.places ?? []);
    if (body.error) setSearchNote(body.error);
  }

  function go(lng: number, lat: number) {
    setFlyTo({ lng, lat });
    setFlyToken((token) => token + 1);
    setPlaces([]);
  }

  async function estimate() {
    setError("");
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
    if (invalidYield) {
      setError(YIELD_RANGE_ERROR);
      return;
    }
    setBusy(true);
    setProgress(0);
    setCompleted(null);
    try {
      const response = await fetch("/api/yield", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/x-ndjson" },
        body: request,
      });
      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.includes("application/x-ndjson") && !contentType.includes("text/event-stream")) {
        const body = (await response.json()) as YieldPayload & { error?: string };
        if (!response.ok) {
          setError(body.error ?? "The estimate did not finish.");
          return;
        }
        setProgress(100);
        setCompleted({ request, payload: body });
        return;
      }
      if (!response.body) {
        setError("The estimate did not finish.");
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let failed = false;
      while (!failed) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.startsWith("data:") ? line.slice(5).trim() : line.trim();
          if (!trimmed) continue;
          const event = JSON.parse(trimmed) as { type?: string; percent?: number; error?: string } & YieldPayload;
          if (event.type === "progress" && typeof event.percent === "number") setProgress(event.percent);
          if (event.type === "error") {
            setError(event.error ?? "The estimate did not finish.");
            failed = true;
          }
          if (event.type === "result") {
            setProgress(100);
            setCompleted({ request, payload: event });
          }
        }
      }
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
      setSearchNote(parsed.warning ?? "");
    } catch (caught) {
      setSearchNote(caught instanceof UserError || caught instanceof Error ? caught.message : "The file could not be used.");
    }
  }

  const reading = interpretQuery(query);
  const coordinateHint = reading.type === "coordinates" ? `${reading.lat.toFixed(2)}°, ${reading.lng.toFixed(2)}°` : "lat, lon";

  return (
    <main>
      <MapView
        lang={lang}
        basemap={basemap}
        drawing={drawing}
        ring={ring}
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
            void searchPlaces(query).catch(() => setSearchNote("Place search is unavailable. Enter latitude and longitude instead."));
          }}
        >
          <Search className="h-4 w-4 shrink-0" aria-hidden style={{ color: "#6e6e73" }} />
          <input
            aria-label={t.search}
            placeholder={compact ? t.shortSearch : t.search}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              const interpreted = interpretQuery(event.target.value);
              if (interpreted.type === "coordinates") {
                setSearchNote("");
              } else if (interpreted.type === "invalid-coordinates") {
                setSearchNote(interpreted.message);
              } else {
                setSearchNote("");
              }
            }}
          />
          <span className="coord-hint">{coordinateHint}</span>
          <div className="languages" role="group" aria-label={t.language}>
            {LANGUAGES.map(code => (
              <button key={code} type="button" lang={messages[code].locale} title={messages[code].name}
                aria-pressed={lang === code} onClick={() => setLang(code)}>
                {code}
              </button>
            ))}
          </div>
          {places.length > 0 ? (
            <div className="places">
              {places.map((place) => (
                <button
                  key={place.id}
                  type="button"
                  onClick={() => {
                    setQuery(place.label === "Unnamed place" ? t.unnamed : place.label);
                    setSearchNote("");
                    go(place.lng, place.lat);
                  }}
                >
                  <strong>{place.label === "Unnamed place" ? t.unnamed : place.label}</strong>
                  <span className="note"> {place.detail === "Place" ? t.place : place.detail}</span>
                </button>
              ))}
            </div>
          ) : null}
        </form>
        <div className="toolbar">
          <div className="tool-group glass" role="group" aria-label={t.zoom}>
            <button type="button" className="tool" data-tip={t.zoomIn} aria-label={t.zoomIn} onClick={() => mapApi.current?.zoomIn()}>
              <Plus className="h-4 w-4" />
            </button>
            <button type="button" className="tool" data-tip={t.zoomOut} aria-label={t.zoomOut} onClick={() => mapApi.current?.zoomOut()}>
              <Minus className="h-4 w-4" />
            </button>
          </div>
          <div className="tool-group glass" role="group" aria-label={t.tools}>
            <button type="button" className="tool" data-tip={t.style} aria-label={t.style} aria-pressed={menu === "basemap"} onClick={() => setMenu((current) => current === "basemap" ? null : "basemap")}>
              <Layers className="h-4 w-4" />
            </button>
            <button type="button" className="tool" data-tip={drawing ? t.cancel : t.draw} aria-label={drawing ? t.cancel : t.draw} aria-pressed={drawing} onClick={() => { setDrawing((value) => !value); setMenu(null); if (!drawing) setRing(null); }}>
              <Pentagon className="h-4 w-4" />
            </button>
            <button type="button" className="tool" data-tip={t.upload} aria-label={t.upload} aria-pressed={menu === "upload"} onClick={() => setMenu((current) => current === "upload" ? null : "upload")}>
              <FileUp className="h-4 w-4" />
            </button>
            {menu === "basemap" ? (
              <div className="popover glass" role="menu" aria-label={t.style}>
                {BASEMAP_OPTIONS.map((id) => (
                  <button key={id} type="button" className="menu-item" role="menuitemradio" aria-checked={basemap === id} onClick={() => { setBasemap(id); setMenu(null); }}>
                    {t[id]}
                  </button>
                ))}
              </div>
            ) : null}
            {menu === "upload" ? (
              <div className="popover glass">
                <p className="text-sm" style={{ fontWeight: 600 }}>{t.boundary}</p>
                <p className="help">{t.formats}</p>
                <button type="button" className="primary" style={{ marginTop: 12, width: "100%" }} onClick={() => fileRef.current?.click()}>{t.file}</button>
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
          </div>
        </div>
      </div>
      {searchNote || drawing || acres != null ? (
        <div className="map-dock">
          {searchNote ? <p className="map-toast glass">{notice(searchNote, lang, unit)}</p> : null}
          {drawing ? <p className="map-toast glass">{t.corners}</p> : null}
          {acres != null ? (
            <div className="area-pill glass">
              <span>{t.field} · {acres.toLocaleString(t.locale, { maximumFractionDigits: acres >= 100 ? 0 : 1 })} acres</span>
              <button type="button" onClick={() => { setDrawing(false); setRing(null); setFitRing(null); }}>{t.clear}</button>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="sheet-frame">
      <section className="results-sheet" aria-label={t.estimate}>
        <h1>{t.estimate}</h1>
        <p className="help">{t.credit}</p>
        <details className="crop-guide help">
          <summary>{t.cropScope}</summary>
          <p>{t.cropGuide}</p>
        </details>
        <label className="field">
          {t.planting}
          <input
            type="date"
            value={plantingDate}
            onChange={(event) => setPlantingDate(event.target.value)}
          />
        </label>
        {result ? <TargetPlantingNote t={t} payload={result} /> : null}
        <label className="field">
          {t.years}
          <input value={includedYears} placeholder="2020, 2022, 2024" onChange={(event) => setIncludedYears(event.target.value)} />
        </label>
        <label className="field">
          {t.length}
          <input inputMode="numeric" value={seasonDays} onChange={(event) => setSeasonDays(event.target.value)} />
        </label>
        <label className="field">
          <span className="cloud-label">{t.cloud} <strong>{cloudPercent}%</strong></span>
          <input
            type="range" min={0} max={100} step={1} value={cloudPercent}
            aria-label={t.cloud} aria-valuetext={`${cloudPercent}%`} aria-describedby="cloud-help"
            style={{ ["--cloud" as string]: `${cloudPercent}%` }}
            onChange={event => setCloudPercent(Number(event.target.value))}
          />
          <span id="cloud-help" className="help">{t.mask}</span>
        </label>
        <h2>{t.index}</h2>
        <div className="choice" role="group" aria-label={t.index}>
          {VEGETATION_INDEXES.map((index) => (
            <button
              type="button"
              key={index}
              aria-pressed={vegetationIndex === index}
              onClick={() => setVegetationIndex((current) => chooseVegetationIndex(current, index))}
            >
              {indexName(index, t)}
            </button>
          ))}
        </div>
        <label className="field unit-field">
          {t.unit}
          <span className="unit-picker">
            <span aria-hidden="true">{unit}</span>
            <ChevronDown aria-hidden="true" size={16} />
            <select aria-label={t.unit} title={t.units[unit]} value={unit}
              onChange={event => setUnit(event.target.value as YieldUnit)}>
              {YIELD_UNITS.map(value => <option key={value} value={value}>{t.units[value]}</option>)}
            </select>
          </span>
        </label>
        <h2>{t.harvested} ({unit})</h2>
        <div className="choice" role="group" aria-label={t.preset} aria-describedby="cotton-defaults">
          <button type="button" aria-pressed={yieldDefault === "texas_nass"} onClick={() => setYieldDefault("texas_nass")}>{t.texas_nass}</button>
          <button type="button" aria-pressed={yieldDefault === "driscoll_field"} onClick={() => setYieldDefault("driscoll_field")}>{t.driscoll_field}</button>
        </div>
        <p className="help" id="cotton-defaults">{t.cottonDefaults}</p>
        <div className="yield-row">
          {years.map(year => {
            const preset = defaultHarvestedYield(year, yieldDefault).lbsPerAcre;
            const entry = yields[year];
            return (
              <label className="field" key={year}>
                {year}
                <input
                  inputMode="decimal"
                  aria-label={`${year} (${unit})`}
                  title={`${year} · ${yieldInput(entry, unit, t.locale) || yieldNumber(preset, unit, t.locale, true)} ${unit}`}
                  placeholder={yieldNumber(preset, unit, t.locale, true)}
                  value={yieldInput(entry, unit, t.locale)}
                  onChange={event => {
                    const next = readYield(event.target.value, unit);
                    setYields(current => ({ ...current, [year]: next }));
                  }}
                />
              </label>
            );
          })}
        </div>
        <button
          type="button"
          className={busy ? "primary is-busy" : "primary"}
          style={{ ["--progress" as string]: `${progress}%` }}
          onClick={() => void estimate()}
          disabled={busy}
        >
          <span>{busy ? `${t.reading} ${progress}%` : t.calculate}</span>
        </button>
        {error ? <p className="banner">{notice(error, lang, unit)}</p> : null}
        {completed && !result ? <p className="banner" role="status">{t.stale}</p> : null}
        {result ? <Results lang={lang} unit={unit} payload={result} /> : (
          <div className="stat">
            <div className="stat-label">{t.predicted}</div>
            <div className="stat-value">— <span className="stat-unit">{unit}</span></div>
          </div>
        )}
        <footer className="help">
          {t.developer} <strong>Jose Luis Landivar Scott</strong>. {t.disclaimer}
        </footer>
      </section>
      </div>
    </main>
  );
}

function Reliability({ estimate, t }: { estimate: Estimate; t: Labels }) {
  const info = predictionReliability(estimate);
  if (!info) return null;
  return (
    <details className="reliability">
      <summary>{t.reliability} <strong className={info.level}>{t[info.level]}</strong></summary>
      <div className="help">
        <p>{t.seasonsUsed} · {info.seasons}</p>
        <p>{t.historyFit} (R²) · {info.r2 == null ? t.unavailable : info.r2.toLocaleString(t.locale, { maximumFractionDigits: 2 })}</p>
        <p>{t.targetDates} · {info.dates}</p>
        <p>{t.latestDay} · {info.lastDay ?? t.unavailable}</p>
        {estimate.extrapolated && <p>{t.projection}</p>}
        {info.weakHistory && <p>{t.weakHistory}</p>}
        {info.sparse && <p>{t.sparse}</p>}
        {info.outside && <p>{t.outsideRange}</p>}
        {info.presets && <p>{t.presets}</p>}
        <p>{t.guide}</p>
      </div>
    </details>
  );
}

function Results({ payload, lang, unit }: { payload: YieldPayload; lang: Language; unit: YieldUnit }) {
  const t = messages[lang];
  const estimate = payload.estimate;
  const percent = estimate.percent;
  const through = estimate.percentThroughDay;
  const index = payload.vegetationIndex ?? DEFAULT_VEGETATION_INDEX;
  const indexLabel = indexName(index, t);
  return (
    <div>
      {payload.dataSource === "sample" ? <p className="banner">{t.sample}</p> : null}
      <div className="stat">
        <div className="stat-label">{t.predicted}</div>
        <div className="stat-value">
          {estimate.predictedLbsPerAcre == null ? t.unavailable : formatYield(estimate.predictedLbsPerAcre, unit, t.locale)}
        </div>
        {payload.dataSource === "sentinel-2" && <Reliability estimate={estimate} t={t} />}
      </div>
      <div className="stat">
        <div className="stat-label">{indexLabel} · {t.average}</div>
        <div className="stat-value">
          {percent == null || through == null ? t.unavailable : fieldPercent(percent, t)}
        </div>
        {percent == null || through == null ? <p className="help">{notice(estimate.percentUnavailable, lang, unit)}</p> : <p className="help">{t.through} {through} {through === 1 ? t.day : t.days} {t.after}</p>}
      </div>
      {estimate.yieldComparison ? <YieldComparison t={t} unit={unit} comparison={estimate.yieldComparison} /> : null}
      <p className="help">{fitSummary(estimate.yieldComparison, unit, t)}</p>
      {estimate.slopeNote ? <p className="help">{t.slope.replace("{index}", indexLabel)}</p> : null}
      {estimate.equation ? <p className="help">{equationText(estimate.equation, indexLabel, unit, t)}</p> : null}
      <CurveChart sample={payload.dataSource === "sample"} estimate={estimate} t={t} unit={unit} seasonDays={payload.seasonDays} targetYear={ndviTargetYear(estimate.curves, payload.plantingDate)} indexLabel={indexLabel} vegetationIndex={index} />
      <SeasonTable t={t} unit={unit} curves={estimate.curves} spans={payload.seasonSpans} estimate={estimate} indexLabel={indexLabel} />
      <h2>{indexLabel} · {t.comparison}</h2>
      <div className="table-scroll">
        <table className="dense">
          <thead>
            <tr>
              <th className="num" title={t.axis}>{t.dap}</th>
              <th className="num">{t.current}</th>
              <th className="num">{t.mean}</th>
              <th className="num">Δ</th>
              <th className="num">{t.diff}</th>
            </tr>
          </thead>
          <tbody>
            {estimate.series.map((point) => (
              <tr key={point.day}>
                <td className="num">{point.day}</td>
                <td className="num">{ndviDigits(point.currentNdvi, t)}</td>
                <td className="num">{ndviDigits(point.earlierMeanNdvi, t)}</td>
                <td className="num">{deltaDigits(point.currentNdvi, point.earlierMeanNdvi, t)}</td>
                <td className="num">{percentDiff(point.ratio, point.includedInPercent, t)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SeasonTable({
  t, unit,
  curves,
  spans,
  estimate,
  indexLabel,
}: {
  t: Labels;
  unit: YieldUnit;
  curves: SeasonCurve[];
  spans: { year: number; start: string; end: string }[];
  estimate: Estimate;
  indexLabel: string;
}) {
  return (
    <div className="table-scroll">
      <table className="dense">
        <thead>
          <tr>
            <th>{t.year}</th>
            <th>{t.season}</th>
            <th className="num">{t.clearDates}</th>
            <th className="num">{t.fit} (R²)</th>
            <th className="num">{t.mean} {indexLabel}</th>
            <th className="num">{t.yield} ({unit})</th>
          </tr>
        </thead>
        <tbody>
          {curves.map((curve) => {
            const span = spans.find((row) => row.year === curve.year);
            const harvested = estimate.harvestedYields.find((row) => row.year === curve.year);
            const yieldLbs = curve.kind === "current" ? estimate.predictedLbsPerAcre : harvested?.lbsPerAcre ?? null;
            return (
              <tr key={curve.year}>
                <td>{curve.year}</td>
                <td>{span ? `${monthDay(span.start, t)} - ${monthDay(span.end, t)}` : "—"}</td>
                <td className="num">{curve.clearDates}</td>
                <td className="num">{curve.ok && curve.r2 != null ? fixed(curve.r2, 2, t) : "—"}</td>
                <td className="num">{curve.ok && curve.rAvg != null ? fixed(curve.rAvg, 3, t) : "—"}</td>
                <td className="num">{yieldLbs == null ? "—" : yieldNumber(yieldLbs, unit, t.locale)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function monthDay(iso: string, t: Labels): string {
  return new Date(iso).toLocaleDateString(t.locale, { timeZone: "UTC", month: "2-digit", day: "2-digit" });
}

function fixed(value: number, digits: number, t: Labels) {
  return value.toLocaleString(t.locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function ndviDigits(value: number | null, t: Labels): string {
  return value == null ? "—" : fixed(value, 3, t);
}

function fieldPercent(percent: number, t: Labels) {
  const magnitude = Math.abs(percent);
  if (magnitude < 0.05) return `0% · ${t.same}`;
  const value = magnitude.toLocaleString(t.locale, { maximumFractionDigits: magnitude >= 10 ? 0 : 1 });
  return `${value}% ${percent > 0 ? t.above : t.below} ${t.versus}`;
}

function deltaDigits(current: number | null, mean: number | null, t: Labels): string {
  if (current == null || mean == null) return "—";
  const delta = current - mean;
  const text = fixed(Math.abs(delta), 3, t);
  if (Math.abs(delta) < 0.0005) return fixed(0, 3, t);
  return delta > 0 ? `+${text}` : `−${text}`;
}

function percentDiff(ratio: number | null, included: boolean, t: Labels): string {
  if (ratio == null || !included) return "—";
  const percent = (ratio - 1) * 100;
  if (Math.abs(percent) < 0.05) return "0%";
  const digits = Math.abs(percent) >= 10 ? 0 : 1;
  const text = fixed(Math.abs(percent), digits, t);
  return percent > 0 ? `+${text}%` : `−${text}%`;
}

function YieldComparison({ comparison, unit, t }: { unit: YieldUnit; t: Labels; comparison: NonNullable<Estimate["yieldComparison"]> }) {
  const gap = comparison.differenceLbsPerAcre;
  return (
    <div className="stat">
      <div className="stat-label">{t.history}</div>
      <div className="stat-value">{formatYield(comparison.averageLbsPerAcre, unit, t.locale)}</div>
      {gap == null || comparison.relation == null ? null : (
        <p className="help">
          {comparison.relation === "about the same" ? t.similarYield :
            t.gap.replace("{amount}", formatYield(Math.abs(gap), unit, t.locale)).replace("{direction}", t[comparison.relation])}
        </p>
      )}
    </div>
  );
}

function CurveChart({
  t, unit, estimate, sample,
  seasonDays,
  targetYear,
  indexLabel,
  vegetationIndex,
}: {
  t: Labels;
  unit: YieldUnit;
  estimate: Estimate;
  sample: boolean;
  seasonDays: number;
  targetYear: number;
  indexLabel: string;
  vegetationIndex: VegetationIndex;
}) {
  const chart = useMemo(() => buildNdviChart(estimate.curves, seasonDays, indexLabel, {
    t, unit, estimate, sample,
  }), [estimate, seasonDays, indexLabel, t, unit, sample]);
  const button = ndviDownloadButton(t);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const { width, height, left, top, plotRight, plotBottom, lineWidth, yTicks, xTicks, series, meanPoints, yLabel, xLabel } = chart;
  return (
    <>
      <div className="chart-heading">
        <h2>{indexLabel}</h2>
        <button
          type={button.type}
          className={button.className}
          onClick={() => {
            setDownloadFailed(false);
            void downloadNdviPng(renderNdviPngSvg(chart), ndviPngFilename(targetYear, vegetationIndex, t, sample), ndviPngPixelSize(chart)).catch(() => setDownloadFailed(true));
          }}
        >
          {button.label}
        </button>
      </div>
      {downloadFailed && <p role="alert" className="banner">{t.downloadFailed}</p>}
      <figure className="chart-block">
        <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t.chart.replace("{index}", indexLabel)}>
          {yTicks.map((tick) => (
            <line key={`grid-${tick.value}`} x1={left} x2={plotRight} y1={tick.y} y2={tick.y} stroke="#e6e6ea" strokeWidth={1} />
          ))}
          <line x1={left} y1={top} x2={left} y2={plotBottom} stroke="#1d1d1f" strokeWidth={1} />
          <line x1={left} y1={plotBottom} x2={plotRight} y2={plotBottom} stroke="#1d1d1f" strokeWidth={1} />
          {yTicks.map((tick) => (
            <g key={`y-${tick.value}`}>
              <line x1={left - 5} x2={left} y1={tick.y} y2={tick.y} stroke="#1d1d1f" strokeWidth={1} />
              <text x={left - 8} y={tick.y} textAnchor="end" dominantBaseline="middle" fontSize="11" fill="#6e6e73">{tick.label}</text>
            </g>
          ))}
          {xTicks.map((tick) => (
            <g key={`x-${tick.value}`}>
              <line x1={tick.x} x2={tick.x} y1={plotBottom} y2={plotBottom + 5} stroke="#1d1d1f" strokeWidth={1} />
              <text x={tick.x} y={plotBottom + 18} textAnchor="middle" fontSize="11" fill="#6e6e73">{tick.value}</text>
            </g>
          ))}
          <text x={yLabel.x} y={yLabel.y} textAnchor="middle" fontSize="11" fill="#6e6e73" transform={`rotate(-90 ${yLabel.x} ${yLabel.y})`}>{yLabel.text}</text>
          <text x={xLabel.x} y={xLabel.y} textAnchor="middle" fontSize="11" fill="#6e6e73">{xLabel.text}</text>
          {series.map((item) => (
            <polyline key={item.year} fill="none" stroke={item.color} strokeWidth={lineWidth} strokeLinejoin="round" strokeLinecap="round" points={item.points}><title>{item.label}</title></polyline>
          ))}
          {meanPoints ? (
            <polyline fill="none" stroke="#1d1d1f" strokeWidth={lineWidth} strokeDasharray="6 4" strokeLinejoin="round" strokeLinecap="round" points={meanPoints}><title>{t.legend}</title></polyline>
          ) : null}
        </svg>
        <ul className="chart-legend">
          {series.map((item) => (
            <li key={item.year} className={item.current ? "is-current" : undefined}>
              <svg width="22" height="10" aria-hidden="true">
                <line x1="1" y1="5" x2="21" y2="5" stroke={item.color} strokeWidth={lineWidth} strokeLinecap="round" />
              </svg>
              <span>{item.label}</span>
            </li>
          ))}
          {meanPoints ? (
            <li>
              <svg width="22" height="10" aria-hidden="true">
                <line x1="1" y1="5" x2="21" y2="5" stroke="#1d1d1f" strokeWidth={lineWidth} strokeDasharray="6 4" strokeLinecap="round" />
              </svg>
              <span>{t.legend}</span>
            </li>
          ) : null}
        </ul>
      </figure>
    </>
  );
}

function TargetPlantingNote({ payload, t }: { payload: YieldPayload; t: Labels }) {
  const year = Number(payload.plantingDate.slice(0, 4));
  const target = payload.plantingDates.find((row) => row.year === year);
  if (!target || target.source === "entered" || !isIsoDate(target.date)) return null;
  const label = target.source === "fallback" ? t.fallback : t.estimated;
  const date = new Date(target.date).toLocaleDateString(t.locale, { dateStyle: "medium", timeZone: "UTC" });
  return <p className="help">{label} · {date}</p>;
}
