// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FieldApp } from "@/components/field-app";
import { messages, LANGUAGES } from "@/lib/i18n";
import { countySeasons, countyYields } from "./calhoun";
import { estimateFromObservations } from "@/lib/yield";
import { formatYield, fromLbsPerAcre, yieldNumber, YIELD_UNITS } from "@/lib/yield-units";
import { downloadNdviPng } from "@/lib/ndvi-chart";
import { uploadFitPadding } from "@/lib/map-fit";
import { countyRing } from "./real-data";

vi.mock("@/components/map-view", () => ({
  MapView: ({ onComplete }: { onComplete: (ring: number[][]) => void }) =>
    createElement("button", { id: "draw", onClick: () => onComplete(countyRing) }),
}));
vi.mock("@/lib/ndvi-chart", async (original) => ({
  ...await original<typeof import("@/lib/ndvi-chart")>(),
  downloadNdviPng: vi.fn(async () => {}),
}));

let root: Root;
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const click = (selector: string) => act(() => get(selector).click());
const historyInputs = () => Array.from(document.querySelectorAll<HTMLInputElement>(".yield-row input"));
function fill(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function fillCountyYields() {
  historyInputs().forEach((input) => {
    const year = Number(input.closest("label")?.textContent?.match(/\d{4}/)?.[0]);
    const lbs = countyYields([year])[0]?.lbsPerAcre;
    if (lbs == null) throw new Error("Missing published county yield for " + year);
    fill(input, String(lbs));
  });
}
function select(unit: string) {
  const control = Array.from(document.querySelectorAll("select")).find(select => Array.from(select.options).some(option => option.value === "lbs/acre"))!;
  act(() => {
    control.value = unit;
    control.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(control.multiple).toBe(false);
  expect(Array.from(control.selectedOptions, option => option.value)).toEqual([unit]);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(createElement(FieldApp)));
  fill(document.querySelector<HTMLInputElement>('[placeholder="2020, 2022, 2024"]')!, "2025,2023,2021,2019");
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("keeps the year labels above their inputs in one grid row", () => {
  expect(historyInputs().map(el => el.parentElement?.textContent)).toEqual(["2023", "2021", "2019"]);
  const css = readFileSync("app/globals.css", "utf8");
  expect(css).toMatch(/\.yield-row\s*\{[^}]*display: grid;[^}]*grid-auto-flow: column;[^}]*grid-auto-columns: minmax\(.+?, 1fr\)/);
  expect(css).toMatch(/\.field\s*\{[^}]*flex-direction: column/);
  expect(css).toMatch(/--label-size:\s*12px/);
  expect(css).toMatch(/\.results-sheet h1\s*\{[^}]*font-size: 18px/);
  expect(css).toMatch(/width: 472px/);
  expect(css).toMatch(/\.info-tip-text\s*\{[^}]*z-index: 50;/);
  expect(css).toMatch(/\.area-pill \.area-label\s*\{[^}]*text-overflow: ellipsis;/);
  expect(css).toMatch(/max-width: calc\(100vw - 472px - 1\.5rem - var\(--scale-slot\) - 24px\)/);
});

it("starts in English and switches labels, validation and map tools in place", () => {
  expect(document.querySelector(".brand-bar")).toBeNull();
  expect(get('.search-pill [aria-pressed=true]').textContent).toBe("EN");
  expect(Array.from(document.querySelectorAll(".search-pill .languages button"), button => button.textContent)).toEqual(["EN", "ES", "PT"]);
  fillCountyYields();
  expect(document.querySelector<HTMLButtonElement>(".primary")!.disabled).toBe(true);
  for (const [n, lang] of LANGUAGES.entries()) {
    click(`.languages button:nth-child(${n + 1})`);
    const t = messages[lang];
    expect(document.querySelectorAll(".languages [aria-pressed=true]")).toHaveLength(1);
    expect(get(".languages [aria-pressed=true]").textContent).toBe(lang);
    expect(document.documentElement.lang).toBe(t.locale);
    expect(get(".search-pill input").getAttribute("placeholder")).toBe(t.search);
    expect(get("h1").textContent).toBe(t.estimate);
    expect(document.body.textContent).not.toContain("Dr. Juan A. Landivar");
    expect(document.querySelector('meta[name="description"]')?.getAttribute("content") ?? "").not.toContain("Landivar");
    expect(get(".crop-guide summary").textContent).toBe(t.cropScope);
    expect(document.querySelector("p#cotton-defaults")).toBeNull();
    expect(get("#cotton-defaults").textContent).toBe(t.cottonDefaults);
    expect(get("#cotton-defaults").parentElement).toBe(document.body);
    expect(t.cottonDefaults).toContain("Texas");
    expect(Array.from(document.querySelectorAll(".choice[aria-describedby='cotton-defaults'] button"), button => button.textContent)).toEqual([]);
    expect(get(".crop-guide summary").textContent).toContain(["cotton", "algodón", "algodão"][n]);
    expect(get(".crop-guide p").textContent).toBe(t.cropGuide);
    expect(get(".crop-guide").hasAttribute("open")).toBe(false);
    expect(get("footer strong").textContent).toBe("Jose L. Landivar Scott");
    expect(get("footer").textContent).toContain(t.disclaimer);
    expect(get("footer .app-build").textContent).toBe(`v1.1.1 · ${process.env.NEXT_PUBLIC_APP_COMMIT}`);
    expect(get(".season-guard").textContent).toBe(t.needField);
    expect(get(".tool").dataset.tip).toBe(t.zoomIn);
    expect(get(`.choice[aria-label='${t.index}'] button[aria-pressed=true]`).textContent).toBe(t.canopy);
    expect(get(`input[type="date"]`).closest("label")?.textContent).toContain(t.planting);
    expect(document.querySelectorAll('input[type="date"]')[1]?.closest("label")?.textContent).toContain(t.asOf);
    expect(t.asOf).toContain(["optional", "opcional", "opcional"][n]);
    expect(document.querySelector<HTMLSelectElement>(`select[aria-label='${t.crop}']`)!.value).toBe("cotton");
    expect(Array.from(document.querySelectorAll(`select[aria-label='${t.crop}'] option`), option => option.textContent)).toEqual([t.cotton, t.corn, t.soybean, t.sorghum, t.winterWheat, t.custom]);
    expect(get(".entered-check").textContent).toContain(t.useEnteredDate);
    expect(document.querySelector<HTMLInputElement>(".entered-check input")!.checked).toBe(false);
    expect(document.querySelector("p#crop-help")).toBeNull();
    expect(get("#crop-help").textContent).toBe(t.cropHelp);
    expect(t.cropHelp).toContain(["40 days", "40 días", "40 dias"][n]);
    expect(t.cropHelp).toContain(["Sorghum 25 days", "Sorgo 25 días", "Sorgo 25 dias"][n]);
    expect(document.querySelector("p#cloud-help")).toBeNull();
    expect(get("#cloud-help").textContent).toBe(t.mask);
    expect(t.estimate).toBe(["Yield estimate", "Estimación del rendimiento", "Estimativa de produtividade"][n]);
    expect(document.querySelector(".banner")).toBeNull();
    expect(t.units["qq/ha"]).toMatch(/100 (lbs|libras)/);
    expect(t.units["qq/ha"]).not.toMatch(/cotton|algodón|algodão/i);
    for (const label of Object.values(t.units)) expect(label).toBe(label.toLowerCase());
    expect(Array.from(Array.from(document.querySelectorAll("select")).find(select => Array.from(select.options).some(option => option.value === "lbs/acre"))!.options, option => option.text)).toEqual(Object.values(t.units));
  }
  click(`button[aria-controls="crop-help"]`);
  expect(get(`button[aria-controls="crop-help"]`).getAttribute("aria-expanded")).toBe("true");
  expect(get("#crop-help").classList.contains("is-open")).toBe(true);
  act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(get(`button[aria-controls="crop-help"]`).getAttribute("aria-expanded")).toBe("false");
  click(`button[aria-controls="crop-help"]`);
  act(() => document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })));
  expect(get(`button[aria-controls="crop-help"]`).getAttribute("aria-expanded")).toBe("false");
  click(`button[aria-controls="cloud-help"]`);
  expect(get(`button[aria-controls="cloud-help"]`).getAttribute("aria-expanded")).toBe("true");
  click(`button[aria-controls="cotton-defaults"]`);
  expect(get(`button[aria-controls="cotton-defaults"]`).getAttribute("aria-expanded")).toBe("true");
});

