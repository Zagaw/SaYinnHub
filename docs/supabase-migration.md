# Supabase database

SaYinnHub keeps its Express API, cookie sessions, roles, and per-shop isolation.
The backend connects to Supabase PostgreSQL. Browser code does not need Supabase
keys or direct database access. Keep the project's Data API disabled.

## Configuration

Save the Session pooler URI from the Supabase Connect dialog in private `.env`:

```dotenv
DATABASE_URL=postgresql://postgres.PROJECT_REF:ENCODED_PASSWORD@POOLER_HOST:5432/postgres?sslmode=verify-full
PGSSLROOTCERT=certs/supabase-ca.crt
PG_POOL_MAX=3
```

Download the Server root certificate from Database Settings > SSL Configuration
and save its PEM contents to the configured path. Watch for Windows accidentally
adding a second `.crt` extension. `.env` and `certs/` are excluded from Git. On a
deployment host, install the certificate there and use that host's file path.
The PostgreSQL connector preserves CA and hostname verification; it does not
use `rejectUnauthorized: false`. Direct Supabase endpoints are supported too
when their IPv6 endpoint (or purchased IPv4 endpoint) is reachable.

```sh
npm run db:check
```

The check executes SELECT only and does not create application tables. Error
output omits credentials and database record contents. Network access from the
local PC and the deployed server must be tested separately.

## One-time import of the existing workspace

Stop every application process that can write to the local SQLite workspace.
Do not start normal PostgreSQL mode against the empty destination before import.

```sh
npm run db:migrate
```

The command:

1. Reads the root file (`DB_FILE`, default `data/sayinn.sqlite`) and shop files.
2. Checks SQLite integrity, foreign keys, ready-shop files, and supported schema.
3. Creates a fresh integrity-checked backup under `backups/`, including committed
   WAL records. Existing backup directories are not replaced.
4. Refuses a destination containing tables, including a previously migrated one.
5. Creates `public` root tables and the exact generated tenant schemas used by
   the application. Tables, constraints, indexes, and immutable audit triggers
   are retained. INTEGER columns become BIGINT with safe JS integer handling.
6. Copies every table's rows, including accounts, password hashes, memberships,
   sessions, images, settings, stock, receipts, and sale/refund history.
7. Verifies every copied row using table counts and canonical SHA-256 digests.
   Checks the live SQLite content again to detect changes during the copy.
8. Commits all schemas and a completion record in one transaction. A failed
   import rolls back. The original SQLite files are never deleted or updated.

The backup directory contains `postgres-migration.json`, with row counts and
checksums but no record contents. A matching report is saved in PostgreSQL's
`public.sayinn_sqlite_migrations`. Do not rerun migration as a synchronization
tool or delete destination tables to retry; investigate any mismatch first.

## Run the application

```sh
npm run dev
```

Open http://127.0.0.1:5173 and use the existing account credentials and sign-in
shop code. The application now reads and writes PostgreSQL. A missing URL is an
error, never an automatic switch to SQLite. To serve the production build:

```sh
npm run build
npm start
```

Set HTTPS origin, secure proxy settings, and production environment as described
in `render-production.md` when deploying. A database migration does not deploy
the website. Remote SQLite files and old snapshots do not contain transactions
created after the PostgreSQL cutover.

## Verification and recovery

`npm test` uses isolated SQLite fixtures and no `.env` connection. The opt-in
`npm run test:postgres` uses generated disposable schemas on the configured
PostgreSQL server; it never tests against `public` or the imported tenant schemas.
It covers transactional checkout, rollback, concurrency, replay protection,
refunds, tenant isolation, importing a populated multi-shop fixture, login after
import, overwrite refusal, and aborting an import when source data changes.

`npm run dev:sqlite` is retained for explicit local recovery. Stop the PostgreSQL
app before using it and account for any new PostgreSQL transactions first; the
two databases do not synchronize. `npm run demo` remains a separate local SQLite
demo. `npm run backup:sqlite` only backs up the historical local files; arrange
PostgreSQL backups separately for ongoing Supabase data.

References: [Supabase connections](https://supabase.com/docs/guides/database/connecting-to-postgres),
[root certificate](https://supabase.com/docs/guides/database/psql),
[node-postgres TLS](https://node-postgres.com/features/ssl).

## Latency and session restoration

Ordinary SQL on the Supabase session/direct endpoint reuses the selected tenant
schema on a leased connection. Financial writes retain explicit transactions.
Workspace reads run concurrently within the bounded pool, session/account lookup
uses one join, and first-open DDL is batched. Creating a category updates the UI
from the committed category/audit response without loading the entire workspace.

During startup the frontend waits for both status and session restoration before
deciding whether to show a public page. Refreshing a protected hash route shows a
loading screen and then restores that route. Sign-in stays busy until workspace
loading completes. Client-side query timeouts discard broken database connections.

For reproducible synthetic API timings, run
`node --env-file=.env scripts/benchmark-api.js`. It creates and removes only
generated test schemas. Timings vary with network conditions; compare runs on
the same connection. No real accounts, sales, or categories are modified.
The optional `node scripts/preview-session-loading.js` serves a local-only,
in-memory UI fixture at port 3187 with a six-second workspace delay; stop it with
Ctrl+C after browser checks. It never loads `.env` or uses Supabase.
