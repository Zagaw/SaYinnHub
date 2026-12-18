import { z } from "zod";
import { AssistantError } from "./openrouter.js";

export const todayInYangon = () =>
  new Date(Date.now() + 23_400_000).toISOString().slice(0, 10);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const rangeFields = { start: date, end: date };
const limit = z.number().int().min(1).max(20).default(10);
const string = z.string().trim().max(120);
const definition = (description, schema, page) => ({
  description,
  schema: schema.strict(),
  page,
});
const definitions = {
  search_products: definition(
    "Find products by name, variant, SKU or category. Returns current prices and available stock. Use a short literal search term; empty query lists products.",
    z.object({
      query: string.default(""),
      category: string.default(""),
      includeArchived: z.boolean().default(false),
      lowStockOnly: z.boolean().default(false),
      limit,
    }),
    "Products",
  ),
  unsold_products: definition(
    "Find products with NO recorded sales. Use this directly for 'what item has not been sold yet', 'never sold', 'unsold products', or products not sold during a period. Omit start/end to check ALL recorded sales history, not just recent/top products. A sale still counts if it was later returned. Owners see shop history; cashiers see only products they personally have not sold, never shop-wide sales absence.",
    z.object({
      start: date.optional(),
      end: date.optional(),
      includeArchived: z.boolean().default(false),
      limit,
    }),
    "Products",
  ),
  inventory_summary: definition(
    "Current inventory totals, low stock and out-of-stock counts. Inventory access required. Stock cost value is owner-only.",
    z.object({}),
    "Products",
  ),
  categories: definition(
    "List categories and counts of active product variants. Inventory access required.",
    z.object({}),
    "Categories",
  ),
  sales_summary: definition(
    "Calculate complete sales totals for an inclusive Yangon date range (max 366 days). Owners see shop-wide totals; cashiers see ONLY their own sales. Includes daily totals and owner-only estimated gross profit.",
    z.object(rangeFields),
    "Reports",
  ),
  top_products: definition(
    "Rank products by units sold within an inclusive Yangon date range. Cashiers see only their own sales. Line revenue is BEFORE order discounts and tax, with returned quantities removed.",
    z.object({ ...rangeFields, limit }),
    "Reports",
  ),
  recent_sales: definition(
    "List recent receipts in an inclusive Yangon date range; cashiers see only their own receipts. No customer personal data.",
    z.object({ ...rangeFields, limit }),
    "Sales",
  ),
  stock_movements: definition(
    "Recent stock movements for a product ID in an inclusive Yangon date range. Inventory access required. Search products first to obtain its ID.",
    z.object({ productId: z.string().min(1).max(100), ...rangeFields, limit }),
    "Products",
  ),
  current_shift: definition(
    "Your own current open shift and expected cash balance. Never another cashier's shift.",
    z.object({}),
    "Point of sale",
  ),
  system_help: definition(
    "Read accurate SaYinnHub instructions and this user's allowed features.",
    z.object({
      topic: z
        .enum([
          "selling",
          "inventory",
          "categories",
          "team",
          "reports",
          "shops",
          "general",
        ])
        .default("general"),
    }),
    "User Guide",
  ),
  respond: definition(
    "Finish the answer using ONLY fresh tool results for business facts. Cite source IDs such as [S1]. If clarification is needed or a request is forbidden/unsupported, explain briefly. Do not invent data.",
    z.object({ text: z.string().trim().min(1).max(6000) }),
    null,
  ),
};
const inventoryTools = new Set([
  "inventory_summary",
  "categories",
  "stock_movements",
]);
export const permissionStamp = (user) =>
  user.role + ":" + Number(!!user.canManageInventory);
