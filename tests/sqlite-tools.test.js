import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sqliteEnvironment } from "../scripts/dev-sqlite.js";
import { backupSqlite } from "../scripts/backup-sqlite.js";

test("SQLite development ignores remote URLs and preserves configured local DB paths", () => {
  const inherited = {
    DATABASE_URL: "postgres://ambient-secret",
    DB_FILE: "other.sqlite",
    NODE_ENV: "production",
    DEMO: "true",
  };
  const env = sqliteEnvironment(inherited, {
    DATABASE_URL: "postgres://file-secret",
  });
  assert.equal(env.DATABASE_URL, "");
  assert.equal(env.DB_FILE, "data/sayinn.sqlite");
  assert.equal(env.NODE_ENV, "development");
  assert.equal(env.DEMO, "false");
  assert.equal(
    sqliteEnvironment(inherited, { DB_FILE: "data/custom.sqlite" }).DB_FILE,
    "data/custom.sqlite",
  );
});

test("SQLite backups include uncheckpointed WAL records and preserve nested shop files", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "sayinn-backup-"));
  const source = path.join(folder, "data");
  await mkdir(path.join(source, "shops"), { recursive: true });
  const root = new DatabaseSync(path.join(source, "sayinn.sqlite"));
  const shop = new DatabaseSync(path.join(source, "shops", "test.sqlite"));
  try {
    for (const db of [root, shop]) {
      db.exec(
        "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE records (value TEXT); INSERT INTO records VALUES ('committed');",
      );
    }
    const result = await backupSqlite(source, path.join(folder, "backups"));
    assert.equal(result.databases.length, 2);
    for (const relative of result.databases) {
      const copy = new DatabaseSync(path.join(result.destination, relative), {
        readOnly: true,
      });
      try {
        assert.equal(
          copy.prepare("SELECT value FROM records").get().value,
          "committed",
        );
      } finally {
        copy.close();
      }
    }
    assert.equal(root.prepare("SELECT count(*) AS n FROM records").get().n, 1);
    assert.equal(shop.prepare("SELECT count(*) AS n FROM records").get().n, 1);
  } finally {
    root.close();
    shop.close();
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
