export function configureHealth(app, db, { timeoutMs = 2000 } = {}) {
  let stopping = false;
  let pending;
  app.beginShutdown = () => {
    stopping = true;
  };
  app.get("/healthz", (_req, res) => {
    res
      .set("Cache-Control", "no-store")
      .status(stopping ? 503 : 200)
      .json({ status: stopping ? "stopping" : "ok" });
  });
  app.get("/readyz", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    if (stopping) return res.status(503).json({ status: "not_ready" });
    // Share an outstanding probe so repeated checks cannot fill the pool.
    if (!pending) {
      pending = Promise.resolve().then(() =>
        db.query("SELECT 1 AS ok FROM shops LIMIT 1"),
      );
      pending.then(
        () => {
          pending = undefined;
        },
        () => {
          pending = undefined;
        },
      );
    }
    let timer;
    try {
      await Promise.race([
        pending,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Readiness timeout")),
            timeoutMs,
          );
        }),
      ]);
      res
        .status(stopping ? 503 : 200)
        .json({ status: stopping ? "not_ready" : "ready" });
    } catch {
      res.status(503).json({ status: "not_ready" });
    } finally {
      clearTimeout(timer);
    }
  });
}
