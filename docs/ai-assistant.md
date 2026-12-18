# AI data assistant

The **AI Assistant** navigation item is available to active shop owners and cashiers. It reads the selected shop's database using approved functions. It cannot run arbitrary SQL, change products, grant permissions or make sales. Provider administrator status alone does not grant access to customer business data.

## Local setup

Add to the backend `.env` (keep it untracked):

```dotenv
OPENROUTER_API_KEY=your-private-key
AI_ENABLED=true
```

Restart `npm run dev`. The model list defaults to the reviewed list below; no additional setting is required. Do not place the key in any `VITE_` variable, frontend file or chat message.

```sh
npm run ai:check
npm run ai:check -- --smoke
```

The first command validates the key and prints remaining account-wide free requests. The smoke option sends synthetic tool-calling instructions to each candidate. It does not connect to the project database, and it consumes a few free requests. At least one working endpoint is sufficient for the check to pass; the output identifies unavailable candidates.

## Models and privacy

The reviewed fallback order as of December 18, 2026 is:

1. `z-ai/glm-5.3:free`, hosted by Decart.
2. `scaledown/toolcall-fast:free`, hosted by ScaleDown.
3. `scaledown/toolcall:free`, hosted by ScaleDown.

ScaleDown's two endpoints are constrained tool models, so completion uses a `respond` function. The same function contract works across all three endpoints. Each question goes to one endpoint at a time, with bounded fallback on errors, timeouts or malformed tool calls. A successful endpoint is preferred for the remainder of that answer. Each new question starts with the configured order, skipping hosts on a short error cooldown (normally 60 seconds for rate limits and 15 seconds for other failures). Catalog and cooldown state are shared across shops within a backend process.

`OPENROUTER_MODELS` optionally specifies an ordered comma-separated subset of this list. Paid IDs, the broad `openrouter/free` router, and unreviewed model/host combinations disable AI configuration. To add another endpoint, review its host policies and application behavior, then update the allowlist in `server/ai/openrouter.js` and its tests. Availability alone never automatically approves a newly released model or host.

Before inference, the adapter checks OpenRouter's public catalog for zero prompt/completion pricing and tool support (cached for 15 minutes). Each inference request restricts hosts, requires supported parameters, sets zero price caps, denies data collection and requires ZDR. Provider fallback outside the reviewed host is disabled. If those restrictions leave no available endpoint, the assistant reports unavailability; it never relaxes privacy rules or falls back to paid models.

Reviewed sources:

