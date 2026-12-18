import { providerAgent, provisionCustomer } from "./helpers/provider.js";
// Explicit opt-in: npm run test:postgres. Only generated disposable schemas
// are used; the public schema and migrated shop schemas are never test targets.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import request from "supertest";
import { database } from "../server/database.js";
import { createApp } from "../server/app.js";
import { createHub } from "../server/hub.js";
import { acquirePostgres, validateSchema } from "../server/postgres.js";
import { readWorkspace, migrateWorkspace } from "../scripts/migrate-sqlite.js";
import { createDataTools } from "../server/ai/tools.js";

const url = process.env.DATABASE_URL;
if (!url)
  throw new Error("DATABASE_URL is required for PostgreSQL integration tests.");
process.env.NODE_ENV = "test";
process.env.TRUST_PROXY = "none";
const schema = () => "sayinn_" + randomUUID().replaceAll("-", "");

test(
  "AI assistant uses PostgreSQL totals, scoped chats and atomic revisions in a disposable schema",
  { timeout: 120000 },
  async () => {
    const name = schema(),
      lease = acquirePostgres(url);
    let db;
    try {
      db = await database(url, ":memory:", name);
      const aiClient = {
        config: { enabled: true, models: ["synthetic-test-model"] },
        async complete({ messages, reserve, validate }) {
          await reserve();
          const call =
            messages.at(-1).role === "tool"
              ? {
                  name: "respond",
                  arguments: JSON.stringify({
                    text: "Inventory checked. [S1]",
                  }),
                }
              : { name: "inventory_summary", arguments: "{}" };
          const message = {
            role: "assistant",
            content: null,
            tool_calls: [
              { id: randomUUID(), type: "function", function: call },
            ],
          };
          return {
            model: "synthetic-test-model",
            message,
            result: validate(message),
          };
        },
      };
      const app = await createApp(db, { demo: true, aiClient });
      const owner = request.agent(app),
        cashier = request.agent(app);
      await owner
        .post("/api/v1/auth/login")
        .send({ username: "owner", password: "Owner123!" })
        .expect(200);
      await cashier
        .post("/api/v1/auth/login")
        .send({ username: "cashier", password: "Cashier123!" })
        .expect(200);
      const answer = await owner
        .post("/api/v1/ai/chat")
        .send({ message: "Inventory", revision: 0 })
        .expect(200);
      const inventory = answer.body.answer.sources[0].data;
      assert.equal(typeof inventory.activeVariants, "number");
      assert.equal(typeof inventory.stockCostValue, "number");
      assert.equal(inventory.activeVariants, 8);
      assert.equal(
        (await owner.get("/api/v1/ai/chat")).body.messages.length,
        2,
      );
      assert.equal(
        (await cashier.get("/api/v1/ai/chat")).body.messages.length,
        0,
      );
      await owner
        .post("/api/v1/ai/chat")
        .send({ message: "Stale", revision: 0 })
        .expect(409);
      const reset = await owner.delete("/api/v1/ai/chat").expect(200);
      assert.equal(reset.body.revision, 2);
      const user = (
        await db.query("SELECT id,role FROM users WHERE role='CASHIER'")
      )[0];
      const today = new Date(Date.now() + 23400000).toISOString().slice(0, 10);
      const summary = await createDataTools(db, user)("sales_summary", {
        start: today,
        end: today,
      });
      assert.equal(typeof summary.data.netReceipts, "number");
      assert.equal("estimatedGrossProfit" in summary.data, false);
      const search = await createDataTools(db, user)("search_products", {
        query: "%_!",
      });
      assert.equal(search.data.matched, 0);
      const p = (
        await db.query("SELECT category,image FROM products LIMIT 1")
      )[0];
      const neverSold = await owner
        .post("/api/v1/products")
        .send({
          name: "Synthetic never sold item",
          variant: "Standard",
          category: p.category,
          price: 100,
          cost: 40,
          stock: 1,
          threshold: 1,
          image: p.image,
        })
        .expect(201);
      const unsold = await createDataTools(db, {
        ...user,
        role: "OWNER",
        canManageInventory: true,
      })("unsold_products", {});
      assert.ok(
        unsold.data.items.some((item) => item.id === neverSold.body.id),
      );
      assert.equal(unsold.range, undefined);
      const ownUnsold = await createDataTools(db, user)("unsold_products", {});
      assert.ok(ownUnsold.data.items.every((item) => !("cost" in item)));
      await db.query("INSERT INTO ai_daily_usage VALUES (?,?,30)", [
        user.id,
        today,
      ]);
      const limited = await cashier
        .post("/api/v1/ai/chat")
        .send({ message: "Help", revision: 0 })
        .expect(429);
      assert.equal(limited.body.error.code, "AI_USER_LIMIT");
    } finally {
      if (db) await db.close();
      await cleanup(lease.pool, [name]);
      await lease.close();
    }
  },
);
async function cleanup(pool, names) {
  for (const name of names) {
    validateSchema(name);
    await pool.query(`DROP SCHEMA "${name}" CASCADE`);
  }
}