it("converts the statewide preset, preserves edits through every unit, and sends canonical inputs once", async () => {
  click("#draw");
  expect(historyInputs()[0].placeholder).toBe("");
  click(".choice[aria-describedby='cotton-defaults'] button:last-child");
  expect(Array.from(document.querySelectorAll("select")).find(select => Array.from(select.options).some(option => option.value === "lbs/acre"))!.value).toBe("lbs/acre");
  expect(historyInputs()[0].placeholder).toBe("618");
  select("kg/ha");
  expect(historyInputs()[0].placeholder).toBe("692.69");
  click(".choice[aria-label='Harvested yield default'] button:first-child");
  expect(historyInputs()[0].placeholder).toBe("");
  click(".choice[aria-label='Harvested yield default'] button:last-child");
  expect(historyInputs()[0].placeholder).toBe("692.69");
  const countyLbs = countyYields([2023])[0].lbsPerAcre;
  fill(historyInputs()[0], String(fromLbsPerAcre(countyLbs, "kg/ha")));
  select("@/ha");
  expect(historyInputs()[0].value).toBe(yieldNumber(countyLbs, "@/ha", "en-US", true));
  select("qq/ha");
  expect(historyInputs()[0].value).toBe(yieldNumber(countyLbs, "qq/ha", "en-US", true));
  expect(historyInputs()[0].placeholder).toBe("15.27");
  select("tm/ha");
  expect(historyInputs()[0].value).toBe(yieldNumber(countyLbs, "tm/ha", "en-US", true));
  expect(historyInputs()[0].placeholder).toBe("0.693");
  select("lbs/acre");
  expect(historyInputs()[0].value).toBe(String(countyLbs));
  select("kg/ha");
  expect(historyInputs()[0].value).toBe(String(fromLbsPerAcre(countyLbs, "kg/ha")));
  fill(document.querySelector<HTMLInputElement>('input[type="date"]')!, "2025-03-15");
  const estimate = estimateFromObservations({
    seasonDays: 150, todayDaysAfterPlanting: 150, yieldDefault: "texas_nass",
    harvestedYieldsLbsPerAcre: [{ year: 2023, lbsPerAcre: countyYields([2023])[0].lbsPerAcre }],
    seasons: countySeasons([2025, 2023, 2021, 2019]),
  });
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({
    dataSource: "sentinel-2", plantingDate: "2025-03-15", plantingDates: [], seasonDays: 150, seasonSpans: [], estimate,
  }));
  vi.stubGlobal("fetch", fetchMock);
  await act(async () => get(".primary").click());
  const sent = JSON.parse(String(fetchMock.mock.calls[0][1].body));
  expect(sent.vegetationIndex).toBe("canopeo");
  expect(sent.yields[0].lbsPerAcre).toBeCloseTo(countyYields([2023])[0].lbsPerAcre, 10);
  expect(sent.yields[1].lbsPerAcre).toBeNull();
  expect(sent.yieldDefault).toBe("texas_nass");
  expect(sent.cloudPercent).toBe(25);
  expect(sent.plantingDate).toBe("2025-03-15");
  expect(sent.asOfDate).toBe("");
  expect(sent.crop).toBe("cotton");
  expect(sent.plantingLagDays).toBe(40);
  expect(sent.useEnteredPlantingDate).toBe(false);
  expect(sent.seasonDays).toBe(150);
  expect(get('input[type="range"]').getAttribute("max")).toBe("100");
  expect(estimate.predictedLbsPerAcre).not.toBeNull();
  for (const [n, lang] of LANGUAGES.entries()) {
    click(`.languages button:nth-child(${n + 1})`);
    const t = messages[lang];
    for (const unit of YIELD_UNITS) {
      select(unit);
      const predicted = formatYield(estimate.predictedLbsPerAcre!, unit, t.locale);
      expect(get(".stat-value").textContent).toBe(predicted);
      expect(get(".chart title").textContent).toContain(predicted);
      expect(get(".chart-download").textContent).toBe(t.download);
      expect(get(".dense th:last-child").textContent).toContain(unit);
      expect(get(".results-sheet").textContent).toContain(`${t.yield} (${unit}) =`);
      click(".chart-download");
      const svg = vi.mocked(downloadNdviPng).mock.lastCall![0];
      expect(document.querySelector(".reliability")).toBeTruthy();
      expect(svg).not.toContain(t.sampleLabel);
      for (const text of [predicted, t.axis, t.legend, t.predicted, formatYield(countyYields([2023])[0].lbsPerAcre, unit, t.locale)]) {
        expect(svg).toContain(text);
      }
    }
  }
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("fills the cloud track from 0% to 100% and keeps the current unit next to its label", () => {
  const slider = document.querySelector<HTMLInputElement>('input[type="range"]')!;
  expect(slider.value).toBe("25");
  for (const value of ["0", "100", "39"]) {
    fill(slider, value);
    expect(slider.style.getPropertyValue("--cloud")).toBe(value + "%");
    expect(slider.getAttribute("aria-valuetext")).toBe(value + "%");
    expect(get(".cloud-label").textContent).toContain(value + "%");
  }
  for (const unit of YIELD_UNITS) {
    select(unit);
    expect(Array.from(document.querySelectorAll("select")).find(select => Array.from(select.options).some(option => option.value === "lbs/acre"))!.closest(".unit-picker")!.querySelector("span")!.textContent).toBe(unit);
  }
});

function remount() {
  act(() => root.unmount());
  document.body.replaceChildren();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(createElement(FieldApp)));
}

