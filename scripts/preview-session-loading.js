// Local browser regression fixture: synthetic, in-memory data; no .env loading.
import express from "express";
import request from "supertest";
import { setTimeout as delay } from "node:timers/promises";
import { database } from "../server/database.js";
import { createApp } from "../server/app.js";
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "";
process.env.TRUST_PROXY = "none";
const db = await database("", ":memory:");
const backend = await createApp(db, { demo: true });
const owner = request.agent(backend);
await owner
  .post("/api/v1/auth/login")
  .send({ username: "owner", password: "Owner123!" })
  .expect(200);
const snapshot = (await owner.get("/api/v1/workspace").expect(200)).body;
let signedIn = true,
  requests = 0;
const preview = express();
preview.use(express.json());
preview.get("/api/v1/status", (_req, res) =>
  res.json({
    setup: false,
    demo: true,
    shopCode: "main",
    database: "UI fixture",
  }),
);
preview.get("/api/v1/workspace", async (_req, res) => {
  console.log(`Workspace request ${++requests}`);
  await delay(6000);
  if (!signedIn)
    return res
      .status(401)
      .json({ error: { message: "Please sign in to continue." } });
  res.json(snapshot);
});
preview.get("/api/v1/account/shops", (_req, res) =>
  res.json({
    shops: [
      {
        code: "main",
        name: snapshot.settings.storeName,
        role: "OWNER",
        active: true,
        status: "approved",
      },
    ],
    current: "main",
    homeCode: "main",
  }),
);
preview.post("/api/v1/categories", async (req, res) => {
  await delay(300);
  const result = await owner.post("/api/v1/categories").send(req.body);
  if (result.status === 201) {
    snapshot.categories.push({ name: result.body.name, fields: [] });
    snapshot.audit.unshift(result.body.audit);
  }
  console.log(`Category saved; workspace requests=${requests}`);
  res.status(result.status).json(result.body);
});
preview.post("/api/v1/auth/logout", async (_req, res) => {
  await delay(400);
  signedIn = false;
  res.json({ ok: true });
});
preview.post("/api/v1/auth/login", (_req, res) => {
  signedIn = true;
  res.json({ ok: true });
});
preview.use(express.static("dist"));
const server = preview.listen(3187, "127.0.0.1", () =>
  console.log(
    "Delayed-session UI fixture ready at http://127.0.0.1:3187/#Categories",
  ),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () =>
    server.close(async () => {
      await db.close();
      process.exit(0);
    }),
  );
