import React, { useEffect, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, History, RotateCw } from "lucide-react";
import { api, date, number } from "../../api";
import { t as tr } from "../../i18n";
import { Button, Empty, ProductImage } from "../../components/ui";
import "./inventory.css";

export const stockDate = (value) =>
  date(value, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

export function StockHistory({ product }) {
  const [items, setItems] = useState([]);
  const [next, setNext] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const alive = useRef(false);
  const busy = useRef(false);
  async function load(cursor) {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({
        pageSize: "30",
        direction: "additions",
        ...cursor,
      });
      const result = await api(`/inventory/${product.id}/movements?${query}`);
      if (!alive.current) return;
      setItems((old) => (cursor ? [...old, ...result.items] : result.items));
      setNext(result.next);
    } catch (e) {
      if (alive.current) setError(e.message);
    } finally {
      busy.current = false;
      if (alive.current) setLoading(false);
    }
  }
  useEffect(() => {
    alive.current = true;
    load(null);
    return () => {
      alive.current = false;
    };
  }, [product.id]);
  return (
    <section className="stock-history" aria-busy={loading}>
      <div className="stock-history-summary">
        <ProductImage product={product} />
        <div>
          <strong>{product.name}</strong>
          <span>{product.variant || product.sku}</span>
        </div>
        <div className="stock-history-balance">
          <strong>{number(product.stock)}</strong>
          <span>{tr("On hand")}</span>
        </div>
      </div>
      <p className="stock-history-intro">
        {tr("Stock additions and restocks, newest first.")}
      </p>
      <ol className="stock-history-list">
        {items.map((movement) => (
          <li key={movement.id}>
            <span
              className={`stock-history-marker ${movement.delta > 0 ? "incoming" : "outgoing"}`}
              aria-hidden="true"
            >
              {movement.delta > 0 ? (
                <ArrowDownLeft size={19} />
              ) : (
                <ArrowUpRight size={19} />
              )}
            </span>
            <div className="stock-history-detail">
              <strong>{movement.reason}</strong>
              <time dateTime={movement.created}>
                {stockDate(movement.created)}
              </time>
            </div>
            <span
              className={`stock-history-change ${movement.delta > 0 ? "incoming" : "outgoing"}`}
            >
              {movement.delta > 0 ? "+" : ""}
              {number(movement.delta)}
            </span>
          </li>
        ))}
      </ol>
      {loading && (
        <p className="stock-history-feedback" role="status">
          {tr("Loading stock history…")}
        </p>
      )}
      {error && (
        <div className="stock-history-feedback" role="alert">
          <p>{error}</p>
          <Button icon={RotateCw} onClick={() => load(next)}>
            {tr("Try again")}
          </Button>
        </div>
      )}
      {!loading && !error && !items.length && (
        <Empty icon={History} title={tr("No stock additions yet")}>
          {tr(
            "Stock additions will appear here when inventory is replenished.",
          )}
        </Empty>
      )}
      {!loading && !error && next && (
        <Button kind="full" onClick={() => load(next)}>
          {tr("Load older updates")}
        </Button>
      )}
      {!loading && !error && items.length > 0 && !next && (
        <p className="stock-history-feedback">
          {tr("You’re viewing all stock additions.")}
        </p>
      )}
    </section>
  );
}
