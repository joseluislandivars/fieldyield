import { NextResponse, type NextRequest } from "next/server";
import { guestCookieName, guestId, isLocalPreview, newGuestCookie } from "@/lib/guest";

// Issue the cookie on the document, before parallel API calls or tiles start.
// Never mint a fresh allowance just because an API request omitted its cookie.
export async function proxy(request: NextRequest) {
  const response = NextResponse.next();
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