test(
  "one reused PostgreSQL connection isolates concurrent tenants and rollback context",
  { timeout: 120000 },
  async () => {
    const parsed = new URL(url);
    parsed.searchParams.set("application_name", "sayinn-isolation-check");
    const connection = parsed.toString(),
      a = schema(),
      b = schema();
    const savedMax = process.env.PG_POOL_MAX;
    process.env.PG_POOL_MAX = "1";
    const lease = acquirePostgres(connection);
    if (savedMax === undefined) delete process.env.PG_POOL_MAX;
    else process.env.PG_POOL_MAX = savedMax;
    let first, second;
    try {
      assert.equal(lease.pool.options.max, 1);
      first = await database(connection, ":memory:", a);
      second = await database(connection, ":memory:", b);
      await first.query("INSERT INTO settings VALUES (1,?)", ["tenant A"]);
      await second.query("INSERT INTO settings VALUES (1,?)", ["tenant B"]);
      await Promise.all(
        Array.from({ length: 12 }, async (_, i) => {
          const row = (
            await (i % 2 ? second : first).query(
              "SELECT value FROM settings WHERE id=1",
            )
          )[0];
          assert.equal(row.value, i % 2 ? "tenant B" : "tenant A");
        }),
      );
      await assert.rejects(
        first.transaction(async (tx) => {
          await tx.query("UPDATE settings SET value=? WHERE id=1", ["wrong"]);
          throw new Error("rollback tenant A");
        }),
        /rollback tenant A/,
      );
      assert.equal(
        (await second.query("SELECT value FROM settings WHERE id=1"))[0].value,
        "tenant B",
      );
      assert.equal(
        (await first.query("SELECT value FROM settings WHERE id=1"))[0].value,
        "tenant A",
      );
      await first.query("DROP TABLE profiles");
      await assert.rejects(
        first.query("SELECT * FROM profiles"),
        (error) => error.code === "42P01",
      );
    } finally {
      if (first) await first.close();
      if (second) await second.close();
      await cleanup(lease.pool, [a, b]);
      await lease.close();
    }
  },
);

