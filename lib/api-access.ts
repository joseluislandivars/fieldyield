import { createRemoteJWKSet, jwtVerify } from "jose";

const policies = {
  yield: { limit: 8, error: "Too many estimates. Wait a moment and try again." },
  geocode: { limit: 40, error: "Too many place searches. Wait a moment and try again." },
  imagery: { limit: 20, error: "Too many imagery searches. Wait a moment and try again." },
  tile: { limit: 300, error: "Too many map tiles requested. Wait a moment and try again." },
} as const;
type Route = keyof typeof policies;
const windowMs = 60_000;

function denied(status: number, error: string, headers: Record<string, string> = {}) {
  return Response.json({ error }, {
    status,
    headers: { "cache-control": "private, no-store", ...headers },
  });
}

const unauthorized = () => denied(401, "Sign in to FieldYield and try again.");

let keys: ReturnType<typeof createRemoteJWKSet> | undefined;
let keyIssuer: string | undefined;

// The proxy authenticates visitors. Only its signed assertion identifies a caller.
// Never derive the issuer, key URL or expected audience from request data.
async function caller(request: Request): Promise<string | Response> {
  const issuer = process.env.CURSOR_APP_IDENTITY_ISSUER;
  const audience = process.env.CURSOR_APP_ID;
  const v2 = request.headers.get("x-cursor-identity-v2");
  const token = v2 ?? request.headers.get("x-cursor-identity");

  if (!issuer && !audience && !process.env.VERCEL && token === null &&
      process.env.FIELDYIELD_LOCAL_PREVIEW === "1") {
    const host = request.headers.get("host");
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
    if (host && local.test(host) && local.test(new URL(request.url).host) &&
        (!request.headers.has("origin") || request.headers.get("origin") === `http://${host}`)) {
      return "local-preview";
    }
  }
  if (!token || !issuer || !audience || token.length > 16_384) return unauthorized();

  try {
    if (!keys || keyIssuer !== issuer) {
      const url = new URL(issuer.replace(/\/$/, "") + "/keys");
      if (url.protocol !== "https:") return unauthorized();
      keys = createRemoteJWKSet(url, { timeoutDuration: 5000 });
      keyIssuer = issuer;
    }
    const { payload } = await jwtVerify(token, keys, {
      algorithms: ["RS256"], issuer, audience, requiredClaims: ["sub", "exp"],
    });
    if (typeof payload.sub !== "string" || !payload.sub.trim() || payload.sub.length > 512) return unauthorized();
    if (v2 !== null && (payload.ver !== 2 || (payload.kind !== "person" && payload.kind !== "key"))) {
      return unauthorized();
    }
    // The legacy assertion represents people only. Never downgrade an automated identity.
    if (v2 === null && (payload.ver === 2 || payload.kind != null && payload.kind !== "person")) {
      return unauthorized();
    }
    if (payload.kind === "key") return denied(403, "Open FieldYield with your signed-in account.");
    return payload.sub;
  } catch {
    return unauthorized();
  }
}

// A global ceiling per route bounds memory as well as upstream work. Blocked
// requests never extend the rolling window. Counters live in this server process.
export function createApiGuard() {
  const windows = new Map<Route, { at: number; subject: string }[]>();
  return async (request: Request, route: Route): Promise<Response | null> => {
    const site = request.headers.get("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") {
      return denied(403, "Open FieldYield with your signed-in account.");
    }
    const subject = await caller(request);
    if (subject instanceof Response) return subject;

    const { limit, error } = policies[route];
    const now = Date.now();
    const recent = (windows.get(route) ?? []).filter(hit => now - hit.at < windowMs);
    const own = recent.filter(hit => hit.subject === subject);
    const first = own.length >= limit ? own[0] : recent.length >= limit * 4 ? recent[0] : null;
    if (first) {
      const seconds = Math.ceil((first.at + windowMs - now) / 1000);
      return denied(429, error, { "retry-after": String(seconds) });
    }
    recent.push({ at: now, subject });
    windows.set(route, recent);
    return null;
  };
}

export const guardApi = createApiGuard();
