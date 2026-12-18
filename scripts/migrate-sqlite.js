import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readdirSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { acquirePostgres, validateSchema } from "../server/postgres.js";
import { databaseError } from "../server/postgres-config.js";
import { backupSqlite } from "./backup-sqlite.js";

const digest = (text) => createHash("sha256").update(text).digest("hex");
export const shopSchema = (code) =>
  "sayinn_" + digest("live:" + code).slice(0, 32);
const identifier = (value) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(value))
    throw new Error("Unexpected database identifier.");
  return '"' + value + '"';
};

function normalizedRows(rows, columns) {
  return rows
    .map((row) =>
      JSON.stringify(
        columns.map((column) => {
          const value = row[column.name];
          if (value === null) return null;
          if (column.type.toUpperCase() === "INTEGER") {
            const number = Number(value);
            if (!Number.isSafeInteger(number))
              throw new Error("An integer exceeds the supported safe range.");
            return number;
          }
          if (typeof value !== "string")
            throw new Error("Unsupported SQLite column value.");
          return value;
        }),
      ),
    )
    .sort();
}

export function readSqlite(file) {
  if (!existsSync(file))
    throw new Error("A required SQLite database is missing.");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (
      db
        .prepare("PRAGMA integrity_check")
        .all()
        .some((r) => r.integrity_check !== "ok") ||
      db.prepare("PRAGMA foreign_key_check").all().length
    )
      throw new Error("SQLite integrity/foreign-key verification failed.");
    const tables = db
      .prepare(
        "SELECT name,sql FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((table) => {
        identifier(table.name);
        const columns = db
          .prepare(`PRAGMA table_info(${identifier(table.name)})`)
          .all();
        if (
          columns.some(
            (c) => !["TEXT", "INTEGER"].includes(c.type.toUpperCase()),
          )
        )
          throw new Error(
            "Unsupported source column type; migration requires review.",
          );
        const rows = db
          .prepare(`SELECT * FROM ${identifier(table.name)}`)
          .all();
        return {
          ...table,
          columns,
          rows,
          dependencies: [
            ...new Set(
              db
                .prepare(`PRAGMA foreign_key_list(${identifier(table.name)})`)
                .all()
                .map((f) => f.table),
            ),
          ],
          checksum: digest(JSON.stringify(normalizedRows(rows, columns))),
        };
      });
    const indices = db
      .prepare(
        "SELECT name,sql FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL ORDER BY name",
      )
      .all();
    const triggers = db
      .prepare("SELECT name FROM sqlite_schema WHERE type='trigger'")
      .all();
    if (
      triggers.some(
        (t) =>
          ![
            "audit_no_update",
            "audit_no_delete",
            "provider_audit_no_update",
            "provider_audit_no_delete",
          ].includes(t.name),
      )
    )
      throw new Error(
        "Unrecognized SQLite trigger; migration requires review.",
      );
    return { tables, indices };
  } finally {
    db.close();
  }
}

export function readWorkspace(rootFile) {
  const root = readSqlite(rootFile);
  const shops = root.tables.find((t) => t.name === "shops")?.rows;
  if (!shops)
    throw new Error("The SQLite root database has no shop directory.");
  const folder = path.join(path.dirname(rootFile), "shops");
  const files = existsSync(folder)
    ? readdirSync(folder).filter((f) => f.endsWith(".sqlite"))
    : [];
  const sources = [{ code: "main", schema: "public", ...root }];
  for (const file of files.sort()) {
    const code = file.slice(0, -7);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(code) || code === "main")
      throw new Error("Unexpected shop filename; migration requires review.");
    sources.push({
      code,
      schema: shopSchema(code),
      ...readSqlite(path.join(folder, file)),
    });
  }
  for (const shop of shops) {
    if (
      shop.code !== "main" &&
      shop.ready &&
      !sources.some((s) => s.code === shop.code)
    )
      throw new Error("A ready shop is missing its SQLite file.");
  }
  const fingerprint = digest(
    JSON.stringify(
      sources.map((s) => ({
        code: s.code,
        tables: s.tables.map((t) => ({
          name: t.name,
          sql: t.sql,
          checksum: t.checksum,
        })),
        indices: s.indices,
      })),
    ),
  );
  return { sources, fingerprint };
}

function orderedTables(tables) {
  const ordered = [],
    pending = new Map(tables.map((t) => [t.name, t]));
  while (pending.size) {
    const available = [...pending.values()].filter((t) =>
      t.dependencies.every((name) =>
        ordered.some((done) => done.name === name),
      ),
    );
    if (!available.length)
      throw new Error("Unsupported cyclic or missing foreign-key dependency.");
    for (const table of available) {
      ordered.push(table);
      pending.delete(table.name);
    }
  }
  return ordered;
}

