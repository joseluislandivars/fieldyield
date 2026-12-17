import { readFile, readdir } from "node:fs/promises";
import { Client } from "pg";

const connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (connectionString) {
  const db = new Client({ connectionString, connectionTimeoutMillis: 10000 });
  const dir = new URL("../migrations/", import.meta.url);
  await db.connect();
  try {
    for (const name of (await readdir(dir)).filter(n => /^\d+_.*\.sql$/.test(n)).sort()) {
      await db.query("BEGIN");
      // A transaction-scoped lock also works through a transaction pooler.
      await db.query("SELECT pg_advisory_xact_lock(3457, 0)");
      await db.query("CREATE TABLE IF NOT EXISTS fieldyield_migrations (name text PRIMARY KEY)");
      const applied = await db.query(
        "INSERT INTO fieldyield_migrations VALUES ($1) ON CONFLICT DO NOTHING RETURNING name", [name],
      );
      if (applied.rowCount) await db.query(await readFile(new URL(name, dir), "utf8"));
      await db.query("COMMIT");
    }
    console.log("FieldYield database migrations complete.");
  } finally {
    // Disconnect rolls back the current file on failure.
    await db.end();
  }
}
