import { test } from "node:test";
import assert from "node:assert/strict";
import { rootCertificates } from "node:tls";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { postgresConnectionString } from "../server/postgres-config.js";
import { postgresEnvironment } from "../scripts/dev-postgres.js";

test("normal PostgreSQL development refuses SQLite fallback and demo inheritance", () => {
  assert.throws(() => postgresEnvironment({}), /will not fall back/);
  const env = postgresEnvironment({
    DATABASE_URL: "postgresql://user:password@localhost:5432/test",
    DEMO: "true",
    ALLOW_SQLITE: "true",
  });
  assert.equal(env.DEMO, "false");
  assert.equal(env.ALLOW_SQLITE, "false");
  assert.ok(env.DATABASE_URL);
});

test("Supabase certificate paths survive pg URI parsing with full verification", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "sayinn TLS "));
  const certificate = path.join(folder, "root.crt");
  try {
    await writeFile(certificate, rootCertificates[0]);
    const url = postgresConnectionString(
      "postgresql://postgres.test:password@aws-0-example.pooler.supabase.com:5432/postgres?sslmode=require&uselibpqcompat=true",
      { PGSSLROOTCERT: certificate },
    );
    assert.equal(new URL(url).searchParams.get("sslmode"), "verify-full");
    assert.equal(new URL(url).searchParams.has("uselibpqcompat"), false);
    const client = new pg.Client({ connectionString: url });
    assert.equal(client.connectionParameters.ssl.ca, rootCertificates[0]);
    assert.notEqual(client.connectionParameters.ssl.rejectUnauthorized, false);
    assert.equal(
      client.connectionParameters.ssl.checkServerIdentity,
      undefined,
    );
    assert.throws(
      () =>
        postgresConnectionString(url, {
          PGSSLROOTCERT: path.join(folder, "missing.crt"),
        }),
      /PGSSLROOTCERT/,
    );
  } finally {
    const relative = path.relative(
      path.resolve(tmpdir()),
      path.resolve(folder),
    );
    assert.ok(
      relative && !relative.startsWith("..") && !path.isAbsolute(relative),
    );
    await rm(folder, { recursive: true, force: true });
  }
});
