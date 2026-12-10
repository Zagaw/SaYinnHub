export function positiveInteger(value, fallback, name, max = 2147483647) {
  const number = value === undefined || value === "" ? fallback : Number(value);
  if (!Number.isInteger(number) || number < 1 || number > max)
    throw new Error(`${name} must be an integer between 1 and ${max}.`);
  return number;
}

export function runtimeConfig(env = process.env) {
  const production = env.NODE_ENV === "production";
  if (production && !env.DATABASE_URL)
    throw new Error("Production requires DATABASE_URL.");
  if (production && env.DEMO === "true")
    throw new Error("Demo mode cannot run in production.");
  if (production) {
    let origin;
    try {
      origin = new URL(env.APP_ORIGIN);
    } catch {}
    if (
      !origin ||
      origin.protocol !== "https:" ||
      origin.origin !== env.APP_ORIGIN
    )
      throw new Error(
        "Production requires APP_ORIGIN to be an HTTPS origin without a trailing slash.",
      );
  }
  return {
    host: env.HOST || (production ? "0.0.0.0" : "127.0.0.1"),
    port: positiveInteger(env.PORT, 3001, "PORT", 65535),
  };
}

export function proxyTrust(env = process.env) {
  // Only the immediate Render ingress is trusted, never the entire XFF chain.
  // Enable only when this service is reachable exclusively through that ingress.
  const mode = env.TRUST_PROXY || "none";
  if (mode === "none") return false;
  if (mode === "render" && env.RENDER === "true") return 1;
  throw new Error(
    "TRUST_PROXY must be none, or render on a Render service (RENDER=true).",
  );
}
