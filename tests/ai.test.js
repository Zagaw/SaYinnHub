import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { database } from "../server/database.js";
import { createApp } from "../server/app.js";
import { createHub } from "../server/hub.js";
import {
  createOpenRouter,
  assistantConfig,
  defaultModels,
} from "../server/ai/openrouter.js";
import {
  createDataTools,
  dateRange,
  permissionStamp,
  toolDefinitions,
  validateCalls,
} from "../server/ai/tools.js";
import { canAccessPage } from "../client/src/permissions.js";

let db, app, owner, cashier, users, sent, handler, aiClient;
const tool = (name, args = {}) => ({
  id: randomUUID(),
  type: "function",
  function: { name, arguments: JSON.stringify(args) },
});
beforeEach(async () => {
  sent = [];
  handler = () => [
    tool("respond", { text: "Please ask about your permitted shop data." }),
  ];
  aiClient = createOpenRouter({
    config: assistantConfig({ OPENROUTER_API_KEY: "test-only" }),
    fetchImpl: async (url, options) => {
      if (url.endsWith("/models"))
        return Response.json({
          data: defaultModels.map((id) => ({
            id,
            pricing: { prompt: "0", completion: "0" },
            supported_parameters: ["tools", "tool_choice"],
          })),
        });
      const body = JSON.parse(options.body);
      sent.push(body);
      return Response.json({
        model: body.model,
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: await handler(body),
            },
          },
        ],
      });
    },
  });
  db = await database("", ":memory:");
  app = await createApp(db, { demo: true, aiClient });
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
  users = await db.query("SELECT id,role FROM users");
});
afterEach(async () => db.close());
const ownerUser = () => ({
  ...users.find((u) => u.role === "OWNER"),
  canManageInventory: true,
});
const cashierUser = (inventory = false) => ({
  ...users.find((u) => u.role === "CASHIER"),
  canManageInventory: inventory,
});
const ask = (agent, message = "Help me", revision = 0) =>
  agent.post("/api/v1/ai/chat").send({ message, revision, language: "en" });
const range = { start: "2000-01-01", end: "2000-12-31" };

