import { NextResponse, type NextRequest } from "next/server";
import { guestCookieName, guestId, isLocalPreview, newGuestCookie } from "@/lib/guest";

// Issue the cookie on the document, before parallel API calls or tiles start.
// Never mint a fresh allowance just because an API request omitted its cookie.
export async function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const maps = "https://server.arcgisonline.com https://tiles.maps.eox.at https://tiles.openfreemap.org";
  const dev = process.env.NODE_ENV === "development";
  const policy = [
    "default-src 'self'", "base-uri 'self'", "object-src 'none'", "frame-ancestors 'self'",
    "form-action 'self'", "frame-src 'self' https://vercel.live", "worker-src 'self' blob:", "style-src 'self' 'unsafe-inline'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    `img-src 'self' data: blob: ${maps}`,
    `connect-src 'self' blob: data: ${maps}${dev ? " ws: wss:" : ""}`,
  ].join("; ");
  // Next reads the request policy to nonce its own bootstrap scripts.
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  response.headers.set("Cache-Control", "private, no-store");
  if (request.method === "GET" && !request.headers.has("x-cursor-identity-v2") &&
      !request.headers.has("x-cursor-identity") && !request.headers.has("x-cursor-app-token")) {
    try {
      if (!await guestId(request)) {
        response.cookies.set(guestCookieName(), await newGuestCookie(), {
          httpOnly: true, sameSite: "lax", secure: !isLocalPreview(), path: "/",
        });
      }
    } catch {
      // Keep the map available during a database outage. APIs still fail closed.
      console.error("FieldYield could not initialize guest limits.");
    }
  }
  return response;
}

export const config = { matcher: "/" };