it("remembers only language and yield unit between visits", () => {
  click(".languages button:last-child");
  select("tm/ha");
  fill(historyInputs()[0], String(countyYields([2023])[0].lbsPerAcre));
  click("#draw");
  remount();
  expect(get(".languages [aria-pressed=true]").textContent).toBe("PT");
  expect(Array.from(document.querySelectorAll("select")).find(select => Array.from(select.options).some(option => option.value === "lbs/acre"))!.value).toBe("tm/ha");
  expect(historyInputs()[0].value).toBe("");
  expect(document.querySelector(".area-pill")).toBeNull();
  expect(localStorage.length).toBe(2);
  localStorage.setItem("fieldyield.language", "xx");
  localStorage.setItem("fieldyield.unit", "bad");
  remount();
  expect(get(".languages [aria-pressed=true]").textContent).toBe("EN");
  expect(Array.from(document.querySelectorAll("select")).find(select => Array.from(select.options).some(option => option.value === "lbs/acre"))!.value).toBe("lbs/acre");
});

it("still allows selection if storage is disabled", () => {
  const blocked = () => { throw new Error("denied"); };
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
  remount();
  click(".languages button:nth-child(2)");
  select("kg/ha");
  expect(document.documentElement.lang).toBe("es-ES");
});

function fieldPayload() {
  const estimate = estimateFromObservations({
    seasonDays: 150, todayDaysAfterPlanting: 150, yieldDefault: "texas_nass", harvestedYieldsLbsPerAcre: [],
    seasons: countySeasons([2025, 2023, 2021, 2019]),
  });
  return { dataSource: "sentinel-2", plantingDate: "2025-03-15", plantingDates: [], seasonDays: 150, seasonSpans: [], estimate };
}

