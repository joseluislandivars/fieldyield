import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  NDVI_PNG_SCALE,
  buildNdviChart,
  ndviDownloadButton,
  ndviPngFilename,
  ndviPngPixelSize,
  ndviTargetYear,
  renderNdviPngSvg,
} from "@/lib/ndvi-chart";
import type { SeasonCurve } from "@/lib/yield";

function curve(year: number, kind: "current" | "prior", values: (number | null)[]): SeasonCurve {
  return {
    year,
    kind,
    ok: values.some((value) => value != null),
    reason: null,
    clearDates: values.filter((value) => value != null).length,
    r2: 0.9,
    rAvg: 0.4,
    lastObservationDay: 150,
    grid: values.map((ndvi, index) => ({ day: index * 5, ndvi })),
  };
}

describe("NDVI PNG export", () => {
  it("names the file for the target year and rasterizes at 2×", () => {
    expect(ndviPngFilename(2026)).toBe("fieldyield-canopy-cover-2026.png");
    expect(ndviPngFilename(2026, "ndvi")).toBe("fieldyield-ndvi-2026.png");
    expect(ndviTargetYear([{ year: 2026, kind: "current" }, { year: 2025, kind: "prior" }], "2024-04-01")).toBe(2026);
    expect(ndviTargetYear([{ year: 2025, kind: "prior" }], "2024-04-01")).toBe(2024);
    expect(NDVI_PNG_SCALE).toBe(2);
    const chart = buildNdviChart([curve(2026, "current", [0, 1])], 150);
    expect(ndviPngPixelSize(chart)).toEqual({
      width: chart.exportWidth * 2,
      height: chart.exportHeight * 2,
      scale: 2,
    });
  });

  it("draws a white chart with the title, axes, fitted curves, and the year legend below", () => {
    const chart = buildNdviChart([
      curve(2025, "prior", [0, 0.4, null, 0.8]),
      curve(2026, "current", [0, 0.5, 0.7, 1]),
    ], 150);
    const svg = renderNdviPngSvg(chart);
    expect(svg).toContain(`width="${chart.exportWidth * 2}"`);
    expect(svg).toContain(`height="${chart.exportHeight * 2}"`);
    expect(svg).toContain(`viewBox="0 0 ${chart.exportWidth} ${chart.exportHeight}"`);
    expect(svg).toContain('fill="#ffffff"');
    expect(svg).toContain(">Canopy Cover</text>");
    expect(svg).toContain(">Days after planting</text>");
    expect(svg).toContain('stroke="#0071e3"');
    expect(svg).toContain('stroke="#8e8e93"');
    expect(svg).toContain('stroke-dasharray="6 4"');
    expect(svg).toContain(">2025</text>");
    expect(svg).toContain(">2026</text>");
    expect(svg).toContain(">Mean (all years)</text>");
    expect(svg).toContain("58,206");
    const legend = svg.match(/id="ndvi-legend" transform="translate\(0,(\d+(?:\.\d+)?)\)/);
    expect(legend).not.toBeNull();
    expect(Number(legend?.[1])).toBeGreaterThan(chart.height);
  });

  it("draws the target year dashed after the observed day", () => {
    const chart = buildNdviChart([
      curve(2026, "current", [0.2, 0.5, 0.7, 0.8]),
    ], 15, undefined, undefined, 5);
    const svg = renderNdviPngSvg(chart);
    expect(chart.series[0]?.projectedPoints).toBeTruthy();
    expect(svg).toContain('stroke="#7eb6f0"');
    expect(svg).toContain('stroke-dasharray="2 3"');
    expect(svg).not.toContain(">Mean (all years)</text>");
  });

  it("omits the field-average line when fewer than two seasons have a curve", () => {
    const svg = renderNdviPngSvg(buildNdviChart([curve(2026, "current", [0.2, null, 0.6])], 150));
    expect(svg).not.toContain("stroke-dasharray");
    expect(svg).not.toContain("Mean (all years)");
    expect(svg).toContain(">2026</text>");
    expect(svg).toContain(">0.0</text>");
    expect(svg).toContain(">1.0</text>");
  });

  it("places a compact Download PNG button on the NDVI chart header", () => {
    expect(ndviDownloadButton()).toEqual({
      type: "button",
      label: "Download PNG",
      className: "chart-download",
    });
    const component = readFileSync(new URL("../components/field-app.tsx", import.meta.url), "utf8");
    const styles = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
    expect(component).toMatch(/className="chart-heading"[\s\S]*<h2>\{indexLabel\}<\/h2>[\s\S]*<button/);
    expect(component).toContain("ndviDownloadButton(t)");
    expect(component).toContain("downloadNdviPng(renderNdviPngSvg(chart), ndviPngFilename(targetYear, vegetationIndex, t, sample, estimate.model), ndviPngPixelSize(chart))");
    expect(ndviPngFilename(2026, "canopeo")).toBe("fieldyield-canopy-cover-2026.png");
    expect(ndviPngFilename(2026, "mtci")).toBe("fieldyield-mtci-2026.png");
    expect(ndviPngFilename(2026, "exg")).toBe("fieldyield-exg-2026.png");
    expect(ndviPngFilename(2026, "gndvi")).toBe("fieldyield-gndvi-2026.png");
    expect(renderNdviPngSvg(buildNdviChart([curve(2026, "current", [0, 0.4])], 150, "Canopy Cover"))).toContain(">Canopy Cover</text>");
    expect(renderNdviPngSvg(buildNdviChart([curve(2026, "current", [0, 2.4])], 150, "MTCI"))).toContain(">MTCI</text>");
    expect(styles).toMatch(/\.chart-download\s*\{[^}]*border-radius:\s*999px/);
  });
});
