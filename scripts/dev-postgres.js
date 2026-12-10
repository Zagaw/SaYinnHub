import { spawn } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { postgresConnectionString } from "../server/postgres-config.js";

export function postgresEnvironment(inherited = {}) {
  if (!inherited.DATABASE_URL)
    throw new Error(
      "DATABASE_URL is required in .env. PostgreSQL mode will not fall back to SQLite.",
    );
  return {
    ...inherited,
    DATABASE_URL: postgresConnectionString(inherited.DATABASE_URL, inherited),
    NODE_ENV: "development",
    DEMO: "false",
    ALLOW_SQLITE: "false",
    HOST: "127.0.0.1",
    PORT: inherited.PORT || "3001",
    APP_ORIGIN: "http://127.0.0.1:5173",
    TRUST_PROXY: "none",
  };
}

async function main() {
  const env = postgresEnvironment(process.env);
  await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", () =>
      reject(
        new Error(
          "The API port is already in use. Stop the previous SaYinnHub server first.",
        ),
      ),
    );
    probe.listen(Number(env.PORT), "127.0.0.1", () => probe.close(resolve));
  });
  console.log(
    "Starting SaYinnHub with PostgreSQL. Local SQLite records are retained as backups.",
  );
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
