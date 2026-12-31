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
import { estimateFromObservations } from "@/lib/yield";
import { countySeasons, countyYields } from "./calhoun";

const estimate = estimateFromObservations({
  seasonDays: 150, todayDaysAfterPlanting: 150,
  seasons: countySeasons([2025, 2023, 2021, 2019]),
  harvestedYieldsLbsPerAcre: countyYields([2023, 2021, 2019]),
});

describe("NDVI PNG export", () => {
  it("names the file for the target year and rasterizes at 2×", () => {
    expect(ndviPngFilename(2025)).toBe("fieldyield-canopy-cover-2025.png");
    expect(ndviPngFilename(2025, "ndvi")).toBe("fieldyield-ndvi-2025.png");
    expect(ndviTargetYear(estimate.curves, "2025-03-15")).toBe(2025);
    expect(NDVI_PNG_SCALE).toBe(2);
    const chart = buildNdviChart(estimate.curves, 150);
    expect(ndviPngPixelSize(chart)).toEqual({
      width: chart.exportWidth * 2,
      height: chart.exportHeight * 2,
      scale: 2,
    });
  });

  it("draws a white chart with the title, axes, fitted curves, and the year legend below", () => {
    const chart = buildNdviChart(estimate.curves, 150);
    const svg = renderNdviPngSvg(chart);
    expect(svg).toContain(`width="${chart.exportWidth * 2}"`);
    expect(svg).toContain(`height="${chart.exportHeight * 2}"`);
    expect(svg).toContain(`viewBox="0 0 ${chart.exportWidth} ${chart.exportHeight}"`);
    expect(svg).toContain('fill="#ffffff"');
    expect(svg).toContain(">Canopy Cover</text>");
    expect(svg).toContain(">Days after planting</text>");
    expect(svg).toContain('stroke="#0071e3"');
    expect(svg).toContain('stroke="#8e8e93"');
    expect(svg).toContain(">2025</text>");
    expect(svg).toContain(">2023</text>");
    expect(svg).toContain(">Mean (all years)</text>");
    const legend = svg.match(/id="ndvi-legend" transform="translate\(0,(\d+(?:\.\d+)?)\)/);
    expect(legend).not.toBeNull();
    expect(Number(legend?.[1])).toBeGreaterThan(chart.height);
  });

  it("draws the target year dashed after the observed day", () => {
    const chart = buildNdviChart(estimate.curves, 150, undefined, undefined, 75);
    const svg = renderNdviPngSvg(chart);
    expect(chart.series[0]?.projectedPoints).toBeTruthy();
    expect(svg).toContain('stroke="#7eb6f0"');
    expect(svg).toContain('stroke-dasharray="2 3"');
  });

  it("omits the field-average line when fewer than two seasons have a curve", () => {
    const svg = renderNdviPngSvg(buildNdviChart(estimate.curves.slice(0, 1), 150));
    expect(svg).not.toContain("Mean (all years)");
    expect(svg).toContain(">2025</text>");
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
    expect(ndviPngFilename(2025, "canopeo")).toBe("fieldyield-canopy-cover-2025.png");
    expect(ndviPngFilename(2025, "mtci")).toBe("fieldyield-mtci-2025.png");
    expect(renderNdviPngSvg(buildNdviChart(estimate.curves, 150, "Canopy Cover"))).toContain(">Canopy Cover</text>");
    expect(styles).toMatch(/\.chart-download\s*\{[^}]*border-radius:\s*999px/);
  });
});
