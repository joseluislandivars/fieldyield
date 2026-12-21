import { createHash } from "node:crypto";
import { Pool } from "pg";

let pool: Pool | undefined;

function database() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("Missing rate limit storage");
  if (!pool) {
    pool = new Pool({ connectionString, max: 4, connectionTimeoutMillis: 5000, query_timeout: 5000 });
    pool.on("error", () => console.error("FieldYield lost an idle database connection."));
  }
  return pool;
}

let key: Promise<Buffer> | undefined;
export async function guestSigningKey(): Promise<Buffer> {
  if (!key) {
    key = database().query("SELECT secret FROM fieldyield_guest_key WHERE singleton").then(({ rows }) => {
      const secret = rows[0]?.secret;
      if (!Buffer.isBuffer(secret) || secret.length !== 32) throw new Error("Missing guest signing key");
      return secret;
    }).catch(error => {
      key = undefined; // Retry after a transient database failure.
      throw error;
    });
  }
  return key;
}

// Zero admits the request. Positive values are seconds until the next slot.
export async function sharedLimit(route: string, subject: string, quota: number): Promise<number> {
  const digest = createHash("sha256").update(subject).digest();
  const { rows } = await database().query(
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

export type ReleaseEstimate = () => Promise<void>;
const previewJobs = new Map<string, Set<string>>();

export async function claimEstimate(subject: string, preview: boolean): Promise<ReleaseEstimate | null> {
  const job = crypto.randomUUID();
  if (preview) {
    const jobs = previewJobs.get(subject) ?? new Set<string>();
    if (jobs.size >= 2) return null;
    jobs.add(job);
    previewJobs.set(subject, jobs);
    return async () => {
      if (jobs.delete(job) && !jobs.size) previewJobs.delete(subject);
    };
  }
  const digest = createHash("sha256").update(subject).digest();
  const result = await database().query("SELECT fieldyield_start_estimate($1, $2) AS admitted", [job, digest]);
  if (!result.rows[0].admitted) return null;
  return async () => {
    try {
      await database().query("DELETE FROM fieldyield_estimates WHERE job = $1", [job]);
    } catch {
      // The lease expires automatically. A cleanup failure must not lose a result.
      console.error("FieldYield could not release an estimate slot.");
    }
  };
}
