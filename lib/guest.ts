import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { guestSigningKey } from "./api-limits";

export function isLocalPreview() {
  return process.env.FIELDYIELD_LOCAL_PREVIEW === "1" && !process.env.CURSOR_APP_IDENTITY_ISSUER &&
    !process.env.CURSOR_APP_ID && !process.env.VERCEL;
}

export function guestCookieName() {
  return isLocalPreview() ? "fy-preview" : "__Host-fy-guest";
}

async function signature(id: string) {
  const key = isLocalPreview() && process.env.FIELDYIELD_PREVIEW_KEY
    ? Buffer.from(process.env.FIELDYIELD_PREVIEW_KEY, "hex")
    : await guestSigningKey();
  return createHmac("sha256", key).update(id).digest("base64url");
}

// These session IDs distinguish rate-limit buckets only. They grant no privileges.
export async function newGuestCookie() {
  const id = randomBytes(16).toString("hex");
  return id + "." + await signature(id);
}

export async function guestId(request: Request) {
  const prefix = guestCookieName() + "=";
  const entry = request.headers.get("cookie")?.split(";").map(part => part.trim()).find(part => part.startsWith(prefix));
  const value = entry?.slice(prefix.length);
  if (!value || !/^[a-f0-9]{32}\.[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const [id, mac] = value.split(".");
  return timingSafeEqual(Buffer.from(mac), Buffer.from(await signature(id))) ? id : null;
}
