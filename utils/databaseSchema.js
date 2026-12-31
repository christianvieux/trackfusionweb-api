import { readdir } from "node:fs/promises";

export async function migrationFiles() {
  const files = await readdir(new URL("../migrations/", import.meta.url));
  return files.filter((name) => name.endsWith(".sql")).sort();
}

export async function verifyManagedSchema(pool) {
  const required = await migrationFiles();
  try {
    // The runtime may read migration state. Only the schema owner may change it.
    const { rows: [state] } = await pool.query({
      text: `
        SELECT current_user = 'trackfusionweb'
          AND current_database() = 'trackfusionweb_db'
          AND NOT has_schema_privilege('public', 'CREATE')
          AND NOT has_table_privilege('public.schema_migrations', 'INSERT,UPDATE,DELETE,TRUNCATE')
          AND NOT EXISTS (
            SELECT 1 FROM unnest($1::text[]) AS required(name)
            WHERE NOT EXISTS (SELECT 1 FROM public.schema_migrations AS applied WHERE applied.name = required.name)
          ) AS ready
      `,
      values: [required],
      query_timeout: 3000,
    });
    if (state.ready) return;
  } catch {
    // A missing ledger or denied read is also an incomplete installation.
  }
  throw new Error("Managed database schema or runtime permissions are not ready");
}