it("shows reliability in all languages and hides outdated results until inputs match or are rerun", async () => {
  vi.stubGlobal("fetch", async () => Response.json(fieldPayload()));
  click("#draw");
  click(".choice[aria-describedby='cotton-defaults'] button:last-child");
  fill(document.querySelector<HTMLInputElement>('input[type="date"]')!, "2025-03-15");
  await act(async () => get(".primary").click());
  for (const [i, lang] of LANGUAGES.entries()) {
    click(`.languages button:nth-child(${i + 1})`);
    select(YIELD_UNITS[i]);
    const t = messages[lang];
    expect(get(".reliability summary").textContent).toContain(t.reliability);
    expect(get(".reliability").textContent).toContain(t.targetDates);
    click(".chart-download");
    const [svg, filename] = vi.mocked(downloadNdviPng).mock.lastCall!;
    expect(svg).not.toContain(t.sampleLabel);
    expect(svg).toContain(t.canopy);
    expect(filename).toBe("fieldyield-" + t.canopy.toLowerCase().replaceAll(" ", "-") + "-2025.png");
    fill(historyInputs()[0], String(countyYields([2024])[0].lbsPerAcre));
    expect(get('[role="status"]').textContent).toBe(t.stale);
    expect(document.querySelector(".chart-download")).toBeNull();
    fill(historyInputs()[0], "");
    expect(get(".chart-download")).toBeTruthy();
  }
  for (const [selector, edit, reset] of [
    ['[type="date"]', "2025-06-19", "2025-03-15"], ['[type="range"]', "100", "25"],
    ['[inputmode="numeric"]', "151", "150"], ['[placeholder="2020, 2022, 2024"]', "2025,2024,2023", "2025,2023,2021,2019"],
  ]) {
    const input = document.querySelector<HTMLInputElement>(selector)!;
    fill(input, edit);
    expect(document.querySelector(".reliability")).toBeNull();
    fill(input, reset);
    expect(get(".reliability")).toBeTruthy();
  }
  click(`.choice[aria-label='${messages.PT.index}'] button:nth-child(4)`);
  expect(get(`.choice[aria-label='${messages.PT.index}'] button[aria-pressed=true]`).textContent).toBe("NDVI");
  expect(get('[role="status"]').textContent).toBe(messages.PT.stale);
  await act(async () => get(".primary").click());
  expect(document.querySelector('[role="status"]')).toBeNull();
  click(".choice[aria-label='" + messages.PT.preset + "'] button:first-child");
  expect(document.querySelector(".chart-download")).toBeNull();
  click(".choice[aria-label='" + messages.PT.preset + "'] button:last-child");
  expect(get(".chart-download")).toBeTruthy();
  click(".area-pill button:not(.coords-copy)");
  expect(document.querySelector(".chart-download")).toBeNull();
});

