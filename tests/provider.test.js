import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { database } from "../server/database.js";
import { createApp } from "../server/app.js";
import { createHub } from "../server/hub.js";
import {
  providerAgent,
  provisionCustomer,
  operatorDetails,
} from "./helpers/provider.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { canAccessPage } from "../client/src/permissions.js";

let db, app, provider;
const customer = {
  name: "Customer Owner",
  username: "customer",
  email: "customer@example.com",
  phone: "+959912345678",
  storeName: "Customer Shop",
};
const workspace = async (agent) =>
  (await agent.get("/api/v1/workspace").expect(200)).body;
beforeEach(async () => {
  db = await database("", ":memory:");
  app = await createHub(db, {
    demo: true,
    openShop: () => database("", ":memory:"),
  });
  provider = await providerAgent(db, app);
});
afterEach(async () => {
  await app.closeShops();
  await db.close();
});
async function signIn(details) {
  const client = request.agent(app);
  await client.post("/api/v1/auth/login").send(details).expect(200);
  return client;
}

test("only a locally created provider administrator can use the private dashboard and provisioning APIs", async () => {
  for (const [method, path] of [
    ["get", "/provider/dashboard"],
    ["post", "/provider/customers"],
    ["post", "/provider/shops"],
  ])
    await request(app)
      [method]("/api/v1" + path)
      .send({})
      .expect(401);
  const view = await workspace(provider);
  assert.equal(view.providerOnly, true);
  assert.equal(view.user.isProviderAdmin, true);
  assert.equal(view.user.role, "PROVIDER");
  assert.equal(canAccessPage("Provider", view.user), true);
  assert.equal(canAccessPage("Products", view.user), false);
  const { owner } = await provisionCustomer(provider, app, customer);
  const ownerView = await workspace(owner);
  assert.equal(ownerView.user.isProviderAdmin, false);
  assert.equal(canAccessPage("Provider", ownerView.user), false);
  for (const [method, path] of [
    ["get", "/provider/dashboard"],
    ["post", "/provider/customers"],
    ["post", "/provider/shops"],
  ])
    await owner[method]("/api/v1" + path)
      .send({})
      .expect(403);
  await owner
    .put("/api/v1/profile")
    .send({
      name: customer.name,
      username: customer.username,
      email: customer.email,
      phone: customer.phone,
      image: "",
      isProviderAdmin: true,
    })
    .expect(200);
  await owner.get("/api/v1/provider/dashboard").expect(403);
  await provider
    .post("/api/v1/provider/customers")
    .send({ ...customer, isProviderAdmin: true })
    .expect(400);
  await provider
    .post("/api/v1/provider/shops")
    .send({ ...customer })
    .expect(400);
  // Being a provider does not confer membership in the customer's business.
  const memberships = await db.query(
    "SELECT m.* FROM memberships m JOIN provider_admins p ON p.account_id=m.account_id",
  );
  assert.equal(memberships.length, 0);
});

test("public owner signup and customer shop creation are blocked, while member signup remains owner-reviewed", async () => {
  const before = await db.query("SELECT * FROM shops");
  await request(app)
    .post("/api/v1/auth/register")
    .send({ ...customer, role: "OWNER", password: "CustomerStrong123!" })
    .expect(403);
  await provider
    .post("/api/v1/auth/register")
    .send({ ...customer, role: "OWNER", password: "CustomerStrong123!" })
    .expect(403);
  assert.deepEqual(await db.query("SELECT * FROM shops"), before);
  const { response, owner } = await provisionCustomer(provider, app, customer);
  await owner
    .post("/api/v1/account/shops")
    .send({ storeName: "Unapproved shop" })
    .expect(403);
  await request(app).post("/api/v1/setup").send({}).expect(401);
  await owner.post("/api/v1/setup").send({}).expect(404);
  await request(app)
    .post("/api/v1/auth/register")
    .send({
      name: "Public Member",
      username: "member",
      email: "member@example.com",
      phone: customer.phone,
      password: "MemberStrong123!",
      role: "MEMBER",
      shopCode: response.body.shopCode,
      isProviderAdmin: true,
    })
    .expect(201);
  await request(app)
    .post("/api/v1/auth/login")
    .send({
      username: "member",
      password: "MemberStrong123!",
      shopCode: response.body.shopCode,
    })
    .expect(401);
  const member = (await workspace(owner)).team.find(
    (u) => u.username === "member",
  );
  await owner
    .patch("/api/v1/team/" + member.id)
    .send({ active: true })
    .expect(200);
  const cashier = await signIn({
    username: "member",
    password: "MemberStrong123!",
    shopCode: response.body.shopCode,
  });
  const view = await workspace(cashier);
  assert.equal(view.user.role, "CASHIER");
  assert.equal(view.user.canManageInventory, false);
  assert.equal(view.user.isProviderAdmin, false);
  await cashier.get("/api/v1/provider/dashboard").expect(403);
  await cashier
    .post("/api/v1/account/shops")
    .send({ storeName: "Bypass" })
    .expect(403);
});

