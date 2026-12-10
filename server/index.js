import { database } from "./database.js";
import { createHub } from "./hub.js";
import { runtimeConfig, proxyTrust } from "./runtime.js";
if (!process.env.DATABASE_URL && process.env.ALLOW_SQLITE !== "true")
  throw new Error(
    "DATABASE_URL is required. Use npm run dev:sqlite only for explicit local recovery.",
  );
const { host, port } = runtimeConfig();
proxyTrust();
const db = await database();
const app = await createHub(db, { demo: process.env.DEMO === "true" });
const server = app.listen(port, host, () =>
  console.log(`SaYinn API ready at http://${host}:${port}`),
);
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    app.beginShutdown();
    server.close(async () => {
      await app.closeShops();
      await db.close();
      process.exit(0);
    });
  });