it("switches Texas NASS presets with the crop and hides them for custom", () => {
  const cropSelect = document.querySelector<HTMLSelectElement>("select[aria-label='Crop']")!;
  const choose = (value: string) => act(() => {
    cropSelect.value = value;
    cropSelect.dispatchEvent(new Event("change", { bubbles: true }));
  });
  click("#draw");
  click(".choice[aria-label='Harvested yield default'] button:nth-child(2)");
  expect(historyInputs()[0].placeholder).toBe("618");
  choose("sorghum");
  expect(historyInputs()[0].placeholder).toBe("");
  click(".choice[aria-describedby='cotton-defaults'] button:nth-child(2)");
  expect(get(".choice[aria-label='Harvested yield default'] button[aria-pressed=true]").textContent).toBe("Sorghum Texas NASS");
  expect(historyInputs()[0].placeholder).toBe("2744");
  choose("corn");
  expect(historyInputs()[0].placeholder).toBe("");
  click(".choice[aria-describedby='cotton-defaults'] button:nth-child(2)");
  expect(get(".choice[aria-label='Harvested yield default'] button:nth-child(2)").textContent).toBe("Corn Texas NASS");
  expect(historyInputs()[0].placeholder).toBe("6832");
  choose("winter_wheat");
  expect(historyInputs()[0].placeholder).toBe("");
  click(".choice[aria-describedby='cotton-defaults'] button:nth-child(2)");
  expect(get(".choice[aria-label='Harvested yield default'] button:nth-child(2)").textContent).toBe("Wheat Texas NASS");
  expect(historyInputs()[0].placeholder).toBe("2220");
  choose("soybean");
  expect(get(".choice[aria-describedby='cotton-defaults'] button:last-child").textContent).toBe("Soybean Texas NASS");
  expect(historyInputs()[0].placeholder).toBe("");
  expect(get(".primary").hasAttribute("disabled")).toBe(true);
  expect(cropSelect.compareDocumentPosition(get('input[type="date"]')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fillCountyYields();
  const keptYield = historyInputs()[0].value;
  expect(get(".primary").hasAttribute("disabled")).toBe(false);
  choose("custom");
  expect(historyInputs()[0].value).toBe("");
  choose("soybean");
  expect(historyInputs()[0].value).toBe(keptYield);
  choose("custom");
  expect(Array.from(document.querySelectorAll(".choice[aria-label='Harvested yield default'] button"), button => button.textContent)).toEqual([]);
  choose("cotton");
  expect(get(".choice[aria-label='Harvested yield default'] button:nth-child(2)").textContent).toBe("Cotton Texas NASS");
  expect(get(".choice[aria-label='Harvested yield default'] button[aria-pressed=true]").textContent).toBe("Field");
});

it("forces the entered planting date when Use entered date is checked", async () => {
  click("#draw");
  click(".choice[aria-describedby='cotton-defaults'] button:last-child");
  fill(document.querySelector<HTMLInputElement>('input[type="date"]')!, "2025-03-15");
  expect(document.body.textContent).not.toContain("Using entered planting date");
  act(() => document.querySelector<HTMLInputElement>(".entered-check input")!.click());
  expect(get(".results-sheet").textContent).toContain("Using entered planting date for the target year · Mar 15, 2025. Earlier seasons stay satellite-estimated.");
  expect(get("#entered-date-help").textContent).toBe(messages.EN.enteredHelp);
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json(fieldPayload()));
  vi.stubGlobal("fetch", fetchMock);
  await act(async () => get(".primary").click());
  const sent = JSON.parse(String(fetchMock.mock.calls[0]?.[1].body));
  expect(sent.useEnteredPlantingDate).toBe(true);
  expect(sent.plantingDate).toBe("2025-03-15");
});

it("keeps satellite planting estimation when Use entered date is unchecked", async () => {
  click("#draw");
  click(".choice[aria-describedby='cotton-defaults'] button:last-child");
  fill(document.querySelector<HTMLInputElement>('input[type="date"]')!, "2025-03-15");
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({
    ...fieldPayload(),
    plantingDate: "2025-02-25",
    plantingDates: [{ year: 2025, date: "2025-02-25", source: "estimated" }],
  }));
  vi.stubGlobal("fetch", fetchMock);
  await act(async () => get(".primary").click());
  const sent = JSON.parse(String(fetchMock.mock.calls[0]?.[1].body));
  expect(sent.useEnteredPlantingDate).toBe(false);
  expect(get(".results-sheet").textContent).toContain("Estimated planting date · Feb 25, 2025");
});

