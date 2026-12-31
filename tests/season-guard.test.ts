// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FieldApp } from "@/components/field-app";
import { messages } from "@/lib/i18n";
import { POST as yieldPost } from "@/app/api/yield/route";
import { countyYields } from "./calhoun";
import { countyPolygon, countyRing } from "./real-data";

vi.mock("@/lib/api-access", () => ({ guardApi: async () => null }));

vi.mock("@/components/map-view", () => ({
  MapView: ({ onComplete }: { onComplete: (ring: number[][]) => void }) =>
    createElement("button", { id: "draw", onClick: () => onComplete(countyRing) }),
}));

let root: Root;
const get = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const historyInputs = () => Array.from(document.querySelectorAll<HTMLInputElement>(".yield-row input"));
const button = () => get<HTMLButtonElement>(".primary");
const presetButtons = () => Array.from(document.querySelectorAll<HTMLButtonElement>(".choice[aria-describedby='cotton-defaults'] button"));
const yearsBox = () => get<HTMLInputElement>('[placeholder="2020, 2022, 2024"]');

function fill(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function choosePreset(label: string) {
  const target = presetButtons().find((item) => item.textContent === label)!;
  act(() => target.click());
  expect(target.getAttribute("aria-pressed")).toBe("true");
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(createElement(FieldApp)));
  act(() => get<HTMLButtonElement>("#draw").click());
  fill(get<HTMLInputElement>('input[type="date"]'), "2024-03-15");
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("two earlier seasons guard in the form", () => {
  it("offers only field entries and the statewide reference for a Texas field in every language", () => {
    for (const lang of ["EN", "ES", "PT"] as const) {
      const language = Array.from(document.querySelectorAll<HTMLButtonElement>(".languages button"))
        .find(item => item.textContent === lang)!;
      act(() => language.click());
      expect(presetButtons().map(item => item.textContent)).toEqual([messages[lang].field, messages[lang].texas_nass]);
      expect(presetButtons()[0].getAttribute("aria-pressed")).toBe("true");
    }
  });

  it("requires opt-in even in Texas and resets the source on redraw", () => {
    expect(historyInputs().every(input => !input.placeholder)).toBe(true);
    expect(button().disabled).toBe(true);
    choosePreset("Cotton Texas NASS");
    expect(historyInputs().map(input => input.placeholder)).toEqual(["618", "734", "666", "696", "589"]);
    expect(button().disabled).toBe(false);
    const editedYear = Number(historyInputs()[1].closest("label")?.textContent?.match(/\d{4}/)?.[0]);
    const editedYield = String(countyYields([editedYear])[0].lbsPerAcre);
    fill(historyInputs()[1], editedYield);
    choosePreset("Field");
    expect(button().disabled).toBe(true);
    choosePreset("Cotton Texas NASS");
    expect(historyInputs()[1].value).toBe(editedYield);
    act(() => get("#draw").click());
    expect(button().disabled).toBe(true);
    expect(historyInputs().every(input => !input.placeholder)).toBe(true);
  });

  it("accepts published county harvests and explains invalid entries", () => {
    fill(yearsBox(), "2024,2022,2021");
    fill(historyInputs()[0], String(countyYields([2022])[0].lbsPerAcre));
    fill(historyInputs()[1], "-1");
    expect(button().disabled).toBe(true);
    expect(get(".season-guard").textContent).toContain("lbs/acre");
    fill(historyInputs()[1], String(countyYields([2021])[0].lbsPerAcre));
    expect(button().disabled).toBe(false);
    fill(yearsBox(), "2024,2022");
    expect(get(".season-guard").textContent).toBe(messages.EN.needSeasons);
  });

  it("does not submit when fewer than two earlier seasons remain", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    fill(yearsBox(), "2024,2022");
    expect(button().disabled).toBe(true);
    await act(async () => button().click());
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("two earlier seasons guard in POST /api/yield", () => {
  const polygon = countyPolygon;
  const post = (body: Record<string, unknown>, accept = "application/json") =>
    yieldPost(new Request("http://127.0.0.1:3457/api/yield", {
      method: "POST",
      headers: { host: "localhost:3457", origin: "http://localhost:3457", "content-type": "application/json", accept },
      body: JSON.stringify({ polygon, plantingDate: "2024-03-15", crop: "cotton", seasonDays: 150, ...body }),
    }));

  beforeEach(() => {
    vi.stubEnv("FIELDYIELD_LOCAL_PREVIEW", "1");
    vi.stubEnv("CURSOR_APP_ID", undefined);
    vi.stubEnv("CURSOR_APP_IDENTITY_ISSUER", undefined);
  });

  it("rejects unknown sources and never maps a custom crop to cotton", async () => {
    expect((await post({ yieldDefault: "unknown" })).status).toBe(400);
    const res = await post({ crop: "custom", plantingLagDays: 35, yieldDefault: "texas_nass", includedYears: "2018,2022,2024" });
    expect((await res.json()).error).toContain("matching crop");
  });

  it.each([-1, true, "1e400", "invalid", 1e100])("rejects invalid harvest %s even with references", async lbsPerAcre => {
    const response = await post({ yieldDefault: "texas_nass", yields: [{ year: 2022, lbsPerAcre }] });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("nonnegative");
  });

  it.each(["cotton", "soybean", "custom", "corn", "winter_wheat", "sorghum"])("rejects missing field history for %s", async crop => {
    const response = await post({ crop, plantingLagDays: 30, includedYears: "2022,2023,2024",
      yields: [1, 2].map(() => ({ year: 2022, lbsPerAcre: countyYields([2022])[0].lbsPerAcre })) });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: messages.EN.requiredYields });
  });

  it.each([
    ["2024", "field", []],
    ["2024,2022", "field", [{ year: 2022, lbsPerAcre: countyYields([2022])[0].lbsPerAcre }]],
    ["2024,2022", "texas_nass", []],
    ["2022", "field", []],
  ])("rejects includedYears %s (%s) with HTTP 400 before starting a job", async (includedYears, yieldDefault, yields) => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    for (const accept of ["application/json", "application/x-ndjson"]) {
      const response = await post({ includedYears, yieldDefault, yields }, accept);
      expect(response.status).toBe(400);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toEqual({ error: messages.EN.needSeasons });
    }
    expect(upstream).not.toHaveBeenCalled();
  });
});