const canInventory = (user) => user.role === "OWNER" || user.canManageInventory;
export function toolDefinitions(user) {
  return Object.entries(definitions)
    .filter(([name]) => canInventory(user) || !inventoryTools.has(name))
    .map(([name, d]) => ({
      type: "function",
      function: {
        name,
        description: d.description,
        parameters: z.toJSONSchema(d.schema, { target: "draft-7" }),
      },
    }));
}
export function validateCalls(message) {
  const calls = message?.tool_calls;
  if (!Array.isArray(calls) || !calls.length || calls.length > 4)
    throw new Error("Expected bounded tool calls");
  if (new Set(calls.map((c) => c.id)).size !== calls.length)
    throw new Error("Duplicate tool IDs");
  if (calls.length > 1 && calls.some((c) => c.function?.name === "respond"))
    throw new Error("Respond must be the only call");
  return calls.map((call) => {
    if (
      call.type !== "function" ||
      typeof call.id !== "string" ||
      call.id.length > 150
    )
      throw new Error("Invalid tool call");
    const d = definitions[call.function?.name];
    if (
      !d ||
      typeof call.function.arguments !== "string" ||
      call.function.arguments.length > 10_000
    )
      throw new Error("Unknown tool");
    return {
      name: call.function.name,
      id: call.id,
      args: d.schema.parse(JSON.parse(call.function.arguments)),
    };
  });
}
export function dateRange(args) {
  const start = new Date(args.start + "T00:00:00+06:30");
  const end = new Date(args.end + "T00:00:00+06:30");
  if (
    !Number.isFinite(+start) ||
    !Number.isFinite(+end) ||
    start > end ||
    new Date(+start + 23_400_000).toISOString().slice(0, 10) !== args.start ||
    new Date(+end + 23_400_000).toISOString().slice(0, 10) !== args.end ||
    (+end - +start) / 86400000 >= 366
  )
    throw new AssistantError(
      "AI_INVALID_RANGE",
      "Choose a valid date range of up to 366 days.",
      400,
    );
  return [start.toISOString(), new Date(+end + 86400000).toISOString()];
}
const safeText = (value) => String(value ?? "").slice(0, 200);
const literalLike = (value) =>
  "%" + value.toLowerCase().replace(/[!%_]/g, "!$&") + "%";
const json = (value) => JSON.parse(value || "[]");
const totalRefund = (sale) =>
  json(sale.refunds).reduce((sum, r) => sum + r.amount, 0);

async function salesData(db, user, args, signal) {
  const range = dateRange(args),
    owner = user.role === "OWNER";
  const totals = {
    receipts: 0,
    subtotal: 0,
    discounts: 0,
    tax: 0,
    grossReceipts: 0,
    refundsToDate: 0,
    netReceipts: 0,
    unitsSold: 0,
    unitsReturned: 0,
  };
  if (owner) totals.estimatedGrossProfit = 0;
  const days = new Map(),
    products = new Map();
  let cursor,
    scanned = 0;
  // Stable keyset pages cover the whole range; never reuse the 1,000-row workspace snapshot.
  for (;;) {
    signal?.throwIfAborted();
    const rows = await db.query(
      `SELECT id,created,subtotal,discount,tax,total,lines,refunds FROM sales WHERE created>=? AND created<?${owner ? "" : " AND user_id=?"}${cursor ? " AND (created>? OR (created=? AND id>?))" : ""} ORDER BY created,id LIMIT 500`,
      [
        ...range,
        ...(owner ? [] : [user.id]),
        ...(cursor ? [cursor.created, cursor.created, cursor.id] : []),
      ],
    );
    for (const s of rows) {
      if (++scanned > 100_000)
        throw new AssistantError(
          "AI_RANGE_TOO_LARGE",
          "This range contains too many sales. Please choose a shorter date range.",
          400,
        );
      const refunds = json(s.refunds),
        refunded = refunds.reduce((sum, r) => sum + r.amount, 0);
      totals.receipts++;
      totals.subtotal += s.subtotal;
      totals.discounts += s.discount;
      totals.tax += s.tax;
      totals.grossReceipts += s.total;
      totals.refundsToDate += refunded;
      totals.netReceipts += s.total - refunded;
      const day = new Date(Date.parse(s.created) + 23_400_000)
        .toISOString()
        .slice(0, 10);
      days.set(day, (days.get(day) || 0) + s.total - refunded);
      let remainingCost = 0;
      for (const l of json(s.lines)) {
        const returned = refunds
          .filter((r) => r.productId === l.id)
          .reduce((sum, r) => sum + r.qty, 0);
        totals.unitsSold += l.qty;
        totals.unitsReturned += returned;
        if (owner) remainingCost += (l.cost || 0) * (l.qty - returned);
        const p = products.get(l.id) || {
          id: l.id,
          name: safeText(l.name),
          variant: safeText(l.variant),
          units: 0,
          lineRevenueBeforeDiscountAndTax: 0,
        };
        p.units += l.qty - returned;
        p.lineRevenueBeforeDiscountAndTax += (l.qty - returned) * l.price;
        products.set(l.id, p);
      }
      // Same estimated-gross-profit definition as Reports; not net profit.
      if (owner)
        totals.estimatedGrossProfit +=
          s.total - s.tax - refunded - remainingCost;
    }
    if (rows.length < 500) break;
    cursor = rows.at(-1);
  }
  return {
    totals,
    daily: [...days].map(([day, netReceipts]) => ({ day, netReceipts })),
    products: [...products.values()].sort(
      (a, b) => b.units - a.units || a.id.localeCompare(b.id),
    ),
  };
}

