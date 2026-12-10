import { DatabaseSync, backup } from "node:sqlite";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

async function sqliteFiles(folder) {
  const files = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const name = path.join(folder, entry.name);
    if (entry.isDirectory()) files.push(...(await sqliteFiles(name)));
    else if (entry.isFile() && entry.name.endsWith(".sqlite")) files.push(name);
  }
  return files;
}

export async function backupSqlite(
  source = "data",
  destinationRoot = "backups",
) {
  const files = await sqliteFiles(source);
  if (!files.length)
    throw new Error("No SQLite databases found; no backup created.");
  const destination = path.join(
    destinationRoot,
    "sqlite-" + new Date().toISOString().replace(/[:.]/g, "-"),
  );
  await mkdir(destinationRoot, { recursive: true });
  await mkdir(destination);
  const saved = [];
  for (const file of files) {
    const relative = path.relative(source, file);
    const target = path.join(destination, relative);
    await mkdir(path.dirname(target), { recursive: true });
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      // SQLite's backup API includes committed WAL data. A raw copy of only
      // the .sqlite file can miss those records.
      await backup(db, target);
    } finally {
      db.close();
    }
    const copy = new DatabaseSync(target, { readOnly: true });
    try {
      const result = copy.prepare("PRAGMA integrity_check").all();
      if (result.length !== 1 || result[0].integrity_check !== "ok")
        throw new Error(`Backup integrity check failed: ${relative}`);
    } finally {
      copy.close();
    }
    saved.push(relative);
  }
  await writeFile(
    path.join(destination, "manifest.json"),
    JSON.stringify(
      {
        created: new Date().toISOString(),
        source: path.resolve(source),
        databases: saved,
        note: "Each database includes committed WAL data. Stop all app writers before backup for a consistent multi-shop snapshot.",
      },
      null,
      2,
    ),
  );
  return { destination, databases: saved };
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  console.log(
    "For a consistent multi-shop backup, stop all running SaYinnHub servers first.",
  );
  backupSqlite()
    .then(({ destination, databases }) => {
      console.log(
        `Backed up and integrity-checked ${databases.length} databases in ${destination}`,
      );
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
