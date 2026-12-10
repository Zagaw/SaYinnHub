# Vercel frontend and Render backend

This is the first hosted deployment procedure. No service has been deployed by
these preparation files. The existing Supabase data is reused; do not rerun the
SQLite migration during deployment.

## Request routing

Browser -> Vercel frontend -> Vercel `/api` rewrite -> Render Express -> Supabase.
The browser requests API calls and authenticated images through the frontend's
own origin. Keep the existing HTTP-only, Secure, SameSite=Strict cookies and the
relative frontend URLs. No direct browser calls to the Render domain or CORS
changes are required. Database credentials belong on Render only.

## 1. Publish the code to a private GitHub repository

Commit the SaYinnHub project code using Git so `.gitignore` is respected. Exclude
`.env`, `certs/`, `data/`, `backups/`, `node_modules/`, and `dist/`.
Do not drag the entire local folder into GitHub's upload UI. If the GitHub repo
contains `SaYinnHub/package.json`, use `SaYinnHub` as the Root Directory on both
hosts. If `package.json` is at the repo root, use the repository root instead.
Do not select `client` as the root: the package, lockfile, and Vite config are in
SaYinnHub, while Vite itself reads `client/` and writes `dist/`.

## 2. Deploy the frontend first to obtain its production origin

In Vercel: Add New > Project > Import the GitHub repository.

| Setting               | Value                                         |
| --------------------- | --------------------------------------------- |
| Root Directory        | Directory containing SaYinnHub's package.json |
| Framework Preset      | Vite                                          |
| Install Command       | npm ci                                        |
| Build Command         | npm run build                                 |
| Output Directory      | dist                                          |
| Node.js               | 24.x                                          |
| Environment variables | None required for the frontend                |

Deploy and copy the stable production origin, such as
`https://sayinnhub.vercel.app`, without a trailing slash. The app can show a
connection error at this intermediate stage because API forwarding is not set
up yet. Do not use a deployment-specific preview URL as the production origin.

## 3. Create the Render backend

In Render: New > Web Service > Connect the same GitHub repository.

| Setting           | Value                                                    |
| ----------------- | -------------------------------------------------------- |
| Runtime           | Node                                                     |
| Root Directory    | Same project directory as above                          |
| Build Command     | npm ci                                                   |
| Start Command     | npm start                                                |
| Health Check Path | /readyz                                                  |
| Region            | Closest available to the actual Supabase database region |

The repo's `.node-version` pins the Render runtime to 24.23.0; do not leave a
conflicting NODE_VERSION override. The backend build does not need the frontend
bundle. Test `/readyz`, rather than expecting a homepage at the Render origin.
Choose Free for a demonstration only: free services spin down after 15 minutes
of inactivity and can take about a minute to wake up. A real POS should use an
always-on paid service. The data remains in Supabase, not Render's local disk.

Under Environment, add:

| Key                     | Value                                                               |
| ----------------------- | ------------------------------------------------------------------- |
| NODE_ENV                | production                                                          |
| HOST                    | 0.0.0.0                                                             |
| DEMO                    | false                                                               |
| TRUST_PROXY             | render                                                              |
| APP_ORIGIN              | Actual stable Vercel production origin, without trailing slash      |
| DATABASE_URL            | Working Supabase Session pooler URI, port 5432, sslmode=verify-full |
| PGSSLROOTCERT           | /etc/secrets/supabase-ca.crt                                        |
| PG_POOL_MAX             | 3                                                                   |
| PG_POOL_MODE            | auto                                                                |
| PG_CONNECT_TIMEOUT_MS   | 10000                                                               |
| PG_STATEMENT_TIMEOUT_MS | 15000                                                               |
| PG_QUERY_TIMEOUT_MS     | 15000                                                               |

Render supplies PORT and RENDER=true. Do not copy the local PORT=3001 setting or
a Windows certificate path. Do not put DATABASE_URL in Vercel or a VITE_ variable.
Keep any existing optional mail credentials server-side if using that feature.

Add a Secret File named `supabase-ca.crt` and paste the complete contents of the
downloaded CA certificate, including BEGIN/END CERTIFICATE lines. Its runtime
path is `/etc/secrets/supabase-ca.crt`. This root CA is a certificate, not your
database password. Deploy, then visit `https://YOUR-SERVICE.onrender.com/readyz`;
expect HTTP 200 and `{"status":"ready"}`. Check Render logs for startup or TLS
errors if readiness fails. Copy the public HTTPS Render service origin.

## 4. Configure Vercel's API rewrite

From the local SaYinnHub directory, replace the example origin below with the
actual Render origin:

```sh
npm run deploy:vercel-config -- https://YOUR-SERVICE.onrender.com
```

This writes `vercel.json` with a Vite build and an external rewrite from
`/api/:path*` to `https://YOUR-SERVICE.onrender.com/api/:path*`. The `/api` prefix
must be present at both ends. API caching is disabled. It contains no secrets.
Commit and push `vercel.json`; let Vercel redeploy. No API base URL environment
variable is needed by the existing frontend.

## 5. Verify the connected deployment

1. Visit `https://YOUR-PROJECT.vercel.app/api/v1/status`: expect JSON identifying
   PostgreSQL, not HTML or a Vercel 404.
2. Open the stable Vercel frontend and log in with an existing shop/account.
3. Refresh a workspace page and confirm it restores the same route.
4. Verify authenticated images and category creation. Confirm the created record
   persists after a reload; remove test records only through normal app controls.
5. Log out and confirm refreshing does not restore the authenticated workspace.
6. Repeat on Wi-Fi/mobile data without a VPN. These are now real deployment
   network tests; earlier local tests do not establish hosted accessibility.

If login returns 403, verify APP_ORIGIN exactly matches the frontend's production
origin and restart the Render service after changing it. If login succeeds but
workspace returns 401, verify requests go to the Vercel origin's `/api`, and that
the cookie is stored and sent there. Do not weaken cookie settings as a fix.
Preview URLs and a future custom domain need deliberate origin configuration;
the backend currently accepts one configured public origin.

## Production follow-up

Vercel Hobby is for personal, non-commercial use; choose an appropriate plan for
a real business. Configure ongoing Supabase backups and monitoring separately.
The backend trusts one Render ingress hop. Adding Vercel creates an additional
proxy boundary: verify the observed client IP/rate-limit behavior in staging;
do not blindly raise the proxy hop count on a publicly reachable origin. Review
the origin authentication and shared rate-limit store before multi-user scaling.

References: [Vercel external rewrites](https://vercel.com/docs/routing/rewrites),
[Vite on Vercel](https://vercel.com/docs/frameworks/frontend/vite),
[Render environment/secret files](https://render.com/docs/configure-environment-variables),
[Render free-service limits](https://render.com/docs/free),
[Vercel Hobby](https://vercel.com/docs/plans/hobby).
