import { t as tr } from "../i18n";
import {
  groupProducts,
  GroupCard,
  variantLabel,
} from "./products/ProductGroups";
import { AddVariants } from "./products/AddVariants";
import { ProductDetails } from "./products/ProductDetails";
import React, { useState, useEffect, useRef } from "react";
import {
  Package,
  History,
  Plus,
  Search,
  SquarePen,
  Wallet,
  TriangleAlert,
} from "lucide-react";
import { api, money, number, date, refunded, exportCSV } from "../api";
import { Button, Badge, Empty, Field, ProductImage } from "../components/ui";

import { ProductForm } from "./products/ProductForm";
import { StockHistory, stockDate } from "./inventory/StockHistory";

export function Catalog({
  data,
  modal,
  act,
  notify,
  owner,
  canManageInventory,
  initialCategory = "All products",
}) {
  const [q, Q] = useState(""),
    [category, C] = useState(initialCategory),
    [lowOnly, setLowOnly] = useState(false);
  const categories = ["All products", ...data.categories.map((c) => c.name)];
  const products = data.products.filter(
    (p) =>
      (p.name + " " + p.sku).toLowerCase().includes(q.toLowerCase()) &&
      (category === "All products" || p.category === category) &&
      (!lowOnly || p.stock <= p.threshold),
  );
  function edit(p) {
    modal({
      title: "Edit product",
      subtitle: p.name,
      content: ({ close }) => (
        <>
          <ProductForm
            product={p}
            data={data}
            act={act}
            notify={notify}
            close={close}
          />
          {canManageInventory && (
            <Button
              onClick={async () => {
                try {
                  await act("/products/" + p.id, { archived: true }, "PATCH");
                  close();
                  notify("Product archived.");
                } catch (e) {
                  notify(e.message);
                }
              }}
            >
              {tr("Archive product")}
            </Button>
          )}
        </>
      ),
    });
  }
  async function archived() {
    try {
      const records = await api("/products/archived");
      modal({
        title: "Your archived collection",
        content: ({ close }) => (
          <div>
            {records.length ? (
              records.map((p) => (
                <div className="held-row" key={p.id}>
                  <ProductImage product={p} />
                  <span>
                    <strong>{p.name}</strong>
                    <small>{p.sku}</small>
                  </span>
                  <Button
                    onClick={async () => {
                      try {
                        await act(
                          "/products/" + p.id,
                          { archived: false },
                          "PATCH",
                        );
                        close();
                        notify("Welcome back. Product restored.");
                      } catch (e) {
                        notify(e.message);
                      }
                    }}
                  >
                    {tr("Restore")}
                  </Button>
                </div>
              ))
            ) : (
              <Empty icon={Package} title={tr("No archived products")} />
            )}
          </div>
        ),
      });
    } catch (e) {
      notify(e.message);
    }
  }
  return (
    <>
      <div className="inventory-stats">
        <section className="panel">
          <span>{tr("Total products")}</span>
          <strong>{number(groupProducts(data.products).length)}</strong>
          <Package size={22} />
        </section>
        <section className="panel">
          <span>{tr("Units on hand")}</span>
          <strong>
            {number(data.products.reduce((sum, p) => sum + p.stock, 0))}
          </strong>
          <Wallet size={22} />
        </section>
        <section className="panel">
          <span>{tr("Low stock")}</span>
          <strong>
            {number(data.products.filter((p) => p.stock <= p.threshold).length)}
          </strong>
          <TriangleAlert
            size={22}
            style={{ color: "#dc2626", background: "#fee2e2" }}
          />
        </section>
      </div>
      <div className="catalog-toolbar">
        <div className="search-box">
          <Search size={17} />
          <input
            aria-label={tr("Search catalog")}
            placeholder={tr("Find something in your collection…")}
            value={q}
            onChange={(e) => Q(e.target.value)}
          />
        </div>
        <select
          value={category}
          onChange={(e) => C(e.target.value)}
          aria-label={tr("Filter category")}
        >
          {categories.map((c) => (
            <option key={c} value={c}>
              {c === "All products" ? tr(c) : c}
            </option>
          ))}
        </select>

        <Button aria-pressed={lowOnly} onClick={() => setLowOnly(!lowOnly)}>
          {tr(lowOnly ? "All stock" : "Low stock")}
        </Button>
        {canManageInventory && (
          <Button icon={History} onClick={archived}>
            {tr("Archived")}
          </Button>
        )}
      </div>
      <div className="catalog-grid">
        {groupProducts(data.products)
          .filter((g) => products.some((p) => (p.templateId || p.id) === g.id))
          .map((g) => (
            <GroupCard
              key={g.id}
              group={g}
              extra={
                <div className="product-stock-summary">
                  <Badge
                    tone={
                      g.variants.some((v) => v.stock <= v.threshold)
                        ? "amber"
                        : "green"
                    }
                  >
                    {tr(
                      g.variants.some((v) => v.stock <= v.threshold)
                        ? "Low stock"
                        : "Healthy stock",
                    )}
                  </Badge>
                  <small>
                    {tr("Last updated")}:{" "}
                    {g.variants.some((v) => v.stock_updated_at)
                      ? stockDate(
                          g.variants
                            .map((v) => v.stock_updated_at)
                            .filter(Boolean)
                            .sort()
                            .at(-1),
                        )
                      : tr("No stock additions yet")}
                  </small>
                  <Button
                    icon={History}
                    onClick={() =>
                      modal({
                        title: tr("Inventory updates"),
                        subtitle: g.name,
                        content: () =>
                          g.variants.length === 1 ? (
                            <StockHistory product={g.variants[0]} />
                          ) : (
                            <div>
                              {g.variants.map((v) => (
                                <div className="held-row" key={v.id}>
                                  <span>
                                    <strong>{variantLabel(v)}</strong>
                                    <small>{v.sku}</small>
                                  </span>
                                  <Button
                                    onClick={() =>
                                      modal({
                                        title: tr("Inventory updates"),
                                        subtitle: variantLabel(v),
                                        content: () => (
                                          <StockHistory
                                            key={v.id}
                                            product={v}
                                          />
                                        ),
                                      })
                                    }
                                  >
                                    {tr("View all updates")}
                                  </Button>
                                </div>
                              ))}
                            </div>
                          ),
                      })
                    }
                  >
                    {tr("Inventory updates")}
                  </Button>
                </div>
              }
              onOpen={() =>
                modal({
                  title: g.name,
                  wide: true,
                  content: ({ close }) => (
                    <ProductDetails
                      group={g}
                      data={data}
                      act={act}
                      notify={notify}
                      close={close}
                      modal={modal}
                      edit={edit}
                    />
                  ),
                })
              }
            />
          ))}
      </div>
      {!products.length && (
        <Empty
          icon={Package}
          title={
            data.products.length
              ? tr("No matching products")
              : tr("Your collection starts here")
          }
        >
          {data.products.length
            ? tr("Try a different search or category.")
            : tr("Add a product with its photo, price and opening stock.")}
          <div className="empty-action">
            <Button
              kind="primary"
              onClick={() =>
                data.products.length
                  ? (Q(""), C("All products"), setLowOnly(false))
                  : modal("product")
              }
            >
              {data.products.length
                ? tr("Clear filters")
                : tr("Create first product")}
            </Button>
          </div>
        </Empty>
      )}
    </>
  );
}

