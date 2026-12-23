import { indexName, messages, type Labels } from "./i18n";
import { formatYield, type YieldUnit } from "./yield-units";
import { ndviChartTicks, type Estimate, type SeasonCurve } from "@/lib/yield";
import { DEFAULT_VEGETATION_INDEX, vegetationPngSlug, type VegetationIndex } from "@/lib/vegetation";

export const NDVI_CHART_COLORS = ["#0071e3", "#8e8e93", "#30a14e", "#bf5af2", "#ff9f0a", "#ff375f"] as const;
export const NDVI_PNG_SCALE = 2;
export const NDVI_LINE_WIDTH = 1.75;

const PLOT_WIDTH = 420;
const PLOT_HEIGHT = 252;
const PLOT_LEFT = 58;
const PLOT_RIGHT = 16;
const PLOT_TOP = 18;
const PLOT_BOTTOM = 46;
const TITLE_BAND = 32;
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Segoe UI", sans-serif';

export type NdviTick = { value: number; x: number; y: number; label: string };

export type NdviSeries = {
  year: number;
  label: string;
  color: string;
  points: string;
  projectedPoints: string;
  current: boolean;
};

export type NdviChart = {
  title: string;
  meanLabel: string;
  prediction: string;
  sampleLabel: string;
  width: number;
  height: number;
  left: number;
  top: number;
  plotRight: number;
  plotBottom: number;
  lineWidth: number;
  yTicks: NdviTick[];
  xTicks: NdviTick[];
  yLabel: { x: number; y: number; text: string };
  xLabel: { x: number; y: number; text: string };
  series: NdviSeries[];
  meanPoints: string;
  exportWidth: number;
  exportHeight: number;
};

export function ndviDownloadButton(t = messages.EN): { type: "button"; label: string; className: string } {
  return { type: "button", label: t.download, className: "chart-download" };
}

export function ndviPngFilename(targetYear: number, index: VegetationIndex = DEFAULT_VEGETATION_INDEX, t = messages.EN, sample = false, model?: Estimate["model"]): string {
  const slug = index === "canopeo" ? t.canopy.toLowerCase().replaceAll(" ", "-") : vegetationPngSlug(index);
  const suffix = sample ? "-" + t.sampleLabel.toLowerCase().replaceAll(" ", "-") : "";
  return `fieldyield-${slug}-${targetYear}${suffix}${model === "4P" ? "-4p" : ""}.png`;
}

export function ndviTargetYear(curves: { year: number; kind: string }[], plantingDate: string): number {
  const current = curves.find((curve) => curve.kind === "current");
  if (current && Number.isInteger(current.year)) return current.year;
  const parsed = Number(plantingDate.slice(0, 4));
  if (Number.isInteger(parsed)) return parsed;
  return curves.find((curve) => Number.isInteger(curve.year))?.year ?? 0;
}

export function ndviPngPixelSize(chart: Pick<NdviChart, "exportWidth" | "exportHeight">, scale = NDVI_PNG_SCALE): { width: number; height: number; scale: number } {
  return { width: chart.exportWidth * scale, height: chart.exportHeight * scale, scale };
}