test("new owners must replace the temporary password before any business API, and old sessions/credentials stop working", async () => {
  const result = (
    await provider.post("/api/v1/provider/customers").send(customer).expect(201)
  ).body;
  const login = {
    shopCode: result.shopCode,
    username: result.username,
    password: result.temporaryPassword,
  };
  const owner = await signIn(login),
    other = await signIn(login);
  for (const [method, path, body] of [
    ["get", "/workspace"],
    ["get", "/account/shops"],
    ["get", "/provider/dashboard"],
    ["get", "/permissions"],
    ["put", "/profile", {}],
    ["post", "/sales", {}],
    ["post", "/account/shops/join", { shopCode: "main" }],
  ]) {
    const denied = await owner[method]("/api/v1" + path)
      .send(body)
      .expect(428);
    assert.equal(denied.body.error.code, "PASSWORD_CHANGE_REQUIRED");
  }
  await owner.get("/api/v1/status").expect(200);
  await owner
    .put("/api/v1/profile/password")
    .send({ currentPassword: "wrong", password: "CustomerOwn123!" })
    .expect(400);
  await owner
    .put("/api/v1/profile/password")
    .send({ currentPassword: result.temporaryPassword, password: "short" })
    .expect(400);
  await owner
    .put("/api/v1/profile/password")
    .send({
      currentPassword: result.temporaryPassword,
      password: result.temporaryPassword,
    })
    .expect(400);
  await owner
    .put("/api/v1/profile/password")
    .send({
      currentPassword: result.temporaryPassword,
      password: "CustomerOwn123!",
      confirmPassword: "Different123!",
    })
    .expect(400);
  await owner
    .put("/api/v1/profile/password")
    .send({
      currentPassword: result.temporaryPassword,
      password: "CustomerOwn123!",
      confirmPassword: "CustomerOwn123!",
    })
    .expect(200);
  const view = await workspace(owner);
  assert.equal(view.user.role, "OWNER");
  assert.equal(view.products.length, 0);
  await other.get("/api/v1/workspace").expect(401);
  await request(app).post("/api/v1/auth/login").send(login).expect(401);
  const fresh = await signIn({ ...login, password: "CustomerOwn123!" });
  await fresh.get("/api/v1/workspace").expect(200);
  const directory = (
    await provider.get("/api/v1/provider/dashboard").expect(200)
  ).body;
  assert.equal(
    directory.customers.find((c) => c.id === result.accountId)
      .mustChangePassword,
    false,
  );
  const hash = (
    await db.query("SELECT password FROM accounts WHERE id=?", [
      result.accountId,
    ])
  )[0].password;
  const storedEvents = JSON.stringify(
    await db.query("SELECT * FROM provider_audit"),
  );
  assert.equal(storedEvents.includes(result.temporaryPassword), false);
  assert.equal(JSON.stringify(directory).includes(hash), false);
  assert.equal(
    JSON.stringify(directory).includes(result.temporaryPassword),
    false,
  );
});