test("only members reach the assistant; provider-only accounts have no page access", async () => {
  await request(app).get("/api/v1/ai/chat").expect(401);
  await request(app)
    .post("/api/v1/ai/chat")
    .send({ message: "hello", revision: 0 })
    .expect(401);
  assert.equal(canAccessPage("AI Assistant", ownerUser()), true);
  assert.equal(canAccessPage("AI Assistant", cashierUser()), true);
  assert.equal(
    canAccessPage("AI Assistant", { role: "PROVIDER", isProviderAdmin: true }),
    false,
  );
});
test("product and inventory tools redact cost for all cashiers and enforce permissions against forged calls", async () => {
  const selling = createDataTools(db, cashierUser());
  const inventory = createDataTools(db, cashierUser(true));
  const own = createDataTools(db, ownerUser());
  for (const execute of [selling, inventory]) {
    const result = await execute("search_products", { query: "" });
    assert.ok(result.data.items.length);
    assert.ok(result.data.items.every((p) => !("cost" in p)));
  }
  for (const name of ["inventory_summary", "categories", "stock_movements"])
    await assert.rejects(selling(name, {}), /Inventory access|Invalid input/);
  await assert.rejects(
    selling("search_products", { includeArchived: true }),
    /Inventory access/,
  );
  await assert.rejects(
    selling("search_products", { lowStockOnly: true }),
    /Inventory access/,
  );
  await assert.rejects(selling("run_sql", {}), /not available/);
  assert.ok(
    (await own("search_products", {})).data.items.every((p) => "cost" in p),
  );
  assert.equal(
    "stockCostValue" in (await inventory("inventory_summary", {})).data,
    false,
  );
  assert.equal(
    typeof (await own("inventory_summary", {})).data.stockCostValue,
    "number",
  );
  assert.equal(
    toolDefinitions(cashierUser()).some(
      (t) => t.function.name === "inventory_summary",
    ),
    false,
  );
  await assert.rejects(
    selling("sales_summary", { ...range, userId: ownerUser().id }),
    /Unrecognized key/,
  );
});
test("sales totals cover more than 1000 receipts with Yangon boundaries, historical costs and returns; cashier scope is own only", async () => {
  await db.query("DELETE FROM refunds");
  await db.query("DELETE FROM sales");
  const product = (await db.query("SELECT * FROM products LIMIT 1"))[0];
  const shift = (await db.query("SELECT id FROM shifts LIMIT 1"))[0].id;
  const insert = async (id, userId, created, refunds = []) =>
    db.query("INSERT INTO sales VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [
      id,
      id,
      userId,
      shift,
      null,
      created,
      100,
      0,
      0,
      100,
      0,
      JSON.stringify([
        {
          id: product.id,
          name: "Historic item",
          variant: "v",
          price: 100,
          cost: 40,
          qty: 1,
        },
      ]),
      "[]",
      JSON.stringify(refunds),
      id,
      "hash",
    ]);
  await db.transaction(async (tx) => {
    for (let i = 0; i < 1005; i++)
      await tx.query(
        "INSERT INTO sales VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [
          "bulk" + i,
          "bulk" + i,
          ownerUser().id,
          shift,
          null,
          "2000-02-01T00:00:00.000Z",
          100,
          0,
          0,
          100,
          0,
          JSON.stringify([
            {
              id: product.id,
              name: "Historic item",
              variant: "v",
              price: 100,
              cost: 40,
              qty: 1,
            },
          ]),
          "[]",
          "[]",
          "bulk" + i,
          "hash",
        ],
      );
  });
  await insert("own", cashierUser().id, "2000-02-01T01:00:00.000Z", [
    { productId: product.id, qty: 1, amount: 100 },
  ]);
  await insert("outside", ownerUser().id, "2000-01-31T17:29:59.999Z");
  await insert("end", ownerUser().id, "2000-02-01T17:30:00.000Z");
  const day = { start: "2000-02-01", end: "2000-02-01" };
  const result = (await createDataTools(db, ownerUser())("sales_summary", day))
    .data;
  assert.equal(result.receipts, 1006);
  assert.equal(result.netReceipts, 100500);
  assert.equal(result.estimatedGrossProfit, 60300);
  assert.equal(result.daily[0].day, "2000-02-01");
  const mine = (await createDataTools(db, cashierUser())("sales_summary", day))
    .data;
  assert.equal(mine.receipts, 1);
  assert.equal(mine.netReceipts, 0);
  assert.equal("estimatedGrossProfit" in mine, false);
  const top = (await createDataTools(db, cashierUser())("top_products", day))
    .data.items[0];
  assert.equal(top.units, 0);
  assert.equal("cost" in top, false);
  assert.equal(
    (await createDataTools(db, cashierUser())("recent_sales", day)).data.items
      .length,
    1,
  );
});
test("range and tool validation reject invalid dates, oversized ranges, writes and duplicate call IDs", () => {
  for (const args of [
    { start: "2000-02-30", end: "2000-03-01" },
    { start: "2001-01-01", end: "2000-01-01" },
    { start: "2000-01-01", end: "2001-01-01" },
  ])
    assert.throws(() => dateRange(args));
  assert.equal(
    dateRange({ start: "2000-02-01", end: "2000-02-01" })[0],
    "2000-01-31T17:30:00.000Z",
  );
  const c = tool("respond", { text: "okay" });
  assert.throws(() => validateCalls({ tool_calls: [c, c] }));
  assert.throws(() =>
    validateCalls({ tool_calls: [tool("delete_product", {})] }),
  );
});
test("chat queries fresh data, returns sources, persists history and never sends customer contact details", async () => {
  handler = (body) =>
    body.messages.at(-1).role === "tool"
      ? [tool("respond", { text: "Here are the current products. [S1]" })]
      : [tool("search_products", { query: "serum" })];
  const result = await ask(cashier, "Find serum").expect(200);
  assert.equal(result.body.answer.sources[0].title, "search_products");
  assert.equal(result.body.answer.sources[0].timezone, "Asia/Yangon");
  assert.ok(
    result.body.answer.sources[0].data.items.every((p) => !("cost" in p)),
  );
  const outbound = JSON.stringify(sent);
  const customer = (await db.query("SELECT * FROM customers LIMIT 1"))[0];
  assert.equal(outbound.includes(customer.phone), false);
  assert.equal(outbound.includes(customer.name), false);
  const current = (await cashier.get("/api/v1/ai/chat").expect(200)).body;
  assert.equal(current.messages.length, 2);
  assert.equal(current.revision, 1);
  assert.equal((await owner.get("/api/v1/ai/chat")).body.messages.length, 0);
  await ask(cashier, "stale revision").expect(409);
  const reset = (await cashier.delete("/api/v1/ai/chat").expect(200)).body;
  assert.equal(reset.revision, 2);
  assert.equal((await cashier.get("/api/v1/ai/chat")).body.messages.length, 0);
});
test("permission changes invalidate history and block in-flight results before another external request", async () => {
  const member = cashierUser().id;
  await db.query("INSERT INTO user_permissions VALUES (?,1)", [member]);
  await ask(cashier).expect(200);
  assert.equal((await cashier.get("/api/v1/ai/chat")).body.messages.length, 2);
  await db.query(
    "UPDATE user_permissions SET manage_inventory=0 WHERE user_id=?",
    [member],
  );
  assert.equal((await cashier.get("/api/v1/ai/chat")).body.messages.length, 0);
  handler = async () => {
    await db.query("UPDATE users SET active=0 WHERE id=?", [member]);
    return [tool("search_products", {})];
  };
  const before = sent.length;
  await ask(cashier, "products", 1).expect(409);
  assert.equal(sent.length, before + 1);
});

