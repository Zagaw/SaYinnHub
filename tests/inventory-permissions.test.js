import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { database } from "../server/database.js";
import { createApp } from "../server/app.js";
import { canAccessPage, workspacePage } from "../client/src/permissions.js";

let db, owner, cashier, member, product;
const workspace = async (agent) =>
  (await agent.get("/api/v1/workspace").expect(200)).body;
beforeEach(async () => {
  db = await database("", ":memory:");
  const app = await createApp(db, { demo: true });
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
  const data = await workspace(cashier);
  member = data.user;
  product = data.products[0];
});
afterEach(() => db.close());
const permission = (allowed) =>
  owner
    .patch(`/api/v1/team/${member.id}/permissions`)
    .send({ canManageInventory: allowed })
    .expect(200);

async function deniedInventory() {
  for (const [method, path, body] of [
    ["post", "/products", {}],
    ["post", "/categories", { name: "Forbidden" }],
    [
      "put",
      "/categories/" + encodeURIComponent(product.category),
      { name: "Forbidden rename" },
    ],
    ["delete", "/categories/" + encodeURIComponent(product.category)],
    ["put", "/products/" + product.id, {}],
    ["patch", "/products/" + product.id, { archived: true }],
    ["patch", "/products/" + product.id, { archived: false }],
    ["get", "/products/archived"],
    ["post", "/inventory/" + product.id, { delta: 1, reason: "Delivery" }],
    ["get", "/inventory/" + product.id + "/movements"],
    ["post", "/product-templates/variants", {}],
    ["put", "/product-templates/" + product.templateId, {}],
    ["post", "/images", { purpose: "product", data: "fake" }],
  ]) {
    const res = await cashier[method]("/api/v1" + path)
      .send(body)
      .expect(403);
    assert.equal(res.body.error.code, "INVENTORY_ACCESS_REQUIRED", path);
  }
}

test("existing and newly created cashiers default to selling only, regardless of submitted permissions", async () => {
  assert.equal(member.canManageInventory, false);
  assert.equal((await workspace(owner)).user.canManageInventory, true);
  assert.equal(
    (await workspace(owner)).team.find((u) => u.id === member.id)
      .canManageInventory,
    false,
  );
  await owner
    .post("/api/v1/team")
    .send({
      name: "New Cashier",
      username: "new-cashier",
      password: "CashierStrong123!",
      canManageInventory: true,
    })
    .expect(201);
  assert.equal(
    (await workspace(owner)).team.find((u) => u.username === "new-cashier")
      .canManageInventory,
    false,
  );
  await deniedInventory();
  assert.equal((await workspace(cashier)).products.length > 0, true);
  assert.ok((await workspace(cashier)).products.every((p) => !("cost" in p)));
});

test("grant and revoke affect the same session immediately, retain POS, and audit exact changes", async () => {
  await permission(true);
  assert.equal((await workspace(cashier)).user.canManageInventory, true);
  await cashier
    .post("/api/v1/inventory/" + product.id)
    .send({ delta: 2, reason: "Delivery" })
    .expect(200);
  await cashier
    .patch("/api/v1/products/" + product.id)
    .send({ archived: true })
    .expect(200);
  const archived = (await cashier.get("/api/v1/products/archived").expect(200))
    .body;
  assert.ok(archived.some((p) => p.id === product.id));
  assert.ok(archived.every((p) => !("cost" in p)));
  await cashier
    .patch("/api/v1/products/" + product.id)
    .send({ archived: false })
    .expect(200);
  // Repeated saves are idempotent and do not add misleading audit events.
  await permission(true);
  await permission(false);
  await deniedInventory();
  assert.equal(
    (await cashier.get("/api/v1/permissions").expect(200)).body
      .canManageInventory,
    false,
  );
  await cashier.post("/api/v1/shifts/open").send({ opening: 0 }).expect(200);
  const before = (await workspace(cashier)).products.find(
    (p) => p.id === product.id,
  ).stock;
  const sale = (
    await cashier
      .post("/api/v1/sales")
      .send({
        lines: [{ id: product.id, qty: 1 }],
        payments: [{ method: "Cash", amount: product.price }],
        idempotency: randomUUID(),
      })
      .expect(201)
  ).body;
  assert.ok(sale.lines.every((l) => !("cost" in l)));
  assert.equal(
    (await workspace(cashier)).products.find((p) => p.id === product.id).stock,
    before - 1,
  );
  const events = await db.query(
    "SELECT * FROM audit WHERE action=? ORDER BY created",
    ["Cashier inventory access changed"],
  );
  assert.equal(events.length, 2);
  const details = events.map((e) => JSON.parse(e.details));
  assert.deepEqual(
    details.map((d) => [
      d.before.canManageInventory,
      d.after.canManageInventory,
    ]),
    [
      [false, true],
      [true, false],
    ],
  );
  assert.ok(events.every((e) => e.record === member.id));
  const actorId = (await workspace(owner)).user.id;
  assert.ok(details.every((d) => d.actorId === actorId));
});

