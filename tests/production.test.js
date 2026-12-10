import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { runtimeConfig, proxyTrust } from "../server/runtime.js";
import { configureHealth } from "../server/health.js";
import {
  acquirePostgres,
  inSchema,
  queryInSchema,
  postgresPoolMode,
} from "../server/postgres.js";

test("production binding and configuration fail closed", () => {
  const production = {
    NODE_ENV: "production",
    DATABASE_URL: "postgres://unused",
    APP_ORIGIN: "https://pos.example.com",
  };
  assert.deepEqual(runtimeConfig({}), { host: "127.0.0.1", port: 3001 });
  assert.equal(runtimeConfig(production).host, "0.0.0.0");
  assert.deepEqual(
    runtimeConfig({ ...production, HOST: "127.0.0.1", PORT: "10000" }),
    { host: "127.0.0.1", port: 10000 },
  );
  for (const change of [
    { DATABASE_URL: "" },
    { DEMO: "true" },
    { APP_ORIGIN: "http://pos.example.com" },
    { PORT: "0" },
  ])
    assert.throws(() => runtimeConfig({ ...production, ...change }));
});

test("proxy trust ignores forged leftmost addresses and defaults to no trust", async () => {
  assert.equal(proxyTrust({}), false);
  assert.throws(() => proxyTrust({ TRUST_PROXY: "true" }));
  assert.throws(() => proxyTrust({ TRUST_PROXY: "render" }));
  const app = express();
  app.set("trust proxy", proxyTrust({ TRUST_PROXY: "render", RENDER: "true" }));
  app.get("/", (req, res) => res.json({ ip: req.ip, protocol: req.protocol }));
  const response = await request(app)
    .get("/")
    .set("X-Forwarded-For", "192.0.2.123, 198.51.100.9")
    .set("X-Forwarded-Proto", "https");
  assert.deepEqual(response.body, { ip: "198.51.100.9", protocol: "https" });
  app.set("trust proxy", proxyTrust({}));
  const direct = await request(app)
    .get("/")
    .set("X-Forwarded-For", "192.0.2.123");
  assert.notEqual(direct.body.ip, "192.0.2.123");
});

test("readiness checks DB, hides errors, recovers, and rejects during shutdown", async () => {
  let failed = false;
  const app = express();
  configureHealth(app, {
    query: async () => {
      if (failed) throw new Error("secret connection string");
      return [];
    },
  });
  await request(app).get("/readyz").expect(200, { status: "ready" });
  failed = true;
  await request(app).get("/readyz").expect(503, { status: "not_ready" });
  await request(app).get("/healthz").expect(200);
  failed = false;
  await request(app).get("/readyz").expect(200);
  app.beginShutdown();
  await request(app).get("/readyz").expect(503);
  await request(app).get("/healthz").expect(503);
});