// Only empty destination schemas are accepted. DDL, data, checks, and the
// completion marker commit together, so a failed import leaves no partial shop.
export async function migrateWorkspace(
  client,
  workspace,
  { rootSchema = "public", tenantSchema = shopSchema, verifySource } = {},
) {
  if (rootSchema !== "public") validateSchema(rootSchema);
  const destinations = workspace.sources.map((source) => ({
    ...source,
    schema: source.code === "main" ? rootSchema : tenantSchema(source.code),
  }));
  for (const source of destinations)
    if (source.schema !== "public") validateSchema(source.schema);
  if (new Set(destinations.map((s) => s.schema)).size !== destinations.length)
    throw new Error("Destination schemas must be distinct.");
  const report = {
    fingerprint: workspace.fingerprint,
    completed: null,
    schemas: [],
  };
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock(723921001)");
    await client.query("SET LOCAL statement_timeout='60s'");
    for (const source of destinations) {
      const existing = await client.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema=$1",
        [source.schema],
      );
      if (existing.rows.length)
        throw new Error(
          "Destination contains tables. Migration refuses to overwrite existing data.",
        );
    }
    for (const source of destinations) {
      await client.query(
        `CREATE SCHEMA IF NOT EXISTS ${identifier(source.schema)}`,
      );
      await client.query("SELECT set_config('search_path',$1,true)", [
        source.schema,
      ]);
      const summary = { schema: source.schema, tables: [] };
      for (const table of orderedTables(source.tables)) {
        await client.query(table.sql.replace(/\bINTEGER\b/g, "BIGINT"));
        const fields = table.columns.map((c) => identifier(c.name)).join(",");
        for (let start = 0; start < table.rows.length; start += 100) {
          const batch = table.rows.slice(start, start + 100),
            values = [];
          const placeholders = batch
            .map(
              (row) =>
                "(" +
                table.columns
                  .map((c) => {
                    values.push(row[c.name]);
                    return "$" + values.length;
                  })
                  .join(",") +
                ")",
            )
            .join(",");
          await client.query(
            `INSERT INTO ${identifier(table.name)} (${fields}) VALUES ${placeholders}`,
            values,
          );
        }
        const copied = (
          await client.query(`SELECT ${fields} FROM ${identifier(table.name)}`)
        ).rows;
        const checksum = digest(
          JSON.stringify(normalizedRows(copied, table.columns)),
        );
        if (copied.length !== table.rows.length || checksum !== table.checksum)
          throw new Error(
            "Copied table does not match the SQLite snapshot. Migration rolled back.",
          );
        summary.tables.push({
          name: table.name,
          rows: copied.length,
          checksum,
        });
      }
      for (const index of source.indices) await client.query(index.sql);
      if (source.tables.some((t) => t.name === "audit")) {
        await client.query(
          "CREATE FUNCTION sayinn_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Audit rows are insert-only'; END; $$",
        );
        await client.query(
          "CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON audit FOR EACH ROW EXECUTE FUNCTION sayinn_audit_immutable()",
        );
      }
      if (source.tables.some((t) => t.name === "provider_audit")) {
        await client.query(
          "CREATE FUNCTION sayinn_provider_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Provider audit rows are insert-only'; END; $$",
        );
        await client.query(
          "CREATE TRIGGER provider_audit_immutable BEFORE UPDATE OR DELETE ON provider_audit FOR EACH ROW EXECUTE FUNCTION sayinn_provider_audit_immutable()",
        );
      }
      report.schemas.push(summary);
    }
    if (verifySource) await verifySource();
    await client.query("SELECT set_config('search_path',$1,true)", [
      rootSchema,
    ]);
    await client.query(
      "CREATE TABLE sayinn_sqlite_migrations (fingerprint TEXT PRIMARY KEY, completed TEXT NOT NULL, report TEXT NOT NULL)",
    );
    report.completed = new Date().toISOString();
    await client.query(
      "INSERT INTO sayinn_sqlite_migrations VALUES ($1,$2,$3)",
      [workspace.fingerprint, report.completed, JSON.stringify(report)],
    );
    await client.query("COMMIT");
    return report;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function main() {
  if (!process.env.DATABASE_URL)
    throw new Error("DATABASE_URL is required. No SQLite files were changed.");
  if (process.env.DEMO === "true")
    throw new Error("Migration cannot run in demo mode.");
  await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", () =>
      reject(new Error("Stop the running SaYinnHub server before migrating.")),
    );
    probe.listen(Number(process.env.PORT || 3001), "127.0.0.1", () =>
      probe.close(resolve),
    );
  });
  const rootFile = path.resolve(process.env.DB_FILE || "data/sayinn.sqlite");
  const live = readWorkspace(rootFile);
  const saved = await backupSqlite(path.dirname(rootFile));
  const snapshot = readWorkspace(
    path.join(saved.destination, path.basename(rootFile)),
  );
  if (live.fingerprint !== snapshot.fingerprint)
    throw new Error(
      "SQLite changed during backup. Stop all writers and retry.",
    );
  console.log(`Backup saved and integrity-checked: ${saved.destination}`);
  const lease = acquirePostgres(process.env.DATABASE_URL);
  let client;
  try {
    client = await lease.pool.connect();
    const report = await migrateWorkspace(client, snapshot, {
      verifySource: () => {
        if (readWorkspace(rootFile).fingerprint !== snapshot.fingerprint)
          throw new Error(
            "SQLite changed during migration. Import rolled back; stop all writers and retry.",
          );
      },
    });
    writeFileSync(
      path.join(saved.destination, "postgres-migration.json"),
      JSON.stringify(report, null, 2),
    );
    console.log(
      `Migration committed: ${report.schemas.length} schemas, ${report.schemas.reduce((n, s) => n + s.tables.length, 0)} tables verified by row count and SHA-256 content digest.`,
    );
    console.log(
      "Original SQLite databases and previous backups were retained.",
    );
  } finally {
    if (client) client.release();
    await lease.close();
  }
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
)
  main().catch((error) => {
    console.error(error.code ? databaseError(error) : error.message);
    process.exitCode = 1;
  });