test("inventory cashiers create audited categories and use them for products while form settings remain owner-only", async () => {
  await permission(true);
  const created = await cashier
    .post("/api/v1/categories")
    .send({
      name: "  Cashier category  ",
      fields: [{ id: "private", label: "Forbidden field", type: "text" }],
    })
    .expect(201);
  assert.equal(created.body.name, "Cashier category");
  assert.deepEqual(created.body.fields, []);
  const event = (
    await db.query("SELECT * FROM audit WHERE id=?", [created.body.audit.id])
  )[0];
  assert.equal(event.actor, member.name);
  assert.equal(event.action, "Category created");
  assert.equal(event.record, "Cashier category");
  assert.equal(
    (await workspace(cashier)).categories.some(
      (c) => c.name === "Cashier category",
    ),
    true,
  );
  assert.equal(
    (await workspace(owner)).categories.some(
      (c) => c.name === "Cashier category",
    ),
    true,
  );
  await cashier
    .post("/api/v1/categories")
    .send({ name: "Cashier category" })
    .expect(409);
  for (const name of ["", " ", "x".repeat(101)])
    await cashier.post("/api/v1/categories").send({ name }).expect(400);
  assert.equal(
    (
      await db.query("SELECT id FROM audit WHERE action=? AND record=?", [
        "Category created",
        "Cashier category",
      ])
    ).length,
    1,
  );
  await cashier
    .put("/api/v1/categories/Cashier%20category/fields")
    .send({ fields: [] })
    .expect(403);
  const item = await cashier
    .post("/api/v1/products")
    .send({
      name: "Item in new category",
      variant: "Standard",
      category: "Cashier category",
      price: 1500,
      stock: 2,
      threshold: 1,
      image: product.image,
    })
    .expect(201);
  assert.equal(
    (await workspace(cashier)).products.find((p) => p.id === item.body.id)
      .category,
    "Cashier category",
  );
  await permission(false);
  await cashier
    .post("/api/v1/categories")
    .send({ name: "After revocation" })
    .expect(403);
  assert.equal(
    (
      await db.query("SELECT name FROM category_fields WHERE name=?", [
        "After revocation",
      ])
    ).length,
    0,
  );
});

test("inventory cashiers rename categories without losing variant data and cannot delete active or archived inventory", async () => {
  await permission(true);
  await cashier
    .post("/api/v1/categories")
    .send({ name: "Cashier rename" })
    .expect(201);
  await owner
    .put("/api/v1/categories/Cashier%20rename/fields")
    .send({
      fields: [
        { id: "material", label: "Material", type: "text", required: true },
      ],
    })
    .expect(200);
  const categoryBefore = (
    await db.query("SELECT * FROM category_fields WHERE name=?", [
      "Cashier rename",
    ])
  )[0];
  const ids = [];
  for (const variant of ["Active", "Archived"]) {
    const created = await cashier
      .post("/api/v1/products")
      .send({
        name: "Renamed category product",
        variant,
        category: "Cashier rename",
        price: 1500,
        stock: 2,
        threshold: 1,
        image: product.image,
        customFields: { material: variant === "Active" ? "Cotton" : "Silk" },
      })
      .expect(201);
    ids.push(created.body.id);
  }
  await cashier
    .patch("/api/v1/products/" + ids[1])
    .send({ archived: true })
    .expect(200);
  await cashier
    .put("/api/v1/categories/Cashier%20rename")
    .send({ name: "Cashier renamed" })
    .expect(200);
  const rows = await db.query(
    "SELECT id,category,stock,archived FROM products WHERE id IN (?,?) ORDER BY archived",
    ids,
  );
  assert.equal(rows.length, 2);
  assert.ok(
    rows.every((p) => p.category === "Cashier renamed" && p.stock === 2),
  );
  assert.deepEqual(
    rows.map((p) => p.archived),
    [0, 1],
  );
  const values = await db.query(
    "SELECT product_id,category,value FROM product_fields WHERE product_id IN (?,?)",
    ids,
  );
  assert.equal(values.length, 2);
  assert.ok(
    values.every(
      (f) =>
        f.category === "Cashier renamed" &&
        JSON.parse(f.value).material ===
          (f.product_id === ids[0] ? "Cotton" : "Silk"),
    ),
  );
  const template = (
    await db.query("SELECT * FROM product_templates WHERE name=?", [
      "Renamed category product",
    ])
  )[0];
  assert.equal(template.category, "Cashier renamed");
  assert.equal(template.fields, categoryBefore.fields);
  const categoryAfter = (
    await db.query("SELECT * FROM category_fields WHERE name=?", [
      "Cashier renamed",
    ])
  )[0];
  assert.equal(categoryAfter.fields, categoryBefore.fields);
  assert.equal(
    (
      await db.query("SELECT * FROM category_fields WHERE name=?", [
        "Cashier rename",
      ])
    ).length,
    0,
  );
  const visible = (await workspace(cashier)).products.find(
    (p) => p.id === ids[0],
  );
  assert.equal(visible.category, "Cashier renamed");
  assert.deepEqual(visible.customFields, { material: "Cotton" });
  // Conflicting renames roll back instead of moving or merging existing inventory.
  await cashier
    .put("/api/v1/categories/Cashier%20renamed")
    .send({ name: product.category })
    .expect(409);
  await cashier
    .put("/api/v1/categories/Cashier%20renamed")
    .send({ name: " " })
    .expect(400);
  await cashier
    .put("/api/v1/categories/Missing")
    .send({ name: "Missing renamed" })
    .expect(404);
  await cashier.delete("/api/v1/categories/Cashier%20renamed").expect(409);
  await cashier
    .patch("/api/v1/products/" + ids[0])
    .send({ archived: true })
    .expect(200);
  await cashier.delete("/api/v1/categories/Cashier%20renamed").expect(409);
  assert.equal(
    (
      await db.query("SELECT id FROM products WHERE category=?", [
        "Cashier renamed",
      ])
    ).length,
    2,
  );
  const audit = await db.query(
    "SELECT * FROM audit WHERE action=? AND record=?",
    ["Category renamed", "Cashier rename"],
  );
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor, member.name);
  assert.deepEqual(JSON.parse(audit[0].details), { name: "Cashier renamed" });
});

