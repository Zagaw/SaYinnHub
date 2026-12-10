import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import path from "node:path";

export function postgresConnectionString(value, env = process.env) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("DATABASE_URL must be a PostgreSQL connection URI.");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol))
    throw new Error("DATABASE_URL must be a PostgreSQL connection URI.");
  const hosted =
    url.hostname.endsWith(".supabase.co") ||
    url.hostname.endsWith(".pooler.supabase.com");
  const certificate = env.PGSSLROOTCERT || url.searchParams.get("sslrootcert");
  if (hosted || certificate) {
    url.searchParams.set("sslmode", "verify-full");
    url.searchParams.delete("uselibpqcompat");
    if (certificate) {
      const file = path.resolve(certificate);
      try {
        const pem = readFileSync(file, "utf8");
        if (
          !pem.includes("-----BEGIN CERTIFICATE-----") ||
          !new X509Certificate(pem).ca
        )
          throw new Error("Invalid root CA");
      } catch {
        throw new Error(
          "PGSSLROOTCERT must point to the downloaded Supabase PEM root certificate. Check the filename and extension.",
        );
      }
      url.searchParams.set("sslrootcert", file);
    }
  }
  return url.toString();
}

export function databaseError(error) {
  const code = /^[A-Z0-9_]+$/.test(error?.code || "")
    ? error.code
    : "DATABASE_ERROR";
  const hints = {
    ENOTFOUND:
      "The database hostname could not be resolved. Check DNS/network access and the copied hostname.",
    ETIMEDOUT:
      "The database connection timed out. Check network access and project availability.",
    "28P01":
      "Database authentication failed. Check the database password and URI encoding.",
    SELF_SIGNED_CERT_IN_CHAIN:
      "Certificate trust failed. Set PGSSLROOTCERT to the downloaded Supabase root certificate.",
    ERR_TLS_CERT_ALTNAME_INVALID:
      "The certificate does not match the database hostname.",
  };
  return `${code}: ${hints[code] || "Database operation failed; credentials and record contents are omitted."}`;
}