export function buildNdviChart(curves: SeasonCurve[], seasonDays: number, title?: string,
  display?: { sample?: boolean; t: Labels; unit: YieldUnit; estimate: Pick<Estimate, "predictedLbsPerAcre" | "harvestedYields" | "model"> },
  observedThroughDay: number | null = null,
): NdviChart {
  const t = display?.t ?? messages.EN;
  title ??= indexName(DEFAULT_VEGETATION_INDEX, t);
  const predicted = display?.estimate.predictedLbsPerAcre;
  const prediction = display
    ? `${t.predicted} · ${predicted == null ? t.unavailable + " (" + display.unit + ")" : formatYield(predicted, display.unit, t.locale)}`
    : "";
  const width = PLOT_WIDTH;
  const height = PLOT_HEIGHT;
  const left = PLOT_LEFT;
  const top = PLOT_TOP;
  const plotRight = width - PLOT_RIGHT;
  const plotBottom = height - PLOT_BOTTOM;
  const spanDays = Math.max(seasonDays, 1);
  const yMax = chartYMax(curves);
  const xOf = (day: number) => left + (day / spanDays) * (plotRight - left);
  const yOf = (value: number) => plotBottom - (value / yMax) * (plotBottom - top);
  const yTicks = yTickValues(yMax).map((value) => ({ value, x: left, y: yOf(value), label: value.toLocaleString(t.locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }));
  const xTicks = dayTicks(spanDays).map((value) => ({ value, x: xOf(value), y: plotBottom, label: String(value) }));
  const series = curves.flatMap((curve, index) => {
    const modeled = withSplitPoint(curve.grid, curve.kind === "current" ? observedThroughDay : null);
    const split = curve.kind === "current" && observedThroughDay != null && observedThroughDay < seasonDays
      ? observedThroughDay
      : null;
    const points = modeled
      .filter((point) => split == null || point.day <= split)
      .map((point) => `${xOf(point.day)},${yOf(point.ndvi ?? 0)}`)
      .join(" ");
    const projectedPoints = split == null ? "" : modeled
      .filter((point) => point.day >= split)
      .map((point) => `${xOf(point.day)},${yOf(point.ndvi ?? 0)}`)
      .join(" ");
    if (!points && !projectedPoints) return [];
    const lbs = curve.kind === "current" ? predicted :
      display?.estimate.harvestedYields.find(row => row.year === curve.year)?.lbsPerAcre;
    const label = display && lbs != null ? `${curve.year} · ${formatYield(lbs, display.unit, t.locale)}` : String(curve.year);
    return [{
      year: curve.year, label,
      color: NDVI_CHART_COLORS[index % NDVI_CHART_COLORS.length] ?? NDVI_CHART_COLORS[0],
      points,
      projectedPoints,
      current: curve.kind === "current",
    }];
  });
  const meanPoints = meanNdviPoints(curves)
    .map((point) => `${xOf(point.day)},${yOf(point.ndvi)}`)
    .join(" ");
  const legend = legendLayout(series, meanPoints ? t.legend : "", width);
  return {
    width,
    height,
    left,
    top,
    plotRight,
    plotBottom,
    lineWidth: NDVI_LINE_WIDTH,
    yTicks,
    xTicks,
    title: display?.estimate.model === "4P" ? title + " · 4P " + t.experimental : title,
    prediction,
    sampleLabel: display?.sample ? t.sampleLabel : "",
    meanLabel: t.legend,
    yLabel: { x: 16, y: top + (plotBottom - top) / 2, text: title },
    xLabel: { x: left + (plotRight - left) / 2, y: height - 8, text: t.axis },
    series,
    meanPoints,
    exportWidth: width,
    exportHeight: TITLE_BAND + height + legend.height + (prediction ? 22 : 0),
  };
}

export function renderNdviPngSvg(chart: NdviChart, scale = NDVI_PNG_SCALE): string {
  const pixel = ndviPngPixelSize(chart, scale);
  const legend = legendLayout(chart.series, chart.meanPoints ? chart.meanLabel : "", chart.exportWidth);
  const font = xml(FONT);
  const titleHeight = TITLE_BAND + (chart.prediction ? 22 : 0);
  const badge = chart.sampleLabel
    ? `<rect x="258" y="2" width="160" height="26" rx="8" fill="#fff1c7"/><text x="338" y="20" text-anchor="middle" font-family="${font}" font-size="13" font-weight="700" fill="#794300">${xml(chart.sampleLabel)}</text>`
    : "";
  const subtitle = chart.prediction
    ? `<text x="2" y="42" font-family="${font}" font-size="12" fill="#1d1d1f">${xml(chart.prediction)}</text>`
    : "";
  const plot = [
    ...chart.yTicks.map((tick) => `<line x1="${chart.left}" x2="${chart.plotRight}" y1="${tick.y}" y2="${tick.y}" stroke="#e6e6ea" stroke-width="1"/>`),
    `<line x1="${chart.left}" y1="${chart.top}" x2="${chart.left}" y2="${chart.plotBottom}" stroke="#1d1d1f" stroke-width="1"/>`,
    `<line x1="${chart.left}" y1="${chart.plotBottom}" x2="${chart.plotRight}" y2="${chart.plotBottom}" stroke="#1d1d1f" stroke-width="1"/>`,
    ...chart.yTicks.map((tick) => `<g><line x1="${chart.left - 5}" x2="${chart.left}" y1="${tick.y}" y2="${tick.y}" stroke="#1d1d1f" stroke-width="1"/><text x="${chart.left - 8}" y="${tick.y}" text-anchor="end" dominant-baseline="middle" font-family="${font}" font-size="11" fill="#6e6e73">${xml(tick.label)}</text></g>`),
    ...chart.xTicks.map((tick) => `<g><line x1="${tick.x}" x2="${tick.x}" y1="${chart.plotBottom}" y2="${chart.plotBottom + 5}" stroke="#1d1d1f" stroke-width="1"/><text x="${tick.x}" y="${chart.plotBottom + 18}" text-anchor="middle" font-family="${font}" font-size="11" fill="#6e6e73">${xml(tick.label)}</text></g>`),
    `<text x="${chart.yLabel.x}" y="${chart.yLabel.y}" text-anchor="middle" font-family="${font}" font-size="11" fill="#6e6e73" transform="rotate(-90 ${chart.yLabel.x} ${chart.yLabel.y})">${xml(chart.yLabel.text)}</text>`,
    `<text x="${chart.xLabel.x}" y="${chart.xLabel.y}" text-anchor="middle" font-family="${font}" font-size="11" fill="#6e6e73">${xml(chart.xLabel.text)}</text>`,
    ...chart.series.flatMap((item) => [
      item.points ? `<polyline fill="none" stroke="${item.color}" stroke-width="${chart.lineWidth}" stroke-linejoin="round" stroke-linecap="round" points="${item.points}"/>` : "",
      item.projectedPoints ? `<polyline fill="none" stroke="#7eb6f0" stroke-width="${chart.lineWidth}" stroke-dasharray="2 3" stroke-linejoin="round" stroke-linecap="round" points="${item.projectedPoints}"/>` : "",
    ]),
    chart.meanPoints
      ? `<polyline fill="none" stroke="#1d1d1f" stroke-width="${chart.lineWidth}" stroke-dasharray="6 4" stroke-linejoin="round" stroke-linecap="round" points="${chart.meanPoints}"/>`
      : "",
  ].join("");
  const legendMarkup = legend.items.map((item) => {
    const dash = item.dashed ? ' stroke-dasharray="6 4"' : "";
    const weight = item.current ? ' font-weight="600"' : "";
    const fill = item.current ? "#1d1d1f" : "#6e6e73";
    return `<line x1="${item.x + 1}" y1="${item.y}" x2="${item.x + 21}" y2="${item.y}" stroke="${item.color}" stroke-width="${chart.lineWidth}" stroke-linecap="round"${dash}/><text x="${item.x + 28}" y="${item.y}" dominant-baseline="middle" font-family="${font}" font-size="12"${weight} fill="${fill}">${xml(item.label)}</text>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pixel.width}" height="${pixel.height}" viewBox="0 0 ${chart.exportWidth} ${chart.exportHeight}"><rect width="${chart.exportWidth}" height="${chart.exportHeight}" fill="#ffffff"/><text x="1" y="22" font-family="${font}" font-size="17" font-weight="600" fill="#1d1d1f">${xml(chart.title)}</text>${badge}${subtitle}<g transform="translate(0,${titleHeight})">${plot}</g><g id="ndvi-legend" transform="translate(0,${titleHeight + chart.height + legend.offset})">${legendMarkup}</g></svg>`;
}

export function downloadNdviPng(svg: string, filename: string, pixelSize: { width: number; height: number }): Promise<void> {
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  return loadImage(url).then((image) => new Promise<void>((resolve, reject) => {
    const canvas = document.createElement("canvas");
    canvas.width = pixelSize.width;
    canvas.height = pixelSize.height;
    const context = canvas.getContext("2d");
    if (!context) {
      URL.revokeObjectURL(url);
      reject(new Error("canvas"));
      return;
    }
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((png) => {
      URL.revokeObjectURL(url);
      if (!png) {
        reject(new Error("png"));
        return;
      }
      const pngUrl = URL.createObjectURL(png);
      const link = document.createElement("a");
      link.href = pngUrl;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(pngUrl);
      resolve();
    }, "image/png");
  })).catch((error: unknown) => {
    URL.revokeObjectURL(url);
    throw error;
  });
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("chart"));
    image.src = url;
  });
}