export function Inventory({ data, modal, notify, owner, go }) {
  const [q, Q] = useState(""),
    [filter, F] = useState("all");
  const low = data.products.filter((p) => p.stock <= p.threshold);
  const products = data.products.filter(
    (p) =>
      (p.name + " " + p.sku).toLowerCase().includes(q.toLowerCase()) &&
      (filter === "all" || p.stock <= p.threshold),
  );
  function adjust(p) {
    modal({
      title: "A little shelf maintenance",
      subtitle: p.name + " · " + p.stock + " in stock",
      content: ({ formAction, working }) => (
        <form
          onSubmit={(e) =>
            formAction(e, "/inventory/" + p.id, (d) => ({
              delta: +d.delta,
              reason: d.reason,
            }))
          }
        >
          <Field
            label={tr("Stock change (use a negative number to remove)")}
            name="delta"
            type="number"
            required
          />
          <Field
            label={tr("Reason / delivery reference")}
            name="reason"
            required
            placeholder={tr("e.g. Supplier delivery #1042")}
          />
          <Button kind="primary full" disabled={working}>
            {tr("Update stock")}
          </Button>
        </form>
      ),
    });
  }
  return (
    <>
      <div className="inventory-stats">
        <section className="panel">
          <span>{tr("Total products")}</span>
          <strong>{data.products.length}</strong>
          <Package size={22} />
        </section>
        <section className="panel">
          <span>{owner ? tr("Inventory value") : tr("Units on hand")}</span>
          <strong>
            {owner
              ? money(data.products.reduce((s, p) => s + p.cost * p.stock, 0))
              : number(data.products.reduce((s, p) => s + p.stock, 0))}
          </strong>
          <Wallet size={22} />
        </section>
        <section className="panel">
          <span>{tr("Ready for a restock")}</span>
          <strong>
            {low.length}
            <small>{tr(" products")}</small>
          </strong>
          <TriangleAlert
            size={22}
            style={{ color: "#dc2626", background: "#fee2e2" }}
          />
        </section>
      </div>
      <section className="panel table-panel inventory-table">
        <div className="table-toolbar">
          <div className="search-box">
            <Search size={17} />
            <input
              value={q}
              onChange={(e) => Q(e.target.value)}
              placeholder={tr("Search products or SKU…")}
              aria-label={tr("Search inventory")}
            />
          </div>
          <div className="tab-group">
            <button
              className={filter === "all" ? "selected" : ""}
              onClick={() => F("all")}
            >
              {tr("All stock")}
            </button>
            <button
              className={filter === "low" ? "selected" : ""}
              onClick={() => F("low")}
            >
              {tr("Low stock ")}
              <span className="count">{low.length}</span>
            </button>
          </div>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>{tr("Product")}</th>
                <th>{tr("SKU")}</th>
                {owner && <th>{tr("Cost / unit")}</th>}
                <th>{tr("On hand")}</th>
                <th>{tr("Status")}</th>
                <th>{tr("Last updated")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {products.map((p) => (
                <tr key={p.id}>
                  <td>
                    <div className="product-cell">
                      <ProductImage product={p} />
                      <span>
                        <strong>{p.name}</strong>
                        <small>{p.variant}</small>
                      </span>
                    </div>
                  </td>
                  <td className="mono" data-label={tr("SKU")}>
                    {p.sku}
                  </td>
                  {owner && (
                    <td data-label={tr("Cost / unit")}>{money(p.cost)}</td>
                  )}
                  <td data-label={tr("On hand")}>
                    <strong>{p.stock}</strong>
                    <small>
                      {tr("Alert at ")}
                      {p.threshold}
                    </small>
                  </td>
                  <td data-label={tr("Status")}>
                    <Badge tone={p.stock <= p.threshold ? "amber" : "green"}>
                      {p.stock <= p.threshold
                        ? tr("Running low")
                        : tr("Healthy stock")}
                    </Badge>
                  </td>
                  <td
                    className="stock-updated-cell"
                    data-label={tr("Last updated")}
                  >
                    <button
                      className="stock-last-update"
                      onClick={() =>
                        modal({
                          title: tr("Inventory updates"),
                          subtitle: p.name,
                          content: () => (
                            <StockHistory key={p.id} product={p} />
                          ),
                        })
                      }
                      aria-label={tr("View stock history for {{name}}", {
                        name: p.name,
                      })}
                    >
                      <History size={18} />
                      <span>
                        {p.stock_updated_at ? (
                          <time dateTime={p.stock_updated_at}>
                            {stockDate(p.stock_updated_at)}
                          </time>
                        ) : (
                          <span>{tr("No stock additions yet")}</span>
                        )}
                        <small>{tr("View all updates")}</small>
                      </span>
                    </button>
                  </td>
                  <td>
                    <div className="stock-actions">
                      <Button icon={Plus} onClick={() => adjust(p)}>
                        {tr("Adjust stock")}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!products.length && (
          <Empty
            icon={Package}
            title={
              data.products.length
                ? tr("No products match this filter")
                : tr("Stock starts with your products")
            }
          >
            {data.products.length
              ? tr("Clear the filters to see all inventory.")
              : tr("Create your first product to start tracking stock.")}
            <div className="empty-action">
              <Button
                onClick={() =>
                  data.products.length ? (Q(""), F("all")) : go("Products")
                }
              >
                {data.products.length
                  ? tr("Clear filters")
                  : tr("Go to products")}
              </Button>
            </div>
          </Empty>
        )}
      </section>
    </>
  );
}