test("inventory cashiers rename and delete empty categories with audits; revocation blocks both actions", async () => {
  await permission(true);
  await cashier
    .post("/api/v1/categories")
    .send({ name: "Cashier empty" })
    .expect(201);
  await cashier
    .put("/api/v1/categories/Cashier%20empty")
    .send({ name: "Ready for removal" })
    .expect(200);
  await cashier.delete("/api/v1/categories/Ready%20for%20removal").expect(200);
  assert.equal(
    (await workspace(owner)).categories.some((c) =>
      ["Cashier empty", "Ready for removal"].includes(c.name),
    ),
    false,
  );
  const removed = await db.query(
    "SELECT * FROM audit WHERE action=? AND record=?",
    ["Category removed", "Ready for removal"],
  );
  assert.equal(removed.length, 1);
  assert.equal(removed[0].actor, member.name);
  await cashier
    .post("/api/v1/categories")
    .send({ name: "Revoked category" })
    .expect(201);
  await permission(false);
  await cashier
    .put("/api/v1/categories/Revoked%20category")
    .send({ name: "Forbidden rename" })
    .expect(403);
  await cashier.delete("/api/v1/categories/Revoked%20category").expect(403);
  assert.equal(
    (
      await db.query("SELECT name FROM category_fields WHERE name=?", [
        "Revoked category",
      ])
    ).length,
    1,
  );
  assert.equal(
    (
      await db.query("SELECT * FROM audit WHERE record=? AND action IN (?,?)", [
        "Revoked category",
        "Category renamed",
        "Category removed",
      ])
    ).length,
    0,
  );
});

test("inventory grants never allow cashier privilege escalation or owner administration", async () => {
  await permission(true);
  for (const path of [member.id, (await workspace(owner)).user.id]) {
    await cashier
      .patch(`/api/v1/team/${path}/permissions`)
      .send({ canManageInventory: true })
      .expect(403);
  }
  await owner
    .patch(`/api/v1/team/${(await workspace(owner)).user.id}/permissions`)
    .send({ canManageInventory: false })
    .expect(404);
  await owner
    .patch("/api/v1/team/not-in-this-shop/permissions")
    .send({ canManageInventory: true })
    .expect(404);
  await owner
    .patch(`/api/v1/team/${member.id}/permissions`)
    .send({ canManageInventory: "true" })
    .expect(400);
  await cashier.post("/api/v1/team").send({}).expect(403);
  await cashier.put("/api/v1/settings").send({}).expect(403);
  await cashier.put("/api/v1/payment-methods").send({}).expect(403);
  await cashier.get("/api/v1/reports/sales").expect(403);
  await cashier
    .put(
      "/api/v1/categories/" + encodeURIComponent(product.category) + "/fields",
    )
    .send({ fields: [] })
    .expect(403);
  await cashier
    .put("/api/v1/products/" + product.id)
    .send({ ...product, cost: 123 })
    .expect(403);
  assert.deepEqual((await workspace(cashier)).team, []);
  assert.deepEqual((await workspace(cashier)).audit, []);
});

test("routes and legacy Inventory hashes respect current inventory permission", () => {
  for (const page of [
    "Products",
    "Inventory",
    "Team",
    "Reports",
    "Settings",
    "Categories",
    "Activity",
    "Overview",
  ]) {
    assert.equal(canAccessPage(page, member), false, page);
    assert.equal(workspacePage(page, member), "Point of sale", page);
  }
  const granted = { ...member, canManageInventory: true };
  assert.equal(workspacePage("Inventory", granted), "Products");
  assert.equal(canAccessPage("Products", granted), true);
  assert.equal(canAccessPage("Categories", granted), true);
  assert.equal(workspacePage("Categories", granted), "Categories");
  assert.equal(canAccessPage("Team", granted), false);
  assert.equal(workspacePage("Point of sale", member), "Point of sale");
  assert.equal(workspacePage("Unknown route", { role: "OWNER" }), "Overview");
});
