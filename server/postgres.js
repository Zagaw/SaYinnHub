import pg from "pg";
import { positiveInteger } from "./runtime.js";
import { postgresConnectionString } from "./postgres-config.js";

// One bounded pool per database URL, shared by root and every shop adapter.
const pools = new Map();
const poolModes = new WeakMap();
const clientSchemas = new WeakMap();
const brokenConnection = (client, error) =>
  client._queryable === false ||
  client._ending ||
  /^(08|57P)/.test(error.code || "") ||
  [
    "ECONNRESET",
    "EPIPE",
    "ETIMEDOUT",
    "ECONNABORTED",
    "ENETUNREACH",
    "EHOSTUNREACH",
  ].includes(error.code) ||
  /Query read timeout|Connection terminated/i.test(error.message || "");

export function postgresPoolMode(url, env = process.env) {
  const mode = env.PG_POOL_MODE || "auto";
  if (!["auto", "session", "transaction"].includes(mode))
    throw new Error("PG_POOL_MODE must be auto, session, or transaction.");
  if (mode !== "auto") return mode;
  const parsed = new URL(url);
  // Supabase's port 5432 endpoints are direct or session mode. Session state
  // must never be cached for port 6543 or an unknown third-party pooler.
  return (parsed.hostname.endsWith(".supabase.co") ||
    parsed.hostname.endsWith(".pooler.supabase.com")) &&
    (parsed.port || "5432") === "5432"
    ? "session"
    : "transaction";
}
export function acquirePostgres(url) {
  let entry = pools.get(url);
  if (!entry) {
    const pool = new pg.Pool({
      connectionString: postgresConnectionString(url),
      max: positiveInteger(process.env.PG_POOL_MAX, 10, "PG_POOL_MAX", 100),
      connectionTimeoutMillis: positiveInteger(
        process.env.PG_CONNECT_TIMEOUT_MS,
        5000,
        "PG_CONNECT_TIMEOUT_MS",
      ),
      idleTimeoutMillis: positiveInteger(
        process.env.PG_IDLE_TIMEOUT_MS,
        30000,
        "PG_IDLE_TIMEOUT_MS",
      ),
      statement_timeout: positiveInteger(
        process.env.PG_STATEMENT_TIMEOUT_MS,
        15000,
        "PG_STATEMENT_TIMEOUT_MS",
      ),
      // Server-side statement_timeout cannot bound a broken TCP connection.
      query_timeout: positiveInteger(
        process.env.PG_QUERY_TIMEOUT_MS,
        15000,
        "PG_QUERY_TIMEOUT_MS",
      ),
      idle_in_transaction_session_timeout: 30000,
    });
    poolModes.set(pool, postgresPoolMode(url));
    // pg removes failed idle clients; avoid an unhandled error killing the process.
    pool.on("error", () =>
      console.error(
        "PostgreSQL idle connection failed; the pool will reconnect.",
      ),
    );
    entry = { pool, references: 0 };
    pools.set(url, entry);
  }
  entry.references++;
  let closed = false;
  return {
    pool: entry.pool,
    async close() {
      if (closed) return;
      closed = true;
      if (--entry.references === 0) {
        pools.delete(url);
        await entry.pool.end();
      }
    },
  };
}

// A session/direct connection retains its schema while leased by the pool.
// Select the exact schema before reuse and never include public as a fallback.
// Business transactions still use transaction-local inSchema below.
export async function queryInSchema(
  pool,
  schema,
  callback,
  mode = poolModes.get(pool) || "transaction",
) {
  if (mode !== "session") return inSchema(pool, schema, callback);
  const selected = validateSchema(schema);
  const client = await pool.connect();
  let discard;
  try {
    if (clientSchemas.get(client) !== selected) {
      await client.query("SELECT set_config('search_path', $1, false)", [
        selected,
      ]);
      clientSchemas.set(client, selected);
    }
    return await callback(client);
  } catch (error) {
    if (brokenConnection(client, error)) {
      clientSchemas.delete(client);
      discard = error;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

export function validateSchema(schema) {
  if (schema !== undefined && !/^sayinn_[a-f0-9]{32}$/.test(schema))
    throw new Error("Invalid shop schema");
  return schema || "public";
}

export async function inSchema(pool, schema, callback) {
  const selected = validateSchema(schema);
  const client = await pool.connect();
  let discard;
  try {
    await client.query("BEGIN");
    // LOCAL expires at commit/rollback. No fallback to public for shop data.
    await client.query("SELECT set_config('search_path', $1, true)", [
      selected,
    ]);
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    if (brokenConnection(client, error)) discard = error;
    else
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        discard = rollbackError;
      }
    throw error;
  } finally {
    client.release(discard);
  }
}
