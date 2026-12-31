import { loadSecretFiles } from "../utils/secretFiles.js";
import { readFile } from "fs/promises";
import { migrationFiles } from "../utils/databaseSchema.js";
import dotenv from "dotenv";
import pg from "pg";

dotenv.config();
loadSecretFiles(["DATABASE_URL"]);

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required to initialize the database");
  process.exit(1);
}

const schema = await readFile(new URL("../init_database.sql", import.meta.url), "utf8");
const migrationsDirectory = new URL("../migrations/", import.meta.url);
const migrationNames = await migrationFiles();
const managed = process.argv.includes("--managed");
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ...(managed && { connectionTimeoutMillis: 5000, statement_timeout: 120_000 }),
});
let client;

try {
  client = await pool.connect();
  await client.query("BEGIN");
  if (managed) {
    const { rows: [identity] } = await client.query(`
      SELECT current_user = 'trackfusionweb_schema'
        AND current_database() = 'trackfusionweb_db'
        AND pg_get_userbyid(datdba) = current_user AS valid
      FROM pg_database WHERE datname = current_database()
    `);
    if (!identity.valid) throw new Error("Managed initialization requires the provisioned schema owner");
    await client.query("SET LOCAL lock_timeout = '15s'");
  }
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext('trackfusionweb_schema_init')::bigint)",
  );
  await client.query(schema);
  await client.query(
    `CREATE TABLE IF NOT EXISTS public.schema_migrations (
       name text PRIMARY KEY,
       applied_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
     )`,
  );
  const appliedResult = await client.query(
    "SELECT name FROM public.schema_migrations",
  );
  const applied = new Set(appliedResult.rows.map((row) => row.name));
  for (const name of migrationNames) {
    if (applied.has(name)) continue;
    const migration = await readFile(new URL(name, migrationsDirectory), "utf8");
    await client.query(migration);
    await client.query(
      "INSERT INTO public.schema_migrations (name) VALUES ($1)",
      [name],
    );
  }
  if (managed) {
    await client.query(`
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO trackfusionweb;
      GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO trackfusionweb;
      REVOKE INSERT, UPDATE, DELETE ON public.schema_migrations FROM trackfusionweb;
    `);
  }
  await client.query("COMMIT");
  console.log("TrackFusionWeb database schema initialized successfully");
} catch (error) {
  if (client) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Preserve the original initialization error below.
    }
  }
  console.error("Unable to initialize TrackFusionWeb database:", managed ? (error.code || error.message) : error.message);
  process.exitCode = 1;
} finally {
  client?.release();
  await pool.end();
}