test(
  "PostgreSQL checkout, rollback, concurrent stock, idempotency, refunds and tenant isolation",
  { timeout: 180000 },
  async () => {
    const first = schema(),
      second = schema();
    const db = await database(url, ":memory:", first);
    let other;
    const lease = acquirePostgres(url);
    try {
      const app = await createApp(db, { demo: true });
      const owner = request.agent(app),
        cashier = request.agent(app);
      await owner
        .post("/api/v1/auth/login")
        .send({ username: "owner", password: "Owner123!" })
        .expect(200);
      await cashier
        .post("/api/v1/auth/login")
        .send({ username: "cashier", password: "Cashier123!" })
        .expect(200);
      await owner.post("/api/v1/shifts/open").send({ opening: 0 }).expect(200);
      await cashier
        .post("/api/v1/shifts/open")
        .send({ opening: 0 })
        .expect(200);
      const product = (
        await db.query("SELECT * FROM products ORDER BY sku")
      )[0];
      await db.query("UPDATE products SET stock=1 WHERE id=?", [product.id]);
      const payload = (key = randomUUID(), amount = product.price) => ({
        lines: [{ id: product.id, qty: 1 }],
        payments: [{ method: "Cash", amount }],
        idempotency: key,
      });
      await owner
        .post("/api/v1/sales")
        .send(payload(randomUUID(), 0))
        .expect(400);
      assert.equal(
        (
          await db.query("SELECT stock FROM products WHERE id=?", [product.id])
        )[0].stock,
        1,
      );
      const outcomes = await Promise.all([
        owner.post("/api/v1/sales").send(payload()),
        cashier.post("/api/v1/sales").send(payload()),
      ]);
      assert.deepEqual(outcomes.map((r) => r.status).sort(), [201, 409]);
      const winner = outcomes.find((r) => r.status === 201).body;
      assert.equal(
        (
          await db.query("SELECT stock FROM products WHERE id=?", [product.id])
        )[0].stock,
        0,
      );
      await owner
        .post(`/api/v1/sales/${winner.id}/refund`)
        .send({
          productId: product.id,
          qty: 1,
          restock: true,
          reason: "Integration test return",
        })
        .expect(200);
      assert.equal(
        (
          await db.query("SELECT stock FROM products WHERE id=?", [product.id])
        )[0].stock,
        1,
      );
      const repeated = payload();
      const sold = await owner.post("/api/v1/sales").send(repeated).expect(201);
      const replay = await owner
        .post("/api/v1/sales")
        .send(repeated)
        .expect(201);
      assert.equal(replay.body.id, sold.body.id);
      other = await database(url, ":memory:", second);
      assert.equal((await other.query("SELECT * FROM users")).length, 0);
      await assert.rejects(
        other.transaction(async (tx) => {
          await tx.query("INSERT INTO settings VALUES (1,?)", ["rollback"]);
          throw new Error("rollback");
        }),
        /rollback/,
      );
      assert.equal((await other.query("SELECT * FROM settings")).length, 0);
      assert.equal((await db.query("SELECT * FROM users")).length, 2);
      await assert.rejects(db.query("DELETE FROM audit"));
    } finally {
      if (other) await other.close();
      await db.close();
      await cleanup(lease.pool, [first, ...(other ? [second] : [])]);
      await lease.close();
    }
  },
);

test(
  "SQLite root and shop migration preserves content and rejects overwrite atomically",
  { timeout: 180000 },
  async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "sayinn-migration-"));
    const file = path.join(folder, "sayinn.sqlite");
    await mkdir(path.join(folder, "shops"));
    const sqlite = await database("", file);
    let hub;
    const lease = acquirePostgres(url);
    const rootSchema = schema(),
      shopSchemas = new Map();
    let client;
    const tenantSchema = (code) => {
      if (!shopSchemas.has(code)) shopSchemas.set(code, schema());
      return shopSchemas.get(code);
    };
    try {
      const local = await createApp(sqlite, { demo: true });
      const owner = request.agent(local);
      await owner
        .post("/api/v1/auth/login")
        .send({ username: "owner", password: "Owner123!" })
        .expect(200);
      await owner.post("/api/v1/shifts/open").send({ opening: 0 }).expect(200);
      const product = (
        await sqlite.query("SELECT * FROM products ORDER BY sku")
      )[0];
      await owner
        .post("/api/v1/sales")
        .send({
          lines: [{ id: product.id, qty: 1 }],
          payments: [{ method: "Cash", amount: product.price }],
          idempotency: randomUUID(),
        })
        .expect(201);
      hub = await createHub(sqlite, {
        openShop: (code) =>
          database("", path.join(folder, "shops", code + ".sqlite")),
      });
      const provider = await providerAgent(sqlite, hub);
      await provisionCustomer(provider, hub, {
        name: "Migration Test",
        username: "migrator",
        email: "migration@example.com",
        phone: "09123456789",
        password: "Migration123!",
        storeName: "Migration Test Shop",
      });
      const workspace = readWorkspace(file);
      const expectedSales = workspace.sources[0].tables.find(
        (t) => t.name === "sales",
      ).rows.length;
      assert.equal(workspace.sources.length, 2);
      client = await lease.pool.connect();
      const report = await migrateWorkspace(client, workspace, {
        rootSchema,
        tenantSchema,
      });
      assert.equal(report.schemas.length, 2);
      assert.equal(
        report.schemas[0].tables.find((t) => t.name === "sales").rows,
        expectedSales,
      );
      assert.equal(
        report.schemas[0].tables.find((t) => t.name === "accounts").rows,
        2,
      );
      await assert.rejects(
        migrateWorkspace(client, workspace, { rootSchema, tenantSchema }),
        /refuses to overwrite/,
      );
      assert.equal(
        (
          await client.query(
            `SELECT count(*)::int AS n FROM "${rootSchema}".sales`,
          )
        ).rows[0].n,
        expectedSales,
      );
      const abortedRoot = schema(),
        abortedShop = schema();
      await assert.rejects(
        migrateWorkspace(client, workspace, {
          rootSchema: abortedRoot,
          tenantSchema: () => abortedShop,
          verifySource: () => {
            throw new Error("Source changed");
          },
        }),
        /Source changed/,
      );
      const absent = await client.query(
        "SELECT schema_name FROM information_schema.schemata WHERE schema_name=ANY($1)",
        [[abortedRoot, abortedShop]],
      );
      assert.equal(absent.rows.length, 0);
      const migrated = await database(url, ":memory:", rootSchema);
      try {
        const app = await createApp(migrated);
        await request(app)
          .post("/api/v1/auth/login")
          .send({ username: "owner", password: "Owner123!" })
          .expect(200);
      } finally {
        await migrated.close();
      }
    } finally {
      if (client) client.release();
      if (hub) await hub.closeShops();
      await sqlite.close();
      const existing = await lease.pool.query(
        "SELECT schema_name FROM information_schema.schemata WHERE schema_name=ANY($1)",
        [[rootSchema, ...shopSchemas.values()]],
      );
      await cleanup(
        lease.pool,
        existing.rows.map((r) => r.schema_name),
      );
      await lease.close();
      const relative = path.relative(
        path.resolve(tmpdir()),
        path.resolve(folder),
      );
      assert.ok(
        relative && !relative.startsWith("..") && !path.isAbsolute(relative),
      );
      await rm(folder, { recursive: true, force: true });
    }
  },
);

