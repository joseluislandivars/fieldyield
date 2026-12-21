import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { readFile } from "node:fs/promises";

it("serializes independent database connections and expires the rolling window", async () => {
  const connectionString = process.env.FIELDYIELD_TEST_DATABASE_URL;
  if (!connectionString) throw new Error("Provide an isolated FIELDYIELD_TEST_DATABASE_URL");
  const schema = "test_" + randomUUID().replaceAll("-", "");
  const pool = new Pool({ connectionString, options: "-c search_path=" + schema, max: 12 });
  await pool.query("CREATE SCHEMA " + schema);
  try {
    await pool.query(await readFile("migrations/001_api_limits.sql", "utf8"));
    await pool.query(await readFile("migrations/002_guest_signing_key.sql", "utf8"));
    await pool.query(await readFile("migrations/003_estimate_slots.sql", "utf8"));
    const claim = async (viewer: number) => {
      const id = randomUUID();
      const result = await pool.query("SELECT fieldyield_start_estimate($1,$2) AS admitted", [id, Buffer.from([viewer])]);
      return result.rows[0].admitted ? id : null;
    };
    const jobs = (await Promise.all(Array.from({ length: 16 }, () => claim(1)))).filter(Boolean);
    expect(jobs).toHaveLength(2);
    expect(await claim(2)).toBeTruthy();
    await pool.query("DELETE FROM fieldyield_estimates WHERE job=$1", [jobs[0]]);
    expect(await claim(1)).toBeTruthy();
    expect(await claim(1)).toBeNull();
    await pool.query("UPDATE fieldyield_estimates SET expires_at = now() - interval '1 second'");
    expect(await claim(1)).toBeTruthy();
    const keys = await pool.query("SELECT octet_length(secret) AS bytes FROM fieldyield_guest_key");
    expect(keys.rows).toEqual([{ bytes: 32 }]);
    async function attempt(viewer: number, route = "yield") {
      const { rows } = await pool.query("SELECT fieldyield_admit($1, $2, $3) AS delay",
        [route, Buffer.from([viewer]), 8]);
      return rows[0].delay;
    }
    const burst = await Promise.all(Array.from({ length: 32 }, () => attempt(1)));
    expect(burst.filter(n => n === 0)).toHaveLength(8);
    expect(burst.filter(n => n > 0 && n <= 60)).toHaveLength(24);
    const others = await Promise.all(Array.from({ length: 32 }, (_, i) => attempt(i + 2)));
    expect(others.filter(n => n === 0)).toHaveLength(24);
    expect(await attempt(1, "geocode")).toBe(0);
    await pool.query("UPDATE fieldyield_hits SET seen_at = seen_at - interval '1 minute'");
    expect(await attempt(1)).toBe(0);
    expect((await pool.query("SELECT * FROM fieldyield_hits WHERE endpoint='yield'")).rowCount).toBe(1);
  } finally {
    await pool.query("DROP SCHEMA " + schema + " CASCADE");
    await pool.end();
  }
});
