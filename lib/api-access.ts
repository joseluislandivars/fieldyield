import { createPreviewLimit, sharedLimit } from "./api-limits";
import { createRemoteJWKSet, jwtVerify } from "jose";

const policies = {
  yield: { method: "POST", limit: 8, error: "Too many estimates. Wait a moment and try again." },
  geocode: { method: "GET", limit: 40, error: "Too many place searches. Wait a moment and try again." },
  imagery: { method: "POST", limit: 20, error: "Too many imagery searches. Wait a moment and try again." },
  tile: { method: "GET", limit: 300, error: "Too many map tiles requested. Wait a moment and try again." },
} as const;
type Route = keyof typeof policies;
const localViewer = Symbol("preview");

function denied(status: number, error: string, headers: Record<string, string> = {}) {
  return Response.json({ error }, {
    status,
    headers: { "cache-control": "private, no-store", ...headers },
  });
}

const unauthorized = () => denied(401, "Refresh FieldYield and try again.");

let keys: ReturnType<typeof createRemoteJWKSet> | undefined;
let keyIssuer: string | undefined;

// Only a verified proxy assertion earns an individual quota.
// Never derive the issuer, key URL or expected audience from request data.
async function caller(request: Request, route: Route): Promise<string | typeof localViewer | Response> {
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
      return localViewer;
    }
  }
  // Public browser requests share a quota per route across all instances.
  // A cookie or forwarded address must never create a new allowance. Invalid
  // credentials must still fail verification rather than become guest requests.
  if (token === null && !request.headers.has("x-cursor-app-token") &&
      request.method === policies[route].method && request.headers.get("sec-fetch-site") === "same-origin") {
    return "guest:" + route;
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
    if (payload.kind === "key") return denied(403, "Open FieldYield directly in your browser.");
    return payload.sub;
  } catch {
    return unauthorized();
  }
}

export function createApiGuard(limitHosted = sharedLimit) {
  const limitPreview = createPreviewLimit();
  return async (request: Request, route: Route): Promise<Response | null> => {
    const site = request.headers.get("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") {
      return denied(403, "Open FieldYield directly in your browser.");
    }
    const subject = await caller(request, route);
    if (subject instanceof Response) return subject;

    const { limit, error } = policies[route];
    try {
      const seconds = subject === localViewer
        ? await limitPreview(route, "preview", limit)
        : await limitHosted(route, subject, limit);
      return seconds ? denied(429, error, { "retry-after": String(seconds) }) : null;
    } catch {
      return denied(503, "Service temporarily unavailable. Please try again.", { "retry-after": "10" });
    }
  };
}

export const guardApi = createApiGuard();
