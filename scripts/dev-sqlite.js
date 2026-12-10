import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

export function sqliteEnvironment(inherited = {}, settings = {}) {
  return {
    ...inherited,
    ...settings,
    NODE_ENV: "development",
    DEMO: "false",
    HOST: "127.0.0.1",
    PORT: "3001",
    APP_ORIGIN: "http://127.0.0.1:5173",
    TRUST_PROXY: "none",
    // Keep development on the existing local database regardless of an old
    // DATABASE_URL in the terminal or optional .env file.
    DATABASE_URL: "",
    ALLOW_SQLITE: "true",
    DB_FILE: settings.DB_FILE || "data/sayinn.sqlite",
  };
}

async function main() {
  const settings = existsSync(".env")
    ? parseEnv(readFileSync(".env", "utf8"))
    : {};
  const env = sqliteEnvironment(process.env, settings);
  // Refuse to connect the frontend to a different, already-running API.
  await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", () =>
      reject(
        new Error(
          "Port 3001 is already in use. Stop the existing SaYinnHub server first.",
        ),
      ),
    );
    probe.listen(3001, "127.0.0.1", () => probe.close(resolve));
  });
  console.log("Starting local SQLite mode. Existing records are preserved.");
  const child = spawn(
    process.execPath,
    [
      "node_modules/concurrently/dist/bin/index.js",
      "-k",
      "--success",
      "first",
      "node --watch server/index.js",
      "vite --host 127.0.0.1 --strictPort",
    ],
    { stdio: "inherit", env },
  );
  child.on("error", () => {
    console.error("Could not start development servers. Run npm ci first.");
    process.exitCode = 1;
  });
  child.on("exit", (code) => process.exit(code ?? 1));
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => child.kill(signal));
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
