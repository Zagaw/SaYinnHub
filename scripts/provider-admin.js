import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { database } from "../server/database.js";
import { initializeHubTables } from "../server/hub.js";
import { createProviderAdministrator } from "../server/provider.js";

async function secret(prompt) {
  const silent = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const reader = createInterface({
    input: process.stdin,
    output: silent,
    terminal: true,
  });
  process.stdout.write(prompt);
  try {
    return await reader.question("");
  } finally {
    reader.close();
    process.stdout.write("\n");
  }
}

let db;
try {
  if (!process.stdin.isTTY)
    throw new Error(
      "Run this command in an interactive terminal. Password input is hidden.",
    );
  if (!process.env.DATABASE_URL)
    throw new Error(
      "DATABASE_URL is required. This command never falls back to SQLite.",
    );
  console.log(
    "Create a private provider administrator. Existing customer accounts and shops are preserved.",
  );
  const reader = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  let input;
  try {
    input = {
      name: await reader.question("Administrator name: "),
      username: await reader.question("Administrator username: "),
      email: await reader.question("Administrator email: "),
      phone: await reader.question("Administrator phone: "),
    };
  } finally {
    reader.close();
  }
  input.password = await secret(
    "Password (10–128 characters, including a letter and number; hidden): ",
  );
  const confirmation = await secret("Confirm password (hidden): ");
  if (confirmation !== input.password) throw new Error("Passwords must match.");
  db = await database();
  await initializeHubTables(db);
  const result = await createProviderAdministrator(db, input);
  console.log(
    `Provider administrator created. Sign in with shop code ${result.homeCode} and username ${result.username}.`,
  );
} catch (error) {
  if (error.issues)
    console.error(
      error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n"),
    );
  else if (/unique|duplicate/i.test(error.message))
    console.error(
      "That provider username already exists. No existing account was changed.",
    );
  else if (error.code)
    console.error(
      `Provider setup failed (${error.code}). Check the database connection and TLS configuration.`,
    );
  else console.error(error.message);
  process.exitCode = 1;
} finally {
  await db?.close();
}