- [Decart endpoint policy](https://openrouter.ai/provider/decart) and [API terms](https://cogito.decart.ai/legal/terms.pdf).
- [ScaleDown endpoint policy](https://openrouter.ai/provider/scaledown), [Toolcall Fast](https://openrouter.ai/scaledown/toolcall-fast:free) and [Toolcall](https://openrouter.ai/scaledown/toolcall:free). The public terms link currently resolves to a product page; the application also enforces OpenRouter's endpoint privacy filters.
- [OpenRouter privacy](https://openrouter.ai/docs/guides/privacy/provider-logging) and [limits](https://openrouter.ai/docs/api_reference/limits).

These settings are safeguards based on the provider's published metadata and terms, not a guarantee about third-party infrastructure. Keep OpenRouter input/output logging and improvement opt-ins disabled in the account. Do not enable Safety Retention endpoints if you require strict ZDR. The NVIDIA free trial endpoints are excluded because their terms prohibit confidential inputs and production use. Recursive is excluded because its current direct model terms permit training on hosted input, despite different OpenRouter summary metadata.

## Access and data boundaries

| Member                            | Available data                                                                                             |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Owner                             | This shop's sales, products, inventory, categories, historical costs and estimated gross profit; own shift |
| Selling-only cashier              | Active product prices/stock, own sales and own shift                                                       |
| Cashier with inventory permission | Above plus archived products, low stock, category counts and stock movements; no costs or profit           |

The backend chooses shop and user IDs from the authenticated session, never from model arguments. It checks current session, membership, active state and permissions before external calls, tools and final storage. Permission changes invalidate the stored conversation. Root account sessions are also rechecked after logout, shop switches and forced password changes.

Customer contact details, account profiles, credentials, arbitrary custom fields and whole database exports are not model tools. Questions and the minimal requested query results do go to OpenRouter and the selected reviewed host. Product names, stock reasons and other database strings are treated as untrusted data. Do not put sensitive personal information into product names or stock reasons. Key-shaped secrets and database URLs in questions are rejected before transmission; this is not a general personal-data detector.

Chats are stored in each shop's `ai_chats` table, scoped to user ID and permission state. Only the latest six exchanges are retained; the model receives up to four previous exchanges as conversational context. Business facts must be queried freshly each turn. **New chat** clears that user's retained chat. Old turns may remain in normal database backups. Concurrent tabs use revision checks to prevent overwriting another conversation. No transcript is kept in browser local storage.

The new `ai_chats` and `ai_daily_usage` tables are additive and created automatically when the shop opens. Existing POS data, SQLite files and backups are not migrated, deleted or rewritten by this feature.

## Supported questions

- Product search by name, SKU, variant or category; prices and available stock.
- Unsold products: checks for absence of any positive-quantity sale line across all recorded history, or within an optional selected period. A sale later returned still counts as having been sold. Active products are included by default; archived products require inventory access. For cashiers, the result means not sold **by that cashier**, rather than not sold shop-wide. This uses database JSON queries, not a truncated top-products list.
- Low-stock/out-of-stock inventory summaries, categories and product stock movements (inventory permission required).
- Inclusive date-range sales totals, recent receipts, top products and daily net receipts.
- Owner estimated gross profit from historical sale-line costs and returns.
- Your own current shift and expected cash.
- Curated SaYinnHub help for selling, inventory, categories, team, shops and reports.

Dates use Asia/Yangon (UTC+06:30); amounts use whole MMK. Sales totals cover all matching receipts, not the latest 1,000 loaded into the main workspace. Queries scan stable pages, with a maximum 366-day range and 100,000 receipts; exceeding a bound returns an error instead of partial totals. Result lists are bounded and clearly marked when partial.

Financial definitions match Reports: sales are grouped by sale date and reduced by all returns recorded against those sales as of retrieval, including returns recorded on later dates. They are not refund-date cash-flow totals. Estimated gross profit uses historical cost for unreturned units and the existing Reports tax/refund treatment. There is no expense ledger, so net profit is unavailable. Top-product line revenue is before order discounts/tax, with returned quantities removed.

Each answer includes expandable source cards with scope, range, retrieval time and a link to the relevant permitted page. AI text may still be incorrect: source figures are the authoritative backend results.

## Usage and failure behavior

OpenRouter currently allows the standard free variants 20 requests/minute and 50/day without a qualifying credit purchase. This is shared across the account, including all shops, users, tests and other applications using that account. Switching models or API keys does not multiply the allowance. A question normally uses multiple requests.

The application additionally enforces five submitted questions per user/shop/minute, 30 attempted inference requests per user/shop/Yangon day, seven inference attempts per answer and a 55-second overall deadline. Data gathering is limited to three rounds and four attempted inference requests, reserving up to three attempts for a final answer. Repeated identical lookups reuse the original source and trigger an answer-only completion. Only `respond` is offered during that final phase; returned calls to any unoffered tool are rejected before execution. Internal completion failures are reported separately from provider or user daily quota limits. Per-user daily usage is stored in the shop database and survives backend restarts. The in-process concurrency guard and minute limiter apply per backend replica; SQL revision checks protect writes across replicas. OpenRouter enforces its shared account quota. Normal POS functionality continues when AI is disabled, rate-limited or offline.

Provider errors, raw upstream responses, API keys and prompts are never logged by the adapter. It returns actionable categories for invalid keys, quota limits, unavailable catalog/models and stale permissions/conversations.

## Render and Vercel

Set `OPENROUTER_API_KEY` and optionally `AI_ENABLED` / `OPENROUTER_MODELS` in the **Render backend's** environment, then redeploy the backend and frontend code. Vercel needs no AI secret; its existing same-origin API proxy continues to call Render. The browser only calls SaYinnHub. Network reachability from Render still needs verification after deployment; local access is not proof of Render access.

## Verification

`npm test` covers role redaction, unauthorized tools, full-range totals beyond 1,000 receipts, timezone boundaries, historical costs/returns, permission invalidation, chat revision handling, host/price/privacy filters and bounded failures. The focused PostgreSQL integration check uses a generated disposable schema and never targets the public or existing shop schemas:

```sh
node --env-file=.env --test --test-name-pattern="AI assistant" tests/postgres.integration.js
```