test("starting a new chat while an answer is in flight cannot restore the cleared conversation", async () => {
  let release, observed;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const started = new Promise((resolve) => {
    observed = resolve;
  });
  handler = async () => {
    observed();
    await gate;
    return [tool("respond", { text: "Old answer" })];
  };
  const pending = ask(owner).then((response) => response);
  await started;
  try {
    await owner.delete("/api/v1/ai/chat").expect(200);
  } finally {
    release();
  }
  const result = await pending;
  assert.equal(result.status, 409);
  assert.equal(result.body.error.code, "AI_CHAT_CHANGED");
  assert.equal((await owner.get("/api/v1/ai/chat")).body.messages.length, 0);
});
test("daily and per-turn request bounds fail safely without saving partial conversations", async () => {
  const id = cashierUser().id;
  const day = new Date(Date.now() + 23400000).toISOString().slice(0, 10);
  await db.query("INSERT INTO ai_daily_usage VALUES (?,?,30)", [id, day]);
  const result = await ask(cashier).expect(429);
  assert.equal(result.body.error.code, "AI_USER_LIMIT");
  assert.equal(sent.length, 0);
  assert.equal((await cashier.get("/api/v1/ai/chat")).body.messages.length, 0);
});

test("repeated lookups are reused and force a final answer; submitted secrets never reach OpenRouter", async () => {
  const blocked = await ask(
    owner,
    "OPENROUTER_API_KEY=private-do-not-send",
  ).expect(400);
  assert.equal(blocked.body.error.code, "AI_SECRET_INPUT");
  assert.equal(sent.length, 0);
  handler = (body) =>
    body.tools.length === 1
      ? [tool("respond", { text: "Here is the permitted help. [S1]" })]
      : [tool("system_help", { topic: "general" })];
  const result = await ask(owner).expect(200);
  assert.equal(result.body.answer.sources.length, 1);
  assert.equal(sent.length, 3);
  assert.equal(result.body.requests, 3);
  assert.equal(sent.at(-1).tools[0].function.name, "respond");
});

test("never-sold products use all history, exclude returned sales, respect dates, archive access and cashier scope", async () => {
  const own = createDataTools(db, ownerUser()),
    mine = createDataTools(db, cashierUser());
  await db.query("DELETE FROM refunds");
  await db.query("DELETE FROM sales");
  const ps = await db.query("SELECT * FROM products ORDER BY id");
  const shift = (await db.query("SELECT id FROM shifts LIMIT 1"))[0].id;
  const add = async (p, id, userId, created, returned = false) =>
    db.query("INSERT INTO sales VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [
      id,
      id,
      userId,
      shift,
      null,
      created,
      100,
      0,
      0,
      100,
      0,
      JSON.stringify([
        { id: p.id, name: p.name, price: 100, cost: 40, qty: 1 },
      ]),
      "[]",
      JSON.stringify(
        returned ? [{ productId: p.id, qty: 1, amount: 100 }] : [],
      ),
      id,
      "hash",
    ]);
  await add(
    ps[0],
    "historic-owner-sale",
    ownerUser().id,
    "1999-01-01T00:00:00.000Z",
  );
  await add(
    ps[1],
    "cashier-returned",
    cashierUser().id,
    "2000-01-01T00:00:00.000Z",
    true,
  );
  await db.query("UPDATE products SET archived=1 WHERE id=?", [ps[2].id]);
  const all = (await own("unsold_products", {})).data;
  assert.equal(all.matched, ps.length - 3);
  assert.ok(
    all.items.every((p) => ![ps[0].id, ps[1].id, ps[2].id].includes(p.id)),
  );
  assert.ok(all.items.every((p) => "cost" in p));
  assert.equal(
    (await own("unsold_products", { includeArchived: true })).data.matched,
    ps.length - 2,
  );
  const personal = (await mine("unsold_products", {})).data;
  assert.ok(personal.items.some((p) => p.id === ps[0].id));
  assert.ok(personal.items.every((p) => !("cost" in p)));
  assert.ok(personal.items.every((p) => p.id !== ps[1].id));
  await assert.rejects(
    mine("unsold_products", { includeArchived: true }),
    /Inventory access/,
  );
  const period = (
    await own("unsold_products", { start: "2000-01-01", end: "2000-01-01" })
  ).data;
  assert.ok(period.items.some((p) => p.id === ps[0].id));
  assert.equal(
    period.items.some((p) => p.id === ps[1].id),
    false,
  );
  await assert.rejects(own("unsold_products", { start: "2000-01-01" }), /both/);
  const partial = (await own("unsold_products", { limit: 1 })).data;
  assert.equal(partial.items.length, 1);
  assert.equal(partial.partial, true);
});

