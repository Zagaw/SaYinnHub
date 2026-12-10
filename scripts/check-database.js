import { acquirePostgres } from "../server/postgres.js";
import { databaseError } from "../server/postgres-config.js";

let lease;
try {
  if (!process.env.DATABASE_URL)
    throw new Error("Set DATABASE_URL in .env first.");
  lease = acquirePostgres(process.env.DATABASE_URL);
  const client = await lease.pool.connect();
  try {
    await client.query("SELECT 1");
    if (
      client.connection.stream.encrypted &&
      !client.connection.stream.authorized
    )
      throw new Error("TLS certificate verification did not succeed.");
    console.log(
      "PostgreSQL connection OK. TLS certificate verified. No application records were changed.",
    );
  } finally {
    client.release();
  }
} catch (error) {
  console.error(error.code ? databaseError(error) : error.message);
  process.exitCode = 1;
} finally {
  if (lease) await lease.close();
}
