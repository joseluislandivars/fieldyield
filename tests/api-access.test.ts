import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { newGuestCookie, guestCookieName } from "@/lib/guest";
import { createPreviewLimit } from "@/lib/api-limits";
import { Pool } from "pg";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApiGuard } from "@/lib/api-access";
import { POST as yieldPost, maxDuration } from "@/app/api/yield/route";
import { POST as searchPost } from "@/app/api/imagery/search/route";
import { GET as geocode } from "@/app/api/geocode/route";
import { GET as tile } from "@/app/api/imagery/tiles/[z]/[x]/[y]/route";
import { readFileSync } from "node:fs";
import { countyPolygon } from "./real-data";
import { countyYields } from "./calhoun";

vi.mock("@/lib/api-limits", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/api-limits")>(),
  guestSigningKey: async () => Buffer.alloc(32, 42),
}));

vi.mock("@/lib/sentinel", () => ({
  resolvePlantingDates: async () => [{ year: 2024, date: "2024-04-10", source: "entered" }],
  fetchSeasonObservations: async () => ({ observations: [], upstreamError: false }),
}));

const issuer = "https://identity.example.test";
const audience = "test-app";
let signingKey: CryptoKey;
let publicKey: JsonWebKey;
const request = (headers: Record<string, string> = {}) => new Request("https://field.example.test/api/yield", { headers });
const identity = (token: string) => ({ "x-cursor-identity-v2": token });

async function sign(claims: Record<string, unknown> = {}, key = signingKey) {
  const exp = Math.floor(Date.now() / 1000) + 300;
  return new SignJWT({ sub: "one", kind: "person", ver: 2, iss: issuer, aud: audience, exp, ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "fixture" }).sign(key);
}

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  signingKey = pair.privateKey;
  publicKey = await exportJWK(pair.publicKey);
});