test(
  "PostgreSQL adds default-deny inventory permissions without changing existing shop records and persists grants",
  { timeout: 120000 },
  async () => {
    const name = schema();
    const lease = acquirePostgres(url);
    let db;
    try {
      db = await database(url, ":memory:", name);
      await createApp(db, { demo: true });
      const users = await db.query("SELECT * FROM users ORDER BY id");
      const products = await db.query("SELECT * FROM products ORDER BY id");
      const sales = await db.query("SELECT * FROM sales ORDER BY id");
      // Simulate a shop created before this feature.
      await db.query("DROP TABLE user_permissions");
      await db.close();
      db = undefined;
      db = await database(url, ":memory:", name);
      let app = await createApp(db, { demo: true });
      assert.deepEqual(
        await db.query("SELECT * FROM users ORDER BY id"),
        users,
      );
      assert.deepEqual(
        await db.query("SELECT * FROM products ORDER BY id"),
        products,
      );
      assert.deepEqual(
        await db.query("SELECT * FROM sales ORDER BY id"),
        sales,
      );
      let owner = request.agent(app),
        cashier = request.agent(app);
      await owner
        .post("/api/v1/auth/login")
        .send({ username: "owner", password: "Owner123!" })
        .expect(200);
      await cashier
        .post("/api/v1/auth/login")
        .send({ username: "cashier", password: "Cashier123!" })
        .expect(200);
      const member = (await cashier.get("/api/v1/workspace").expect(200)).body
        .user;
      assert.equal(member.canManageInventory, false);
      await cashier.get("/api/v1/products/archived").expect(403);
      await owner
        .patch("/api/v1/team/" + member.id + "/permissions")
        .send({ canManageInventory: true })
        .expect(200);
      await cashier.get("/api/v1/products/archived").expect(200);
      await db.close();
      db = undefined;
      db = await database(url, ":memory:", name);
      app = await createApp(db, { demo: true });
      owner = request.agent(app);
      cashier = request.agent(app);
      await owner
        .post("/api/v1/auth/login")
        .send({ username: "owner", password: "Owner123!" })
        .expect(200);
      await cashier
        .post("/api/v1/auth/login")
        .send({ username: "cashier", password: "Cashier123!" })
        .expect(200);
      assert.equal(
        (await cashier.get("/api/v1/permissions").expect(200)).body
          .canManageInventory,
        true,
      );
      await owner
        .patch("/api/v1/team/" + member.id + "/permissions")
        .send({ canManageInventory: false })
        .expect(200);
      await cashier
        .post("/api/v1/inventory/" + products[0].id)
        .send({ delta: 1, reason: "Denied" })
        .expect(403);
      await cashier.get("/api/v1/workspace").expect(200);
    } finally {
      await db?.close();
      const existing = await lease.pool.query(
        "SELECT schema_name FROM information_schema.schemata WHERE schema_name=$1",
        [name],
      );
      await cleanup(
        lease.pool,
        existing.rows.map((r) => r.schema_name),
      );
      await lease.close();
    }
  },
);