it("disables Estimate yield until two earlier seasons have harvested yields", () => {
  const button = document.querySelector<HTMLButtonElement>(".primary")!;
  expect(button.disabled).toBe(true);
  fill(document.querySelector<HTMLInputElement>('[placeholder="2020, 2022, 2024"]')!, "2025,2023");
  expect(button.disabled).toBe(true);
  expect(get(".season-guard").textContent).toBe(messages.EN.needSeasons);
  fill(document.querySelector<HTMLInputElement>('[placeholder="2020, 2022, 2024"]')!, "2025,2023,2021");
  expect(button.disabled).toBe(true);
  fill(historyInputs()[0], String(countyYields([2023])[0].lbsPerAcre));
  fill(historyInputs()[1], String(countyYields([2021])[0].lbsPerAcre));
  expect(button.disabled).toBe(true);
  click("#draw");
  expect(button.disabled).toBe(false);
});

it("keeps Estimate yield disabled until a field is drawn, even after earlier yields are entered", async () => {
  const button = document.querySelector<HTMLButtonElement>(".primary")!;
  fillCountyYields();
  expect(button.disabled).toBe(true);
  expect(get(".season-guard").textContent).toBe(messages.EN.needField);
  const fetchMock = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", fetchMock);
  await act(async () => button.click());
  expect(fetchMock).not.toHaveBeenCalled();
  click("#draw");
  expect(button.disabled).toBe(false);
  expect(document.querySelector(".season-guard")).toBeNull();
});

it("pads an uploaded boundary into the open map beside the desktop sheet", () => {
  expect(uploadFitPadding(1280, 472)).toEqual({ top: 64, right: 520, bottom: 80, left: 88 });
  expect(uploadFitPadding(420, 472, 800, 404)).toEqual({ top: 120, right: 48, bottom: 420, left: 48 });
});

