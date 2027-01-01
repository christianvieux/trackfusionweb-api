import { Pool } from "pg";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 3000,
});

pool.on("error", (error) => {
  console.error("Unexpected error on idle database connection", { code: error.code });
});

export function queryToDatabase(text, params = []) {
  return pool.query(text, params);
}

export async function withTransaction(callback) {
  const client = await pool.connect();
  let releaseError;
  try {
    await client.query("BEGIN");
    const result = await callback((text, params = []) => client.query(text, params));
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      // A client with unknown transaction state must not return to the pool.
      releaseError = rollbackError;
      console.error("Database rollback failed", { code: rollbackError.code });
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

export default pool;