test(
  "PostgreSQL provider dashboard provisions isolated customers, requires password activation, and links additional shops",
  { timeout: 240000 },
  async () => {
    const rootSchema = schema(),
      tenantSchemas = new Map();
    const lease = acquirePostgres(url);
    let db, app;
    try {
      db = await database(url, ":memory:", rootSchema);
      app = await createHub(db, {
        openShop: (code) => {
          if (!tenantSchemas.has(code)) tenantSchemas.set(code, schema());
          return database(url, ":memory:", tenantSchemas.get(code));
        },
      });
      const provider = await providerAgent(db, app);
      assert.equal(
        (await provider.get("/api/v1/workspace").expect(200)).body.providerOnly,
        true,
      );
      const details = {
        name: "PG Customer",
        username: "pg-customer",
        email: "pg@example.com",
        phone: "09123456789",
        storeName: "PG Test Shop",
      };
      await request(app)
        .post("/api/v1/auth/register")
        .send({ ...details, role: "OWNER", password: "BlockedOwner123!" })
        .expect(403);
      const created = (
        await provider
          .post("/api/v1/provider/customers")
          .send(details)
          .expect(201)
      ).body;
      const owner = request.agent(app);
      await owner
        .post("/api/v1/auth/login")
        .send({
          shopCode: created.shopCode,
          username: created.username,
          password: created.temporaryPassword,
        })
        .expect(200);
      assert.equal(
        (await owner.get("/api/v1/workspace").expect(428)).body.error.code,
        "PASSWORD_CHANGE_REQUIRED",
      );
      await owner
        .put("/api/v1/profile/password")
        .send({
          currentPassword: created.temporaryPassword,
          password: "CustomerPrivate123!",
        })
        .expect(200);
      assert.equal(
        (await owner.get("/api/v1/workspace").expect(200)).body.user
          .isProviderAdmin,
        false,
      );
      await owner.get("/api/v1/provider/dashboard").expect(403);
      await owner
        .post("/api/v1/account/shops")
        .send({ storeName: "Denied" })
        .expect(403);
      const additional = (
        await provider
          .post("/api/v1/provider/shops")
          .send({ ownerAccountId: created.accountId, storeName: "PG Branch" })
          .expect(201)
      ).body;
      await owner
        .post("/api/v1/account/shops/switch")
        .send({ shopCode: additional.shopCode })
        .expect(200);
      const workspace = (await owner.get("/api/v1/workspace").expect(200)).body;
      assert.equal(workspace.settings.storeName, "PG Branch");
      assert.equal(workspace.products.length, 0);
      const dashboard = (
        await provider.get("/api/v1/provider/dashboard").expect(200)
      ).body;
      assert.equal(dashboard.customers.length, 1);
      assert.equal(dashboard.shops.length, 2);
      assert.equal(dashboard.customers[0].mustChangePassword, false);
      assert.equal(
        JSON.stringify(dashboard).includes(created.temporaryPassword),
        false,
      );
      assert.notEqual(
        tenantSchemas.get(created.shopCode),
        tenantSchemas.get(additional.shopCode),
      );
      assert.equal(
        (
          await db.query(
            "SELECT m.* FROM memberships m JOIN provider_admins p ON p.account_id=m.account_id",
          )
        ).length,
        0,
      );
      await assert.rejects(
        db.query("DELETE FROM provider_audit"),
        /insert-only/,
      );
    } finally {
      await app?.closeShops();
      await db?.close();
      const existing = await lease.pool.query(
        "SELECT schema_name FROM information_schema.schemata WHERE schema_name=ANY($1)",
        [[rootSchema, ...tenantSchemas.values()]],
      );
      await cleanup(
        lease.pool,
        existing.rows.map((r) => r.schema_name),
      );
      await lease.close();
    }
  },
);
