import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { passwordHash } from "./app.js";
import { personalDetails } from "./features/registration.js";

export const customerDetails = personalDetails
  .omit({ password: true })
  .extend({
    storeName: z.string().trim().min(1).max(150),
  })
  .strict();
export const additionalShopDetails = z
  .object({
    ownerAccountId: z.string().uuid(),
    storeName: z.string().trim().min(1).max(150),
  })
  .strict();
export const temporaryPassword = () =>
  "Sy9!" + randomBytes(24).toString("base64url");

export async function initializeProviderTables(db) {
  for (const sql of [
    "CREATE TABLE IF NOT EXISTS provider_admins (account_id TEXT PRIMARY KEY REFERENCES accounts(id), created TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS account_security (account_id TEXT PRIMARY KEY REFERENCES accounts(id), must_change_password INTEGER NOT NULL DEFAULT 0 CHECK(must_change_password IN (0,1)))",
    "CREATE TABLE IF NOT EXISTS provider_shops (shop_code TEXT PRIMARY KEY, owner_account_id TEXT NOT NULL REFERENCES accounts(id), name TEXT NOT NULL, created TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS provider_audit (id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, record TEXT NOT NULL, details TEXT NOT NULL, created TEXT NOT NULL)",
  ])
    await db.query(sql);
  if (db.dialect === "postgres")
    await db.transaction((tx) =>
      tx.query(
        "CREATE OR REPLACE FUNCTION sayinn_provider_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Provider audit rows are insert-only'; END; $$; CREATE OR REPLACE TRIGGER provider_audit_immutable BEFORE UPDATE OR DELETE ON provider_audit FOR EACH ROW EXECUTE FUNCTION sayinn_provider_audit_immutable()",
      ),
    );
  else {
    await db.query(
      "CREATE TRIGGER IF NOT EXISTS provider_audit_no_update BEFORE UPDATE ON provider_audit BEGIN SELECT RAISE(ABORT, 'Provider audit rows are insert-only'); END",
    );
    await db.query(
      "CREATE TRIGGER IF NOT EXISTS provider_audit_no_delete BEFORE DELETE ON provider_audit BEGIN SELECT RAISE(ABORT, 'Provider audit rows are insert-only'); END",
    );
  }
}

export async function providerAudit(tx, actor, action, record, details = {}) {
  await tx.query("INSERT INTO provider_audit VALUES (?,?,?,?,?,?)", [
    randomUUID(),
    actor.id,
    action,
    record,
    JSON.stringify(details),
    new Date().toISOString(),
  ]);
}

// Called only by the local operator command. There is no HTTP admin-signup endpoint.
export async function createProviderAdministrator(db, input) {
  const d = personalDetails.strict().parse(input);
  const id = randomUUID();
  await db.transaction(async (tx) => {
    await tx.query(
      "INSERT INTO accounts (id,home_code,home_user,name,username,password,email,phone,image) VALUES (?,?,?,?,?,?,?,?,?)",
      [
        id,
        "provider",
        id,
        d.name,
        d.username,
        passwordHash(d.password),
        d.email,
        d.phone,
        "",
      ],
    );
    await tx.query("INSERT INTO provider_admins VALUES (?,?)", [
      id,
      new Date().toISOString(),
    ]);
    await providerAudit(tx, { id }, "Provider administrator created", id);
  });
  return { id, homeCode: "provider", username: d.username };
}
