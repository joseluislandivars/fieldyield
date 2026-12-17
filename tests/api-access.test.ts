import { createPreviewLimit } from "@/lib/api-limits";
import { Pool } from "pg";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApiGuard } from "@/lib/api-access";
import { POST as yieldPost } from "@/app/api/yield/route";
import { POST as searchPost } from "@/app/api/imagery/search/route";
import { GET as geocode } from "@/app/api/geocode/route";
import { GET as tile } from "@/app/api/imagery/tiles/[z]/[x]/[y]/route";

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
  vi.spyOn(Pool.prototype, "query").mockImplementation(async () => ({ rows: [{ delay: 0 }] }));
  const response = await yieldPost(new Request("https://field.example.test/api/yield", {
    method: "POST", headers: identity(await sign()),
    body: JSON.stringify({
      plantingDate: "2024-04-10", includedYears: "2024", cloudPercent,
      polygon: { type: "Polygon", coordinates: [[[-97, 27], [-97.01, 27], [-97, 27.01], [-97, 27]]] },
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

it("allows only same-origin guest place searches and shares one quota across addresses", async () => {
  const guard = createApiGuard(createPreviewLimit());
  const guest = { "sec-fetch-site": "same-origin" };
  for (const route of ["yield", "imagery", "tile"] as const) {
    expect((await guard(request(guest), route))?.status).toBe(401);
  }
  expect((await guard(request({}), "geocode"))?.status).toBe(401);
  expect((await guard(request({ ...guest, "x-cursor-app-token": "unverified" }), "geocode"))?.status).toBe(401);
  expect((await guard(request({ "sec-fetch-site": "cross-site" }), "geocode"))?.status).toBe(403);
  expect((await guard(request({ ...guest, ...identity("invalid") }), "geocode"))?.status).toBe(401);
  for (let i = 0; i < 40; i++) {
    expect(await guard(request({ ...guest, "x-forwarded-for": "192.0.2." + i }), "geocode")).toBeNull();
  }
  expect((await guard(request(guest), "geocode"))?.status).toBe(429);
  expect(await guard(request(identity(await sign())), "geocode")).toBeNull();
});