test("provider-created additional shops share the owner's existing login and preserve shop isolation", async () => {
  const { response, owner } = await provisionCustomer(provider, app, customer);
  const account = (
    await db.query("SELECT * FROM accounts WHERE id=?", [
      response.body.accountId,
    ])
  )[0];
  const created = (
    await provider
      .post("/api/v1/provider/shops")
      .send({ ownerAccountId: account.id, storeName: "Customer Branch" })
      .expect(201)
  ).body;
  assert.notEqual(created.shopCode, response.body.shopCode);
  assert.equal(created.homeCode, response.body.shopCode);
  assert.equal(created.temporaryPassword, undefined);
  assert.equal(
    (
      await db.query("SELECT password FROM accounts WHERE id=?", [account.id])
    )[0].password,
    account.password,
  );
  assert.equal(
    (
      await db.query("SELECT * FROM account_security WHERE account_id=?", [
        account.id,
      ])
    ).length,
    0,
  );
  assert.equal(
    (await owner.get("/api/v1/account/shops").expect(200)).body.shops.length,
    2,
  );
  await owner
    .post("/api/v1/account/shops/switch")
    .send({ shopCode: created.shopCode })
    .expect(200);
  const second = await workspace(owner);
  assert.equal(second.settings.storeName, "Customer Branch");
  assert.equal(second.user.role, "OWNER");
  assert.equal(second.products.length, 0);
  await owner
    .post("/api/v1/account/shops/switch")
    .send({ shopCode: response.body.shopCode })
    .expect(200);
  assert.equal((await workspace(owner)).settings.storeName, customer.storeName);
  const dashboard = (
    await provider.get("/api/v1/provider/dashboard").expect(200)
  ).body;
  assert.equal(
    dashboard.shops.filter((s) => s.owner_account_id === account.id).length,
    2,
  );
  assert.equal(
    dashboard.customers.filter((c) => c.id === account.id).length,
    1,
  );
  assert.ok(
    dashboard.audit.some(
      (a) =>
        a.action === "Customer shop created" && a.record === created.shopCode,
    ),
  );
  assert.equal((await workspace(provider)).providerOnly, true);
});

test("existing shops appear in the provider directory without forcing a password change or altering business data", async () => {
  const before = await db.query("SELECT * FROM products ORDER BY id");
  const legacy = await signIn({
    shopCode: "main",
    username: "owner",
    password: "Owner123!",
  });
  const dashboard = (
    await provider.get("/api/v1/provider/dashboard").expect(200)
  ).body;
  assert.ok(dashboard.shops.some((s) => s.shop_code === "main"));
  assert.deepEqual(
    await db.query("SELECT * FROM products ORDER BY id"),
    before,
  );
  assert.equal((await workspace(legacy)).user.isProviderAdmin, false);
  assert.equal((await workspace(legacy)).products.length, 8);
  await assert.rejects(
    db.query("UPDATE provider_audit SET action=?", ["Tampered"]),
    /insert-only/,
  );
  await assert.rejects(db.query("DELETE FROM provider_audit"), /insert-only/);
  await db.query("DELETE FROM provider_admins");
  await provider.get("/api/v1/provider/dashboard").expect(403);
});

test("legacy session upgrades enforce temporary-password activation too", async () => {
  const oldApp = await createApp(db);
  const legacyLogin = await request(oldApp)
    .post("/api/v1/auth/login")
    .send({ username: "owner", password: "Owner123!" })
    .expect(200);
  const cookie = legacyLogin.headers["set-cookie"][0].split(";")[0];
  const normal = await signIn({
    shopCode: "main",
    username: "owner",
    password: "Owner123!",
  });
  const accountId = (
    await db.query(
      "SELECT id FROM accounts WHERE home_code='main' AND username='owner'",
    )
  )[0].id;
  await db.query("INSERT INTO account_security VALUES (?,1)", [accountId]);
  const response = await request(app)
    .get("/api/v1/workspace")
    .set("Cookie", cookie)
    .expect(428);
  assert.equal(response.body.error.code, "PASSWORD_CHANGE_REQUIRED");
  await normal.post("/api/v1/auth/logout").send({}).expect(200);
});

