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

vi.mock("@/components/map-view", () => ({
  MapView: ({ onComplete }: { onComplete: (ring: number[][]) => void }) =>
    createElement("button", { id: "draw", onClick: () => onComplete([[-97.69, 27.66], [-97.68, 27.66], [-97.68, 27.67], [-97.69, 27.67], [-97.69, 27.66]]) }),
}));

describe("field area units", () => {
  it("keeps acres in English and shows hectares in Spanish and Portuguese", () => {
    expect(formatFieldArea(42.2, "en-US")).toBe("42.2 acres");
    expect(formatFieldArea(42.2, "es-ES")).toBe("17,1 ha");
    expect(formatFieldArea(42.2, "pt-BR")).toBe("17,1 ha");
    expect(formatFieldArea(300, "en-US")).toBe("300 acres");
    expect(formatFieldArea(300, "es-ES")).toBe("121 ha");
  });

  it("translates the field-size limit to hectares for Spanish and Portuguese", () => {
    const message = "Draw one field, not a whole county. Keep the outline under about 5,000 acres.";
    expect(notice(message, "ES", "lbs/acre")).toContain("hectáreas");
    expect(notice(message, "PT", "lbs/acre")).toContain("hectares");
    expect(notice(message, "ES", "lbs/acre")).not.toContain("acres");
  });
});

describe("field coordinates", () => {
  const square: LngLat[] = [[-62.73, -17.66], [-62.71, -17.66], [-62.71, -17.65], [-62.73, -17.65], [-62.73, -17.66]];

  it("finds the center of the field outline", () => {
    const [lng, lat] = ringCenter(square);
    expect(lng).toBeCloseTo(-62.72, 6);
    expect(lat).toBeCloseTo(-17.655, 6);
  });

  it("formats lat, lon with 5 decimals and a dot decimal point", () => {
    expect(formatCoordinates([-62.72195, -17.65842])).toBe("-17.65842, -62.72195");
    expect(formatCoordinates([-97.7, 27.5])).toBe("27.50000, -97.70000");
    expect(formatCoordinates([-0.000001, 0.000001])).toBe("0.00000, 0.00000");
  });

  it("lets the search box read the copied coordinates and fly there", () => {
    const text = formatCoordinates(ringCenter(square));
    const reading = interpretQuery(text);
    expect(reading.type).toBe("coordinates");
    if (reading.type === "coordinates") {
      expect(reading.lat).toBeCloseTo(-17.655, 5);
      expect(reading.lng).toBeCloseTo(-62.72, 5);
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
    expect(pill.textContent).toMatch(/^Field · [\d.,]+ acres·27\.66500, -97\.68500/);
    chooseLanguage("ES");
    expect(pill.textContent).toMatch(/^Parcela · [\d.,]+ ha·27\.66500, -97\.68500/);
    chooseLanguage("PT");
    expect(pill.textContent).toMatch(/^Talhão · [\d.,]+ ha·27\.66500, -97\.68500/);

    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const copy = pill.querySelector<HTMLButtonElement>(".coords-copy")!;
    expect(copy.title).toBe(messages.PT.copyCoordinates);
    await act(async () => copy.click());
    expect(writeText).toHaveBeenCalledWith("27.66500, -97.68500");
    expect(pill.querySelector(".coords-copied")?.textContent).toBe(messages.PT.copied);
  });

  it("lets the coordinates wrap onto a second line on narrow screens", () => {
    const css = readFileSync("app/globals.css", "utf8");
    expect(css).toMatch(/\.area-pill\s*\{[^}]*flex-wrap: wrap;/);
  });
});
