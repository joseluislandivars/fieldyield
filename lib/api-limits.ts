import { createHash } from "node:crypto";
import { Pool } from "pg";

let pool: Pool | undefined;

// Zero admits the request. Positive values are seconds until the next slot.
export async function sharedLimit(route: string, subject: string, quota: number): Promise<number> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("Missing rate limit storage");
  if (!pool) {
    pool = new Pool({ connectionString, max: 4, connectionTimeoutMillis: 5000, query_timeout: 5000 });
    pool.on("error", () => console.error("FieldYield lost an idle database connection."));
  }
  const digest = createHash("sha256").update(subject).digest();
  const { rows } = await pool.query(
    "SELECT fieldyield_admit($1, $2, $3) AS delay", [route, digest, quota],
  );
  const delay = rows[0]?.delay;
  if (!Number.isInteger(delay) || delay < 0) throw new Error("Invalid rate limit response");
  return delay;
}

// The loopback preview runs without a database. Never use this fallback for
// verified hosted traffic, even during a database outage.
export function createPreviewLimit() {
  const windows = new Map<string, { at: number; subject: string }[]>();
  return async (route: string, subject: string, quota: number) => {
    const now = Date.now();
    const recent = (windows.get(route) ?? []).filter(hit => now - hit.at < 60_000);
    const own = recent.filter(hit => hit.subject === subject);
    const first = own.length >= quota ? own[0] : recent.length >= quota * 4 ? recent[0] : null;
    if (first) return Math.ceil((first.at + 60_000 - now) / 1000);
    recent.push({ at: now, subject });
    windows.set(route, recent);
    return 0;
  };
}