test("slow readiness probes time out and share one pending DB operation", async () => {
  let calls = 0;
  let finish;
  const app = express();
  configureHealth(
    app,
    {
      query: () => {
        calls++;
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    },
    { timeoutMs: 20 },
  );
  await Promise.all([
    request(app).get("/readyz").expect(503),
    request(app).get("/readyz").expect(503),
  ]);
  assert.equal(calls, 1);
  finish([]);
});

test("shop adapters share a pool and closing one cannot close another's pool", async () => {
  const first = acquirePostgres("postgres://unused-pool-test");
  const second = acquirePostgres("postgres://unused-pool-test");
  assert.equal(first.pool, second.pool);
  assert.equal(first.pool.options.max, 10);
  await first.close();
  await first.close();
  assert.equal(second.pool.ending, false);
  await second.close();
  assert.equal(second.pool.ended, true);
});

test("tenant context is transaction-local on reused clients, including rollback", async () => {
  const statements = [];
  const releases = [];
  const client = {
    query: async (sql, args) => {
      statements.push([sql, args]);
    },
    release: (error) => releases.push(error),
  };
  const pool = { connect: async () => client };
  const schemaA = "sayinn_" + "a".repeat(32);
  const schemaB = "sayinn_" + "b".repeat(32);
  await inSchema(pool, schemaA, async (c) => c.query("SELECT 'A'"));
  await assert.rejects(
    inSchema(pool, schemaB, async () => {
      throw new Error("abort");
    }),
    /abort/,
  );
  await inSchema(pool, undefined, async (c) => c.query("SELECT 'root'"));
  assert.deepEqual(
    statements
      .filter(([sql]) => sql.includes("set_config"))
      .map(([, args]) => args[0]),
    [schemaA, schemaB, "public"],
  );
  assert.equal(statements.filter(([sql]) => sql === "COMMIT").length, 2);
  assert.equal(statements.filter(([sql]) => sql === "ROLLBACK").length, 1);
  assert.equal(releases.length, 3);
  await assert.rejects(
    inSchema(pool, "public; DROP TABLE users", async () => {}),
    /Invalid shop schema/,
  );
});

test("a connection with failed rollback is discarded", async () => {
  let discarded;
  const failure = new Error("disconnected");
  const pool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql === "ROLLBACK") throw failure;
      },
      release: (error) => {
        discarded = error;
      },
    }),
  };
  await assert.rejects(
    inSchema(pool, undefined, async () => {
      throw new Error("query failed");
    }),
    /query failed/,
  );
  assert.equal(discarded, failure);
});

test("only known session/direct endpoints cache PostgreSQL session state", () => {
  assert.equal(
    postgresPoolMode(
      "postgres://u:p@aws-0-example.pooler.supabase.com:5432/postgres",
      {},
    ),
    "session",
  );
  assert.equal(
    postgresPoolMode("postgres://u:p@db.example.supabase.co:5432/postgres", {}),
    "session",
  );
  assert.equal(
    postgresPoolMode(
      "postgres://u:p@aws-0-example.pooler.supabase.com:6543/postgres",
      {},
    ),
    "transaction",
  );
  assert.equal(
    postgresPoolMode("postgres://u:p@unknown.example:5432/postgres", {}),
    "transaction",
  );
  assert.throws(
    () => postgresPoolMode("postgres://unused", { PG_POOL_MODE: "invalid" }),
    /PG_POOL_MODE/,
  );
});

test("reused session connections select the exact tenant before every context change", async () => {
  const statements = [];
  const client = {
    query: async (sql, args) => {
      statements.push([sql, args]);
    },
    release: () => {},
  };
  const pool = { connect: async () => client };
  const a = "sayinn_" + "a".repeat(32),
    b = "sayinn_" + "b".repeat(32);
  for (const selected of [a, a, b, undefined])
    await queryInSchema(pool, selected, (c) => c.query("SELECT 1"), "session");
  assert.deepEqual(
    statements
      .filter(([sql]) => sql.includes("set_config"))
      .map(([, args]) => args[0]),
    [a, b, "public"],
  );
  assert.equal(statements.filter(([sql]) => sql === "SELECT 1").length, 4);
  assert.equal(statements.filter(([sql]) => sql === "BEGIN").length, 0);
  await assert.rejects(
    queryInSchema(pool, "public,other", () => {}, "session"),
    /Invalid shop schema/,
  );
});

test("network timeouts discard the leased connection instead of reusing unknown state", async () => {
  const statements = [],
    released = [];
  const timeout = new Error("Query read timeout");
  const client = {
    query: async (sql) => {
      statements.push(sql);
    },
    release: (error) => released.push(error),
  };
  const pool = { connect: async () => client };
  await assert.rejects(
    queryInSchema(
      pool,
      undefined,
      () => {
        throw timeout;
      },
      "session",
    ),
    /Query read timeout/,
  );
  assert.equal(released[0], timeout);
  statements.length = 0;
  await assert.rejects(
    inSchema(pool, undefined, () => {
      throw timeout;
    }),
    /Query read timeout/,
  );
  assert.equal(released[1], timeout);
  assert.equal(statements.includes("ROLLBACK"), false);
});
