// Synthetic account/workspace in disposable schemas. Never changes live shops.
import pg from "pg";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import request from "supertest";
import { database } from "../server/database.js";
import { createHub } from "../server/hub.js";
import { acquirePostgres, validateSchema } from "../server/postgres.js";
import { databaseError } from "../server/postgres-config.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required.");
process.env.NODE_ENV = "test";
process.env.TRUST_PROXY = "none";
const rootSchema = "sayinn_" + randomUUID().replaceAll("-", "");
const shops = new Map();
const root = await database(url, ":memory:", rootSchema);
const lease = acquirePostgres(url);
let hub;
let messages = 0,
  tracking = false;
const originalQuery = pg.Client.prototype.query;
pg.Client.prototype.query = function (...args) {
  if (tracking) messages++;
  return originalQuery.apply(this, args);
};
const measurements = {};
async function measure(name, action) {
  messages = 0;
  tracking = true;
  const start = performance.now();
  try {
    await action();
  } finally {
    tracking = false;
    measurements[name] = {
      ms: Math.round(performance.now() - start),
      sqlMessages: messages,
    };
  }
}
const openShop = (code) => {
  if (!shops.has(code))
    shops.set(code, "sayinn_" + randomUUID().replaceAll("-", ""));
  return database(url, ":memory:", shops.get(code));
};
try {
  hub = await createHub(root, { openShop });
  const registration = await request(hub)
    .post("/api/v1/auth/register")
    .send({
      role: "OWNER",
      name: "Performance Check",
      username: "performance",
      email: "performance@example.com",
      phone: "09123456789",
      password: "Performance123!",
      storeName: "Performance Check",
    })
    .expect(201);
  await hub.closeShops();
  hub = await createHub(root, { openShop });
  const agent = request.agent(hub);
  const credentials = {
    shopCode: registration.body.shopCode,
    username: "performance",
    password: "Performance123!",
  };
  await measure("coldLogin", () =>
    agent.post("/api/v1/auth/login").send(credentials).expect(200),
  );
  await measure("workspace", () => agent.get("/api/v1/workspace").expect(200));
  await measure("categoryCreate", () =>
    agent
      .post("/api/v1/categories")
      .send({ name: "Performance Category" })
      .expect(201),
  );
  await measure("workspaceAfterCategory", () =>
    agent.get("/api/v1/workspace").expect(200),
  );
  await measure("logout", () =>
    agent.post("/api/v1/auth/logout").send({}).expect(200),
  );
  await measure("warmLogin", () =>
    agent.post("/api/v1/auth/login").send(credentials).expect(200),
  );
  console.log(JSON.stringify(measurements));
} catch (error) {
  console.error(error.code ? databaseError(error) : error.message);
  process.exitCode = 1;
} finally {
  pg.Client.prototype.query = originalQuery;
  if (hub) await hub.closeShops();
  await root.close();
  for (const name of [rootSchema, ...shops.values()]) {
    validateSchema(name);
    await lease.pool.query(`DROP SCHEMA IF EXISTS "${name}" CASCADE`);
  }
  await lease.close();
}
