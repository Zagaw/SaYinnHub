import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function vercelConfiguration(backend) {
  let url;
  try {
    url = new URL(backend);
  } catch {}
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw new Error(
      "Provide the HTTPS Render service origin only, such as https://sayinnhub-api.onrender.com.",
    );
  return {
    $schema: "https://openapi.vercel.sh/vercel.json",
    framework: "vite",
    installCommand: "npm ci",
    buildCommand: "npm run build",
    outputDirectory: "dist",
    rewrites: [
      { source: "/api/:path*", destination: url.origin + "/api/:path*" },
    ],
    headers: [
      {
        source: "/api/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store" },
          { key: "x-vercel-enable-rewrite-caching", value: "0" },
        ],
      },
    ],
  };
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  try {
    const config = vercelConfiguration(process.argv[2]);
    writeFileSync("vercel.json", JSON.stringify(config, null, 2) + "\n");
    console.log(
      "Created vercel.json. Commit it and redeploy Vercel. No database credentials are included.",
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