test("provider administrators can change their own password and revoke other provider sessions", async () => {
  const previous = await signIn({
    shopCode: "provider",
    username: operatorDetails.username,
    password: operatorDetails.password,
  });
  await provider
    .put("/api/v1/profile/password")
    .send({
      currentPassword: operatorDetails.password,
      password: "ProviderRotated123!",
      confirmPassword: "ProviderRotated123!",
    })
    .expect(200);
  await provider.get("/api/v1/provider/dashboard").expect(200);
  await previous.get("/api/v1/provider/dashboard").expect(401);
  await request(app)
    .post("/api/v1/auth/login")
    .send({
      shopCode: "provider",
      username: operatorDetails.username,
      password: operatorDetails.password,
    })
    .expect(401);
  const fresh = await signIn({
    shopCode: "provider",
    username: operatorDetails.username,
    password: "ProviderRotated123!",
  });
  await fresh.get("/api/v1/provider/dashboard").expect(200);
  const events = await db.query("SELECT * FROM provider_audit WHERE action=?", [
    "Provider password changed",
  ]);
  assert.equal(events.length, 1);
  assert.equal(JSON.stringify(events).includes("ProviderRotated123!"), false);
});

test("failed provider provisioning cannot expose a partial customer or ready shop", async (t) => {
  t.mock.method(console, "error", () => {});
  await db.query(
    "CREATE TRIGGER fail_provision BEFORE INSERT ON provider_audit WHEN NEW.action='Customer and shop created' BEGIN SELECT RAISE(ABORT, 'fixture provisioning failure'); END",
  );
  await provider.post("/api/v1/provider/customers").send(customer).expect(500);
  assert.equal(
    (
      await db.query("SELECT id FROM accounts WHERE username=?", [
        customer.username,
      ])
    ).length,
    0,
  );
  assert.equal(
    (
      await db.query("SELECT shop_code FROM provider_shops WHERE name=?", [
        customer.storeName,
      ])
    ).length,
    0,
  );
  assert.equal(
    (await db.query("SELECT code FROM shops WHERE ready=1")).length,
    0,
  );
  const reserved = (await db.query("SELECT code FROM shops WHERE ready=0"))[0];
  assert.ok(reserved);
  await request(app)
    .post("/api/v1/auth/register")
    .send({
      ...customer,
      role: "MEMBER",
      password: "CustomerStrong123!",
      shopCode: reserved.code,
    })
    .expect(404);
  await db.query("DROP TRIGGER fail_provision");
  await provisionCustomer(provider, app, customer);
  assert.equal(
    (await db.query("SELECT code FROM shops WHERE ready=1")).length,
    1,
  );
});

test("provider access and required first-password change survive a backend restart", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "sayinn-provider-"));
  let persistentDb, persistentApp;
  async function boot() {
    persistentDb = await database("", path.join(folder, "root.sqlite"));
    persistentApp = await createHub(persistentDb, {
      openShop: (code) => database("", path.join(folder, code + ".sqlite")),
    });
  }
  try {
    await boot();
    const admin = await providerAgent(persistentDb, persistentApp);
    const created = (
      await admin.post("/api/v1/provider/customers").send(customer).expect(201)
    ).body;
    await persistentApp.closeShops();
    persistentApp = undefined;
    await persistentDb.close();
    persistentDb = undefined;
    await boot();
    const owner = request.agent(persistentApp),
      operator = request.agent(persistentApp);
    await owner
      .post("/api/v1/auth/login")
      .send({
        shopCode: created.shopCode,
        username: created.username,
        password: created.temporaryPassword,
      })
      .expect(200);
    await owner.get("/api/v1/workspace").expect(428);
    await operator
      .post("/api/v1/auth/login")
      .send({
        shopCode: "provider",
        username: operatorDetails.username,
        password: operatorDetails.password,
      })
      .expect(200);
    const dashboard = (
      await operator.get("/api/v1/provider/dashboard").expect(200)
    ).body;
    assert.equal(
      dashboard.customers.find((c) => c.id === created.accountId)
        .mustChangePassword,
      true,
    );
    await owner
      .put("/api/v1/profile/password")
      .send({
        currentPassword: created.temporaryPassword,
        password: "RestartPassword123!",
      })
      .expect(200);
    assert.equal(
      (await owner.get("/api/v1/workspace").expect(200)).body.user.role,
      "OWNER",
    );
  } finally {
    await persistentApp?.closeShops();
    await persistentDb?.close();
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