beforeEach(() => {
  vi.stubEnv("CURSOR_APP_ID", audience);
  vi.stubEnv("CURSOR_APP_IDENTITY_ISSUER", issuer);
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("DATABASE_URL", undefined);
  vi.stubEnv("FIELDYIELD_LOCAL_PREVIEW", undefined);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (String(url) !== issuer + "/keys") throw new Error("Unexpected upstream request");
    return Response.json({ keys: [{ ...publicKey, kid: "fixture", alg: "RS256" }] });
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("API identity", () => {
  it("rejects unverified app tokens on every API before parsing or upstream work", async () => {
    const req = request({ "x-forwarded-for": "192.0.2.20", "x-cursor-app-token": "unverified" });
    const responses = await Promise.all([
      yieldPost(req), geocode(req), searchPost(req),
      tile(req, { params: Promise.resolve({ z: "1", x: "1", y: "0" }) }),
    ]);
    expect(responses.map(res => res.status)).toEqual([401, 401, 401, 401]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("requires a signed, unexpired identity for this issuer and app", async () => {
    const guard = createApiGuard(createPreviewLimit());
    const other = await generateKeyPair("RS256");
    for (const token of [
      "invalid", await sign({}, other.privateKey), await sign({ exp: 1 }), await sign({ exp: undefined }),
      await sign({ iss: "https://other.test" }), await sign({ aud: "other" }), await sign({ sub: "" }),
      await sign({ kind: "unknown" }), await sign({ ver: 1 }), await sign({ kind: undefined }),
    ]) {
      expect((await guard(request(identity(token)), "yield"))?.status).toBe(401);
    }
    expect((await guard(request(identity(await sign({ kind: "key" }))), "yield"))?.status).toBe(403);
    expect(await guard(request(identity(await sign())), "yield")).toBeNull();
  });

  it("accepts a legacy viewer but never falls back after an invalid v2 assertion", async () => {
    const guard = createApiGuard(createPreviewLimit());
    const legacy = { "x-cursor-identity": await sign({ kind: undefined, ver: undefined }) };
    expect(await guard(request(legacy), "geocode")).toBeNull();
    expect((await guard(request({ ...legacy, ...identity("bad") }), "geocode"))?.status).toBe(401);
  });

  it("only allows explicit loopback preview outside hosted deployments", async () => {
    const guard = createApiGuard(createPreviewLimit());
    const local = (headers = {}) => new Request("http://127.0.0.1:3457/api/yield", {
      headers: { host: "localhost:3457", origin: "http://localhost:3457", ...headers },
    });
    vi.stubEnv("FIELDYIELD_LOCAL_PREVIEW", "1");
    expect((await guard(local(), "yield"))?.status).toBe(401);
    vi.stubEnv("CURSOR_APP_ID", undefined);
    vi.stubEnv("CURSOR_APP_IDENTITY_ISSUER", undefined);
    expect(await guard(local(), "yield")).toBeNull();
    expect((await guard(local({ "sec-fetch-site": "cross-site" }), "yield"))?.status).toBe(403);
    expect((await guard(local({ origin: "https://external.test" }), "yield"))?.status).toBe(401);
    expect((await guard(request({ host: "localhost" }), "yield"))?.status).toBe(401);
    vi.stubEnv("FIELDYIELD_LOCAL_PREVIEW", undefined);
    expect((await guard(local(), "yield"))?.status).toBe(401);
  });
});

describe("rolling limits", () => {
  it.each([["yield", 8], ["geocode", 40], ["imagery", 20], ["tile", 300]] as const)(
    "limits %s by subject across address changes and renewed tokens", async (route, limit) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const guard = createApiGuard(createPreviewLimit());
      const token = await sign();
      for (let i = 0; i < limit; i++) {
        expect(await guard(request({ ...identity(token), "x-forwarded-for": String(i) }), route)).toBeNull();
      }
      vi.advanceTimersByTime(10_000);
      const res = await guard(request(identity(await sign())), route);
      expect(res?.status).toBe(429);
      expect(res?.headers.get("retry-after")).toBe("50");
      expect(await guard(request(identity(await sign({ sub: "two" }))), route)).toBeNull();
      vi.advanceTimersByTime(50_000);
      expect(await guard(request(identity(token)), route)).toBeNull();
    },
  );

  it("caps total upstream work from multiple users", async () => {
    const guard = createApiGuard(createPreviewLimit());
    for (let i = 0; i < 4; i++) {
      const req = request(identity(await sign({ sub: "viewer" + i })));
      for (let j = 0; j < 8; j++) expect(await guard(req, "yield")).toBeNull();
    }
    const next = request(identity(await sign({ sub: "another" })));
    expect((await guard(next, "yield"))?.status).toBe(429);
    expect(await guard(next, "geocode")).toBeNull();
  });
});

it.each([0, 25, 100, -1, 101])("validates a cloud limit of %i%% in the API", async cloudPercent => {
  vi.stubEnv("DATABASE_URL", "postgresql://localhost/test");
  vi.spyOn(Pool.prototype, "query").mockImplementation(async () => ({ rows: [{ delay: 0, admitted: true }] }));
  const response = await yieldPost(new Request("https://field.example.test/api/yield", {
    method: "POST", headers: identity(await sign()),
    body: JSON.stringify({
      crop: "cotton", yields: countyYields([2022, 2023]),
      plantingDate: "2024-04-10", includedYears: "2024,2023,2022", cloudPercent,
      polygon: countyPolygon,
    }),
  }));
  if (cloudPercent < 0 || cloudPercent > 100) {
    expect(response.status).toBe(400);
  } else {
    expect(response.status).toBe(200);
    expect((await response.json()).cloudPercent).toBe(cloudPercent);
  }
});

it("fails closed if hosted limit storage is absent or unavailable", async () => {
  const req = request(identity(await sign()));
  const guard = createApiGuard();
  expect((await guard(req, "yield"))?.status).toBe(503);
  vi.stubEnv("DATABASE_URL", "postgresql://localhost/test");
  vi.spyOn(Pool.prototype, "query").mockImplementation(async () => { throw new Error("offline"); });
  expect((await guard(req, "yield"))?.status).toBe(503);
});

it("uses the shared quota and a stable digest across guard instances", async () => {
  vi.stubEnv("DATABASE_URL", "postgresql://localhost/test");
  const query = vi.spyOn(Pool.prototype, "query").mockImplementation(async () => ({ rows: [{ delay: 13 }] }));
  for (const ip of ["192.0.2.12", "192.0.2.13"]) {
    const req = request({ ...identity(await sign()), "x-forwarded-for": ip });
    const res = await createApiGuard()(req, "yield");
    expect(res?.status).toBe(429);
    expect(res?.headers.get("retry-after")).toBe("13");
  }
  expect(query).toHaveBeenCalledTimes(2);
  expect(query).toHaveBeenCalledWith(expect.stringContaining("fieldyield_admit"), ["yield", expect.any(Buffer), 8]);
  expect(query.mock.calls[0]).toEqual(query.mock.calls[1]);
});

describe("public browser access", () => {
  const sameOrigin = { "sec-fetch-site": "same-origin", cookie: "" };
  const cookie = async () => guestCookieName() + "=" + await newGuestCookie();
  beforeEach(async () => { sameOrigin.cookie = await cookie(); });
  const guestRequest = (method: string, headers = {}) =>
    new Request("https://field.example.test/", { method, headers: { ...sameOrigin, ...headers } });

  it("issues a private browser cookie on page load and reuses it across tabs", async () => {
    const load = (value = "") => proxy(new NextRequest("https://field.example.test/", { headers: { cookie: value } }));
    const first = await load();
    const policy = first.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("frame-src 'self' https://vercel.live");
    expect(policy).toContain("default-src 'self'");
    expect(policy).not.toMatch(/script-src[^;]*vercel\.live/);
    expect(policy).not.toMatch(/connect-src[^;]*vercel\.live/);
    expect(policy).not.toMatch(/img-src[^;]*vercel\.live/);
    expect(policy).not.toMatch(/style-src[^;]*vercel\.live/);
    expect(first.headers.get("cache-control")).toContain("no-store");
    const issued = first.cookies.get("__Host-fy-guest")!;
    expect(issued).toMatchObject({ httpOnly: true, secure: true, path: "/", sameSite: "lax" });
    const browser = issued.name + "=" + issued.value;
    expect((await load(browser)).cookies.get(issued.name)).toBeUndefined();
    expect((await load()).cookies.get(issued.name)?.value).not.toEqual(issued.value);
    expect((await load(browser + "x")).cookies.get(issued.name)).toBeDefined();
  });

  it("does not grant new quotas for missing, fabricated or altered IDs", async () => {
    const limit = vi.fn(async () => 0);
    const guard = createApiGuard(limit);
    const forged = sameOrigin.cookie.replace(/=./, value => value === "=0" ? "=1" : "=0");
    for (const invalid of ["", "user=1", guestCookieName() + "=bad", forged]) {
      expect((await guard(guestRequest("POST", { cookie: invalid }), "yield"))?.status).toBe(401);
    }
    expect(limit).not.toHaveBeenCalled();
  });

  it.each([
    ["yield", "POST", 8], ["geocode", "GET", 40], ["imagery", "POST", 20], ["tile", "GET", 300],
  ] as const)("isolates %s quotas between guest browsers while sharing them across instances", async (route, method, quota) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const shared = createPreviewLimit();
    const guards = [createApiGuard(shared), createApiGuard(shared)];
    for (let i = 0; i < quota; i++) {
      const req = guestRequest(method, { "x-forwarded-for": String(i), cookie: "user=" + i + "; " + sameOrigin.cookie });
      expect(await guards[i % 2](req, route)).toBeNull();
    }
    vi.advanceTimersByTime(10_000);
    const blocked = await guards[1](guestRequest(method), route);
    expect(blocked?.status).toBe(429);
    expect(blocked?.headers.get("retry-after")).toBe("50");
    // A different browser on the same network still has its entire allowance.
    const other = guestRequest(method, { cookie: await cookie(), "x-forwarded-for": "0" });
    for (let i = 0; i < quota; i++) expect(await guards[i % 2](other, route)).toBeNull();
    expect((await guards[0](other, route))?.status).toBe(429);
    expect(await guards[0](guestRequest(method, identity(await sign())), route)).toBeNull();
    vi.advanceTimersByTime(50_000);
    expect(await guards[0](guestRequest(method), route)).toBeNull();
  });

  it.each([
    ["yield", "POST"], ["geocode", "GET"], ["imagery", "POST"], ["tile", "GET"],
  ] as const)("keeps %s restricted to same-origin guests and rejects invalid credentials", async (route, method) => {
    const guard = createApiGuard(createPreviewLimit());
    expect((await guard(guestRequest(method, { "sec-fetch-site": "cross-site" }), route))?.status).toBe(403);
    expect((await guard(new Request("https://field.example.test/", { method }), route))?.status).toBe(401);
    expect((await guard(guestRequest(method === "POST" ? "GET" : "POST"), route))?.status).toBe(401);
    expect((await guard(guestRequest(method, { "x-cursor-app-token": "unverified" }), route))?.status).toBe(401);
    expect((await guard(guestRequest(method, identity("invalid")), route))?.status).toBe(401);
    expect((await guard(guestRequest(method, identity(await sign({ kind: "key" }))), route))?.status).toBe(403);
    expect((await createApiGuard()(guestRequest(method), route))?.status).toBe(503);
  });

  it("admits signed-out estimates, imagery searches and tiles through the hosted limiter", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql://localhost/test");
    const db = vi.spyOn(Pool.prototype, "query").mockImplementation(async () => ({ rows: [{ delay: 0, admitted: true }] }));
    const post = (path: string, data: unknown) => new Request("https://field.example.test/api/" + path, {
      headers: { ...sameOrigin, "content-type": "application/json" }, method: "POST", body: JSON.stringify(data),
    });
    const estimate = await yieldPost(post("yield", {
      crop: "cotton", yields: countyYields([2022, 2023]),
      plantingDate: "2024-04-10", includedYears: "2024,2023,2022",
      polygon: countyPolygon,
    }));
    expect(estimate.status).toBe(200);
    expect((await estimate.json()).vegetationIndex).toBe("canopeo");

    const scene = "S2B_MSIL2A_20250619T165849_R069_T14RQS_20250619T215706";
    const tileBytes = readFileSync(new URL("./fixtures/sentinel-tile.png", import.meta.url));
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ features: [{ id: scene }] }))
      .mockResolvedValueOnce(new Response(tileBytes, { headers: { "content-type": "image/png" } })));
    const search = await searchPost(post("imagery/search", { source: "sentinel-2", west: -96.81, south: 28.22, east: -96.78, north: 28.28 }));
    expect(search.status).toBe(200);
    expect(fetch).toHaveBeenCalledWith("https://planetarycomputer.microsoft.com/api/stac/v1/search",
      expect.objectContaining({ body: expect.stringContaining('"collections":["sentinel-2-l2a"]') }));
    const { tileTemplate } = (await search.json()).scenes[0];
    const tileUrl = tileTemplate.replace("{z}/{x}/{y}", "10/236/428");
    const image = await tile(new Request("https://field.example.test" + tileUrl, { headers: sameOrigin }),
      { params: Promise.resolve({ z: "10", x: "236", y: "428" }) });
    expect(fetch).toHaveBeenLastCalledWith(
      `https://planetarycomputer.microsoft.com/api/data/v1/collections/sentinel-2-l2a/items/${scene}/tiles/WebMercatorQuad/10/236/428@1x.png?assets=visual`,
      expect.anything(),
    );
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(db.mock.calls.map(call => call[1])).toEqual([
      ["yield", expect.any(Buffer), 8], [expect.any(String), expect.any(Buffer)], [expect.any(String)], ["imagery", expect.any(Buffer), 20], ["tile", expect.any(Buffer), 300],
    ]);
  });

  it("lets a multi-year yield run last 300 seconds", () => {
    expect(maxDuration).toBe(300);
  });
});
