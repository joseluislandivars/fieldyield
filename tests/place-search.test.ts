// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlaceSearch } from "@/components/place-search";
import type { Language } from "@/lib/i18n";

let root: Root;
let input: HTMLInputElement;
const onPlace = vi.fn();
const places = [
  { id: "1", label: "Santa Cruz de la Sierra", detail: "Santa Cruz, Bolivia", lng: -63.18, lat: -17.78 },
  { id: "2", label: "Santa Cruz de la Sierra", detail: "Extremadura, Spain", lng: -5.84, lat: 39.33 },
];
function render(lang: Language) {
  act(() => root.render(createElement(PlaceSearch, { lang, setLang: vi.fn(), onPlace })));
}
function type(text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function key(key: string) {
  act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
}
async function tick(ms = 220) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ places })));
  onPlace.mockReset();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  render("ES");
  input = document.querySelector("input")!;
  input.focus();
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("debounces suggestions, highlights the first match and selects with the keyboard", async () => {
  type("S");
  await tick();
  type("Santa");
  await tick(150);
  type("Santa Cruz de la sierra");
  await tick(219);
  expect(fetch).not.toHaveBeenCalled();
  await tick(1);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith("/api/geocode?q=Santa+Cruz+de+la+sierra&lang=es", expect.anything());
  expect(input.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(2);
  expect(document.querySelector('[aria-selected="true"] span')?.textContent).toBe("Santa Cruz, Bolivia");
  key("ArrowDown");
  expect(document.getElementById(input.getAttribute("aria-activedescendant")!)?.textContent).toContain("Spain");
  key("Enter");
  expect(input.value).toBe(places[1].label);
  expect(onPlace).toHaveBeenCalledWith(-5.84, 39.33);
  expect(input.getAttribute("aria-expanded")).toBe("false");
  await tick();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("honors Enter while suggestions are still loading", async () => {
  type("Santa Cruz de la sierra");
  key("Enter");
  await tick();
  expect(onPlace).toHaveBeenCalledWith(-63.18, -17.78);
  expect(document.querySelector('[role="listbox"]')).toBeNull();
});

it("discards responses after clearing, Escape, or a newer search", async () => {
  const pending: Array<(value: Response) => void> = [];
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => pending.push(resolve))));
  type("Santa");
  await tick();
  type("Lincoln");
  await tick();
  await act(async () => pending[0](Response.json({ places })));
  expect(document.querySelector('[role="listbox"]')).toBeNull();
  key("Escape");
  await act(async () => pending[1](Response.json({ places })));
  type("Texas");
  key("Enter");
  await tick();
  type("");
  await act(async () => pending[2](Response.json({ places })));
  expect(input.value).toBe("");
  expect(onPlace).not.toHaveBeenCalled();
  expect(input.getAttribute("aria-expanded")).toBe("false");
});

it("offers coordinates without geocoding and translates empty results", async () => {
  type("-17.78, -63.18");
  expect(document.querySelector('[role="option"]')?.textContent).toContain("Ir a estas coordenadas");
  act(() => document.querySelector<HTMLElement>('[role="option"]')!.click());
  expect(onPlace).toHaveBeenCalledWith(-63.18, -17.78);
  expect(fetch).not.toHaveBeenCalled();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ places: [] })));
  type("Atlantis");
  await tick();
  expect(document.querySelector('[role="status"]')?.textContent).toBe("No se encontraron lugares.");
  render("PT");
  await tick();
  expect(document.querySelector('[role="status"]')?.textContent).toBe("Nenhum local encontrado.");
});