test("the unsold-item question completes with one lookup and one answer", async () => {
  handler = (body) =>
    body.messages.at(-1).role === "tool"
      ? [
          tool("respond", {
            text: "These products have no recorded sales. [S1]",
          }),
        ]
      : [tool("unsold_products", {})];
  const result = await ask(owner, "what item has not been sold yet?").expect(
    200,
  );
  assert.equal(result.body.requests, 2);
  assert.equal(result.body.answer.sources.length, 1);
  assert.equal(result.body.answer.sources[0].title, "unsold_products");
  assert.equal(result.body.answer.sources[0].range, undefined);
});

test("fallback attempts cannot consume the three requests reserved to finish an answer", async () => {
  aiClient.complete = async ({ messages, tools, reserve, validate }) => {
    if (tools.length > 1) {
      // Two failed providers, then one successful data request.
      await reserve();
      await reserve();
      await reserve();
      const message = {
        role: "assistant",
        content: null,
        tool_calls: [tool("inventory_summary", {})],
      };
      return { model: "synthetic-data", message, result: validate(message) };
    }
    // The last backup must still have enough budget to produce the answer.
    await reserve();
    await reserve();
    await reserve();
    const message = {
      role: "assistant",
      content: null,
      tool_calls: [tool("respond", { text: "Inventory checked. [S1]" })],
    };
    return { model: "synthetic-answer", message, result: validate(message) };
  };
  const result = await ask(owner).expect(200);
  assert.equal(result.body.requests, 7);
  assert.equal(result.body.answer.sources.length, 1);
});

test("root account logout during generation invalidates the answer before any tool data leaves the shop", async () => {
  const hub = await createHub(db, { demo: true, aiClient });
  try {
    const agent = request.agent(hub);
    await agent
      .post("/api/v1/auth/login")
      .send({ shopCode: "main", username: "owner", password: "Owner123!" })
      .expect(200);
    handler = async () => {
      await db.query("DELETE FROM account_sessions");
      return [tool("search_products", {})];
    };
    const result = await ask(agent).expect(409);
    assert.equal(result.body.error.code, "AI_CONTEXT_CHANGED");
    assert.equal(sent.length, 1);
    assert.equal(
      (
        await db.query("SELECT messages FROM ai_chats WHERE user_id=?", [
          ownerUser().id,
        ])
      )[0].messages,
      "[]",
    );
  } finally {
    await hub.closeShops();
  }
});
test("tool injection cannot execute unapproved queries or writes", async () => {
  const before = await db.query("SELECT COUNT(*) AS count FROM products");
  handler = () => [tool("run_sql", { sql: "DELETE FROM products" })];
  await ask(owner).expect(503);
  assert.deepEqual(
    await db.query("SELECT COUNT(*) AS count FROM products"),
    before,
  );
  assert.equal((await owner.get("/api/v1/ai/chat")).body.messages.length, 0);
});
test("tenant stores cannot expose one shop's chat or products to another shop", async () => {
  const other = await database("", ":memory:");
  try {
    await createApp(other, { demo: true, shopCode: "other" });
    await db.query("INSERT INTO ai_chats VALUES (?,?,?,1,?)", [
      ownerUser().id,
      permissionStamp(ownerUser()),
      JSON.stringify([
        { role: "assistant", content: "Private first-shop answer" },
      ]),
      new Date().toISOString(),
    ]);
    assert.equal((await other.query("SELECT * FROM ai_chats")).length, 0);
    const id = (await db.query("SELECT id FROM products LIMIT 1"))[0].id;
    const result = await createDataTools(other, {
      role: "OWNER",
      canManageInventory: true,
    })("stock_movements", { productId: id, ...range });
    assert.fail("Cross-shop ID should not exist: " + result);
  } catch (e) {
    assert.match(e.message, /not found in this shop/);
  } finally {
    await other.close();
  }
});