export function createDataTools(db, user, { signal } = {}) {
  const salesCache = new Map();
  return async (name, supplied) => {
    signal?.throwIfAborted();
    const d = definitions[name];
    if (!d || name === "respond")
      throw new AssistantError(
        "AI_TOOL_DENIED",
        "That operation is not available.",
        403,
      );
    const args = d.schema.parse(supplied);
    if (inventoryTools.has(name) && !canInventory(user))
      throw new AssistantError(
        "AI_TOOL_DENIED",
        "Inventory access is required for this question.",
        403,
      );
    const owner = user.role === "OWNER";
    let data, range;
    if (name === "search_products") {
      if ((args.includeArchived || args.lowStockOnly) && !canInventory(user))
        throw new AssistantError(
          "AI_TOOL_DENIED",
          "Inventory access is required for this question.",
          403,
        );
      const where = [args.includeArchived ? "1=1" : "archived=0"],
        params = [];
      if (args.query) {
        where.push(
          "(LOWER(name) LIKE ? ESCAPE '!' OR LOWER(variant) LIKE ? ESCAPE '!' OR LOWER(sku) LIKE ? ESCAPE '!')",
        );
        params.push(...Array(3).fill(literalLike(args.query)));
      }
      if (args.category) {
        where.push("category=?");
        params.push(args.category);
      }
      if (args.lowStockOnly) where.push("stock<=threshold");
      const matched = (
        await db.query(
          `SELECT COUNT(*) AS count FROM products WHERE ${where.join(" AND ")}`,
          params,
        )
      )[0].count;
      const items = await db.query(
        `SELECT id,name,variant,sku,category,price,stock,threshold,archived${owner ? ",cost" : ""} FROM products WHERE ${where.join(" AND ")} ORDER BY name,id LIMIT ?`,
        [...params, args.limit],
      );
      data = {
        matched,
        shown: items.length,
        items,
        partial: matched > items.length,
      };
    } else if (name === "unsold_products") {
      if (args.includeArchived && !canInventory(user))
        throw new AssistantError(
          "AI_TOOL_DENIED",
          "Inventory access is required for this question.",
          403,
        );
      if (!!args.start !== !!args.end)
        throw new AssistantError(
          "AI_INVALID_RANGE",
          "Provide both a start date and an end date, or omit both for all recorded history.",
          400,
        );
      const salesWhere = [],
        params = [];
      if (!owner) {
        salesWhere.push("s.user_id=?");
        params.push(user.id);
      }
      if (args.start) {
        range = { start: args.start, end: args.end };
        salesWhere.push("s.created>=? AND s.created<?");
        params.push(...dateRange(args));
      }
      const where = salesWhere.length
        ? " WHERE " + salesWhere.join(" AND ")
        : "";
      const receipts = (
        await db.query("SELECT COUNT(*) AS count FROM sales s" + where, params)
      )[0].count;
      if (receipts > 100_000)
        throw new AssistantError(
          "AI_RANGE_TOO_LARGE",
          "This history contains too many sales. Please choose a shorter date range.",
          400,
        );
      // Build the sold-ID set once in SQL. Never infer 'never sold' from a
      // bounded top-products list or a recent workspace snapshot.
      const pg = db.dialect === "postgres";
      const lineId = pg
        ? "line.value->>'id'"
        : "json_extract(line.value,'$.id')";
      const lineQty = pg
        ? "CAST(line.value->>'qty' AS NUMERIC)"
        : "json_extract(line.value,'$.qty')";
      const from = pg
        ? "sales s CROSS JOIN LATERAL jsonb_array_elements(s.lines::jsonb) AS line(value)"
        : "sales s JOIN json_each(s.lines) AS line ON 1=1";
      const cte = `WITH sold AS (SELECT DISTINCT ${lineId} AS product_id FROM ${from}${where}${where ? " AND " : " WHERE "}${lineQty}>0)`;
      const unsold = ` FROM products p LEFT JOIN sold ON sold.product_id=p.id WHERE sold.product_id IS NULL${args.includeArchived ? "" : " AND p.archived=0"}`;
      const matched = (
        await db.query(cte + " SELECT COUNT(*) AS count" + unsold, params)
      )[0].count;
      const items = await db.query(
        cte +
          ` SELECT p.id,p.name,p.variant,p.sku,p.category,p.price,p.stock,p.archived${owner ? ",p.cost" : ""}` +
          unsold +
          " ORDER BY p.name,p.id LIMIT ?",
        [...params, args.limit],
      );
      data = {
        matched,
        shown: items.length,
        items,
        partial: matched > items.length,
        receiptsChecked: receipts,
        basis:
          "No positive-quantity sale line in the selected period, or all recorded history when no period is specified. Returned sales still count as sold. Cashier results use only that cashier's sales, not other staff sales.",
      };
    } else if (name === "inventory_summary") {
      const row = (
        await db.query(
          `SELECT COUNT(*) AS "activeVariants",COALESCE(SUM(stock),0) AS units,COALESCE(SUM(CASE WHEN stock<=threshold THEN 1 ELSE 0 END),0) AS "lowStockVariants",COALESCE(SUM(CASE WHEN stock=0 THEN 1 ELSE 0 END),0) AS "outOfStockVariants"${owner ? ',COALESCE(SUM(stock*cost),0) AS "stockCostValue"' : ""} FROM products WHERE archived=0`,
        )
      )[0];
      data = Object.fromEntries(
        Object.entries(row).map(([k, v]) => [k, Number(v)]),
      );
    } else if (name === "categories") {
      const items = await db.query(
        "SELECT c.name,COUNT(p.id) AS variants FROM category_fields c LEFT JOIN products p ON p.category=c.name AND p.archived=0 GROUP BY c.name ORDER BY c.name LIMIT 101",
      );
      data = { items: items.slice(0, 100), partial: items.length > 100 };
    } else if (name === "sales_summary" || name === "top_products") {
      const key = args.start + ":" + args.end;
      if (!salesCache.has(key))
        salesCache.set(key, salesData(db, user, args, signal));
      const result = await salesCache.get(key);
      range = { start: args.start, end: args.end };
      data =
        name === "sales_summary"
          ? {
              ...result.totals,
              daily: result.daily.slice(-31),
              chartPartial: result.daily.length > 31,
            }
          : {
              items: result.products.slice(0, args.limit),
              matched: result.products.length,
              partial: result.products.length > args.limit,
            };
      data.basis =
        "Sales created in this date range, minus all returns recorded against those sales as of retrieval. Not refund cash flow by refund date. MMK; daily chart shows up to 31 latest sale days. Gross profit is an estimate matching Reports; expenses are not recorded, so net profit is unavailable.";
    } else if (name === "recent_sales") {
      range = { start: args.start, end: args.end };
      const rows = await db.query(
        `SELECT id,receipt,created,total,refunds FROM sales WHERE created>=? AND created<?${owner ? "" : " AND user_id=?"} ORDER BY created DESC,id DESC LIMIT ?`,
        [...dateRange(args), ...(owner ? [] : [user.id]), args.limit + 1],
      );
      data = {
        items: rows.slice(0, args.limit).map((s) => ({
          id: s.id,
          receipt: s.receipt,
          created: s.created,
          total: s.total,
          refunded: totalRefund(s),
        })),
        moreAvailable: rows.length > args.limit,
      };
    } else if (name === "stock_movements") {
      const p = (
        await db.query("SELECT id,name,variant FROM products WHERE id=?", [
          args.productId,
        ])
      )[0];
      if (!p)
        throw new AssistantError(
          "AI_PRODUCT_NOT_FOUND",
          "The product was not found in this shop.",
          404,
        );
      range = { start: args.start, end: args.end };
      const rows = await db.query(
        "SELECT delta,reason,created FROM movements WHERE product_id=? AND created>=? AND created<? ORDER BY created DESC,id DESC LIMIT ?",
        [args.productId, ...dateRange(args), args.limit + 1],
      );
      data = {
        product: p,
        items: rows
          .slice(0, args.limit)
          .map((r) => ({ ...r, reason: safeText(r.reason) })),
        moreAvailable: rows.length > args.limit,
      };
    } else if (name === "current_shift") {
      const shift = (
        await db.query(
          "SELECT id,opened,opening FROM shifts WHERE user_id=? AND closed IS NULL",
          [user.id],
        )
      )[0];
      if (!shift) data = { open: false };
      else {
        const sales = await db.query(
          "SELECT payments,change_amount FROM sales WHERE shift_id=? AND user_id=?",
          [shift.id, user.id],
        );
        const refunds = (
          await db.query(
            "SELECT COALESCE(SUM(amount),0) AS amount FROM refunds WHERE shift_id=? AND method='Cash'",
            [shift.id],
          )
        )[0].amount;
        data = {
          open: true,
          opened: shift.opened,
          openingCash: shift.opening,
          expectedCash:
            shift.opening +
            sales.reduce(
              (sum, s) =>
                sum +
                json(s.payments)
                  .filter((p) => p.method === "Cash")
                  .reduce((n, p) => n + p.amount, 0) -
                s.change_amount,
              0,
            ) -
            refunds,
          receipts: sales.length,
        };
      }
    } else if (name === "system_help") {
      const help = {
        selling:
          "Open Point of sale, open your shift, search products, choose variants and quantities, then collect payment. Hold a sale to finish it later. Sales history shows your permitted receipts. Refunds require an owner and an open shift.",
        inventory:
          "Use Products to add or edit products and variants, adjust stock, archive or restore. Inventory permission is required. Only owners can view or set product costs and configure custom fields.",
        categories:
          "Use Categories to create, rename or delete a category. Owners and cashiers with inventory access can manage categories. Categories containing active or archived products cannot be deleted. Only owners configure category fields.",
        team: "Owners use Team to invite/create cashiers, approve join requests and grant or revoke inventory access. Cashiers default to selling only.",
        reports:
          "Owners use Reports to select a date range, review sales and estimated gross profit, and export sales. Cashiers can ask this assistant about their own sales only. Expenses are not tracked; net profit is unavailable.",
        shops:
          "Your service provider creates customer owner accounts and additional shops. Members can register publicly and request to join a shop. Switch shops from the shop selector. This assistant only reads the currently selected shop.",
        general:
          "SaYinnHub is a POS with products, variants, categories, stock, receipts, returns, shifts and owner reports. This assistant is read-only and uses live queries. It cannot change records, manage users, expose secrets or access other shops. Customer contact details and private account data are not provided to AI.",
      };
      data = {
        instructions: help[args.topic],
        role: user.role,
        inventoryAccess: !!canInventory(user),
      };
    }
    const verifyNumbers = (value) => {
      if (typeof value === "number" && !Number.isSafeInteger(value))
        throw new AssistantError(
          "AI_DATA_RANGE",
          "These figures exceed the supported calculation range. Please choose a smaller range.",
          400,
        );
      if (value && typeof value === "object")
        Object.values(value).forEach(verifyNumbers);
    };
    verifyNumbers(data);
    return {
      title: name,
      page:
        !owner && ["Products", "Reports"].includes(d.page)
          ? d.page === "Products" && canInventory(user)
            ? "Products"
            : d.page === "Reports"
              ? "Sales"
              : "Point of sale"
          : d.page,
      range,
      scope: owner ? "shop" : "own-sales-and-permitted-products",
      data,
    };
  };
}
