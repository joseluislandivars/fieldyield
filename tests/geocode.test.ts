import { guestCookieName, newGuestCookie } from "@/lib/guest";
import { afterEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/geocode/route";

vi.mock("@/lib/api-limits", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/api-limits")>(),
  sharedLimit: async () => 0,
  guestSigningKey: async () => Buffer.alloc(32, 42),
}));
afterEach(() => vi.unstubAllGlobals());

it.each([["es", "España"], ["pt", "Espanha"], ["en", "Spain"]])("serves anonymous %s suggestions using a supported Photon language", async (lang, country) => {
  const photon = vi.fn(async (_url: string) => Response.json({
    type: "FeatureCollection", features: [{
      geometry: { coordinates: [-5.84, 39.33] },
      properties: { name: "Santa Cruz de la Sierra", state: "Extremadura", country: "Spain", countrycode: "ES" },
    }],
  }));
  vi.stubGlobal("fetch", photon);
  const res = await GET(new Request("https://field.example.test/api/geocode?q=Santa+Cruz+de+la+sierra&lang=" + lang, {
    headers: { "sec-fetch-site": "same-origin", cookie: guestCookieName() + "=" + await newGuestCookie() },
  }));
  expect(res.status).toBe(200);
  expect(new URL(photon.mock.calls[0][0]).searchParams.get("lang")).toBe("en");
  expect((await res.json()).places[0].detail).toBe("Extremadura, " + country);
});