it("keeps progress visible without displaying imagery source details", async () => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  vi.stubGlobal("fetch", async () => new Response(new ReadableStream({
    start(controller) { stream = controller; },
  }), { headers: { "content-type": "application/x-ndjson" } }));
  click("#draw");
  click(".choice[aria-describedby='cotton-defaults'] button:last-child");
  fill(document.querySelector<HTMLInputElement>('input[type="date"]')!, "2025-03-15");
  await act(async () => get(".primary").click());
  const event = { type: "progress", percent: 42, year: 2022, provider: "Earth Search", phase: "season" };
  await act(async () => stream.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n")));
  expect(document.querySelector(".satellite-status")).toBeNull();
  expect(document.querySelector("progress")).toBeNull();
  expect(get(".primary").textContent).toContain("42%");
  await act(async () => stream.close());
});

it("shows an error when the estimate stream ends without a result", async () => {
  vi.stubGlobal("fetch", async () => new Response(
    JSON.stringify({ type: "progress", percent: 30 }) + "\n",
    { headers: { "content-type": "application/x-ndjson" } },
  ));
  click("#draw");
  click(".choice[aria-describedby='cotton-defaults'] button:last-child");
  fill(document.querySelector<HTMLInputElement>('input[type="date"]')!, "2025-03-15");
  await act(async () => get(".primary").click());
  expect(get(".banner").textContent).toBe("The estimate did not finish.");
  expect(document.querySelector(".stat-value")?.textContent).toContain("—");
});

it("flags a streamed estimate if inputs changed before the response arrived", async () => {
  let resolve!: (response: Response) => void;
  vi.stubGlobal("fetch", () => new Promise<Response>(done => { resolve = done; }));
  click("#draw");
  click(".choice[aria-describedby='cotton-defaults'] button:last-child");
  fill(document.querySelector<HTMLInputElement>('input[type="date"]')!, "2025-03-15");
  click(".primary");
  fill(historyInputs()[0], "invalid");
  await act(async () => resolve(new Response(JSON.stringify({ type: "result", ...fieldPayload() }) + "\n",
    { headers: { "content-type": "application/x-ndjson" } })));
  expect(get('[role="status"]').textContent).toBe(messages.EN.stale);
  expect(document.querySelector(".chart-download")).toBeNull();
  fill(historyInputs()[0], "");
  expect(get(".reliability")).toBeTruthy();
});

it("shows a single automatic estimate with a separate county reference, evidence and PNG", async () => {
  const payload = fieldPayload();
  const fetchMock = vi.fn(async () => Response.json(payload));
  vi.stubGlobal("fetch", fetchMock);
  click("#draw");
  fill(document.querySelector<HTMLInputElement>('input[type="date"]')!, "2025-03-15");
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(get(".county-benchmark").textContent).toContain("Calhoun, TX");
  expect(historyInputs().every(input => input.value === "")).toBe(true);
  expect(document.querySelector<HTMLButtonElement>(".primary")!.disabled).toBe(true);
  fillCountyYields();
  await act(async () => get(".primary").click());
  expect(document.querySelector(".forecast-options")).toBeNull();
  expect(get(".county-benchmark").title).toContain("2023 · 752");
  expect(get(".county-benchmark").title).not.toContain("2025 ·");
  const countyAverage = (752 + 1048 + 895) / 3;
  for (const [i, lang] of LANGUAGES.entries()) {
    click(`.languages button:nth-child(${i + 1})`);
    const unit = YIELD_UNITS[i];
    select(unit);
    const t = messages[lang];
    expect(get(".county-benchmark").textContent).toContain(formatYield(countyAverage, unit, t.locale));
    expect(get(".stat-value").textContent).toContain(formatYield(payload.estimate.predictedLbsPerAcre!, unit, t.locale));
    expect(get(".stat-label").textContent).not.toContain(t.experimental);
    click(".chart-download");
    const [svg, name] = vi.mocked(downloadNdviPng).mock.lastCall!;
    expect(svg).toContain(t.canopy);
    expect(name).toMatch(/\.png$/);
  }
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
