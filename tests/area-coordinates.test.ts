// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FieldApp } from "@/components/field-app";
import { formatFieldArea } from "@/lib/format";
import { formatCoordinates, interpretQuery, ringCenter, type LngLat } from "@/lib/geo";
import { messages } from "@/lib/i18n";
import { notice } from "@/lib/notices";
import { countyRing } from "./real-data";
import { ringAcres } from "@/lib/geo";

vi.mock("@/components/map-view", () => ({
  MapView: ({ onComplete }: { onComplete: (ring: number[][]) => void }) =>
    createElement("button", { id: "draw", onClick: () => onComplete(countyRing) }),
}));

describe("field area units", () => {
  it("keeps acres in English and shows hectares in Spanish and Portuguese", () => {
    const acres = ringAcres(countyRing);
    expect(formatFieldArea(acres, "en-US")).toBe("2,092 acres");
    expect(formatFieldArea(acres, "es-ES")).toBe("847 ha");
    expect(formatFieldArea(acres, "pt-BR")).toBe("847 ha");
  });

  it("translates the field-size limit to hectares for Spanish and Portuguese", () => {
    const message = "Draw one field, not a whole county. Keep the outline under about 5,000 acres.";
    expect(notice(message, "ES", "lbs/acre")).toContain("hectáreas");
    expect(notice(message, "PT", "lbs/acre")).toContain("hectares");
    expect(notice(message, "ES", "lbs/acre")).not.toContain("acres");
  });
});

describe("field coordinates", () => {
  it("finds the center of the field outline", () => {
    const [lng, lat] = ringCenter(countyRing);
    expect(formatCoordinates([lng, lat])).toBe("28.24246, -96.79572");
  });

  it("formats lat, lon with 5 decimals and a dot decimal point", () => {
    const [lng, lat] = ringCenter(countyRing);
    expect(formatCoordinates([lng, lat])).toBe("28.24246, -96.79572");
    expect(formatCoordinates(countyRing[0])).toBe("28.22059, -96.80935");
  });

  it("lets the search box read the copied coordinates and fly there", () => {
    const text = formatCoordinates(ringCenter(countyRing));
    const reading = interpretQuery(text);
    expect(reading.type).toBe("coordinates");
    if (reading.type === "coordinates") {
      expect(reading.lat).toBeCloseTo(28.24246, 5);
      expect(reading.lng).toBeCloseTo(-96.79572, 5);
    }
  });
});

describe("area pill", () => {
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root.render(createElement(FieldApp)));
    act(() => document.querySelector<HTMLButtonElement>("#draw")!.click());
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  const chooseLanguage = (code: string) => act(() => {
    Array.from(document.querySelectorAll<HTMLButtonElement>(".languages button")).find((button) => button.textContent === code)!.click();
  });

  it("shows the area and copyable center coordinates, switching to hectares in Spanish and Portuguese", async () => {
    const pill = document.querySelector<HTMLElement>(".area-pill")!;
    expect(pill.textContent).toMatch(/^Field · 2,092 acres·28\.24246, -96\.79572/);
    chooseLanguage("ES");
    expect(pill.textContent).toMatch(/^Parcela · 847 ha·28\.24246, -96\.79572/);
    chooseLanguage("PT");
    expect(pill.textContent).toMatch(/^Talhão · 847 ha·28\.24246, -96\.79572/);

    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const copy = pill.querySelector<HTMLButtonElement>(".coords-copy")!;
    expect(copy.title).toBe(messages.PT.copyCoordinates);
    await act(async () => copy.click());
    expect(writeText).toHaveBeenCalledWith("28.24246, -96.79572");
    expect(pill.querySelector(".coords-copied")?.textContent).toBe(messages.PT.copied);
  });

  it("lets the coordinates wrap onto a second line on narrow screens", () => {
    const css = readFileSync("app/globals.css", "utf8");
    expect(css).toMatch(/\.area-pill\s*\{[^}]*flex-wrap: wrap;/);
  });
});