function chartYMax(curves: SeasonCurve[]): number {
  let max = 1;
  for (const curve of curves) {
    for (const point of curve.grid) {
      if (point.ndvi != null && point.ndvi > max) max = point.ndvi;
    }
  }
  return max;
}

function yTickValues(yMax: number): number[] {
  if (yMax <= 1) return ndviChartTicks();
  const step = yMax <= 2 ? 0.2 : 0.5;
  const ticks: number[] = [];
  for (let value = 0; value <= yMax + 1e-9; value += step) ticks.push(Math.round(value * 10) / 10);
  const last = ticks[ticks.length - 1] ?? 0;
  if (last < yMax - 1e-6) ticks.push(Math.round(yMax * 10) / 10);
  return ticks;
}

function dayTicks(seasonDays: number): number[] {
  const end = Math.max(Math.round(seasonDays), 1);
  const step = end <= 70 ? 10 : end <= 140 ? 20 : 30;
  const ticks: number[] = [];
  for (let day = 0; day <= end; day += step) ticks.push(day);
  if (ticks[ticks.length - 1] !== end) ticks.push(end);
  return ticks;
}

function withSplitPoint(grid: SeasonCurve["grid"], split: number | null): { day: number; ndvi: number }[] {
  const modeled = grid.filter((point): point is { day: number; ndvi: number } => point.ndvi != null);
  if (split == null || modeled.some((point) => point.day === split)) return modeled;
  const before = [...modeled].reverse().find((point) => point.day < split);
  const after = modeled.find((point) => point.day > split);
  if (!before || !after) return modeled;
  const span = after.day - before.day;
  const ndvi = before.ndvi + ((after.ndvi - before.ndvi) * (split - before.day)) / span;
  return [...modeled, { day: split, ndvi }].sort((left, right) => left.day - right.day);
}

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

type LegendItem = { x: number; y: number; label: string; color: string; dashed: boolean; current: boolean };

function legendLayout(series: NdviSeries[], meanLabel: string, width: number): { items: LegendItem[]; height: number; offset: number } {
  const entries: { label: string; color: string; dashed: boolean; current: boolean }[] = series.map((item) => ({
    label: item.label,
    color: item.color,
    dashed: false,
    current: item.current,
  }));
  if (meanLabel) entries.push({ label: meanLabel, color: "#1d1d1f", dashed: true, current: false });
  const items: LegendItem[] = [];
  let x = 2;
  let y = 10;
  for (const entry of entries) {
    const itemWidth = 28 + entry.label.length * 6.5 + 14;
    if (x > 2 && x + itemWidth > width) {
      x = 2;
      y += 20;
    }
    items.push({ x, y, ...entry });
    x += itemWidth;
  }
  const block = items.length ? y + 12 : 0;
  return { items, height: block ? 8 + block : 12, offset: block ? 8 : 0 };
}

function xml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
