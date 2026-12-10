import { t as tr } from "../i18n";
import React, { useState, useEffect, useRef } from "react";
import { Wallet } from "lucide-react";
import { api, money, number, date, refunded, exportCSV } from "../api";
import { Empty, Button, Field } from "../components/ui";
import { SalesChart, BestProducts } from "./dashboard";

export function Reports({ data }) {
  const today = () =>
    new Date(Date.now() + 23400000).toISOString().slice(0, 10);
  const daysAgo = (n) =>
    new Date(Date.parse(today()) - (n - 1) * 86400000)
      .toISOString()
      .slice(0, 10);
  const [start, setStart] = useState(() => daysAgo(7));
  const [end, setEnd] = useState(today);
  const [sales, setSales] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const valid = !!start && !!end && start <= end;
  const period = valid
    ? Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1
    : 1;
  useEffect(() => {
    let active = true;
    setSales([]);
    if (!valid) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    api(`/reports/sales?start=${start}&end=${end}`)
      .then((rows) => {
        if (active) setSales(rows);
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [start, end, valid, data.sales]);
  const preset = (n) => {
    setStart(daysAgo(n));
    setEnd(today());
  };
  const net = sales.reduce((a, s) => a + s.total - refunded(s), 0),
    refund = sales.reduce((a, s) => a + refunded(s), 0),
    profit = sales.reduce(
      (a, s) =>
        a +
        s.total -
        s.tax -
        refunded(s) -
        s.lines.reduce(
          (n, l) =>
            n +
            l.cost *
              (l.qty -
                s.refunds
                  .filter((r) => r.productId === l.id)
                  .reduce((t, r) => t + r.qty, 0)),
          0,
        ),
      0,
    ),
    methods = [
      ...new Set(sales.flatMap((s) => s.payments.map((p) => p.method))),
    ];
  return (
    <>
      <div className="overview-toolbar">
        <div className="tab-group">
          <button
            className={period === 7 && end === today() ? "selected" : ""}
            onClick={() => preset(7)}
          >
            {tr("Last 7 days")}
          </button>
          <button
            className={period === 30 && end === today() ? "selected" : ""}
            onClick={() => preset(30)}
          >
            {tr("Last 30 days")}
          </button>
        </div>
        <Button
          disabled={!valid || loading || !!error}
          onClick={() => exportCSV(sales)}
        >
          {tr("Export report")}
        </Button>
      </div>
      <div className="report-range">
        <Field
          label={tr("Start date")}
          type="date"
          value={start}
          max={end || undefined}
          onChange={(e) => setStart(e.target.value)}
        />
        <Field
          label={tr("End date")}
          type="date"
          value={end}
          min={start || undefined}
          onChange={(e) => setEnd(e.target.value)}
        />
      </div>
      {!valid && (
        <p role="alert" className="form-error">
          {tr("Start date must not be after end date.")}
        </p>
      )}
      {error && (
        <p role="alert" className="form-error">
          {tr(error)}
        </p>
      )}
      {loading && <p role="status">{tr("Loading…")}</p>}
      {valid && !loading && !error && (
        <>
          <div className="report-stats">
            {[
              ["Net revenue", net],
              ["Estimated gross profit", profit],
              ["Refunds issued", refund],
            ].map(([label, v]) => (
              <section className="panel" key={tr(label)}>
                <span>{tr(label)}</span>
                <strong>{money(v)}</strong>
              </section>
            ))}
          </div>
          <div className="dashboard-middle">
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h2>{tr("A clearer view of your sales")}</h2>
                </div>
              </div>
              <SalesChart
                sales={sales}
                period={period}
                endDate={end + "T12:00:00+06:30"}
              />
            </section>
            <section className="panel payment-mix">
              <div className="panel-heading">
                <h2>{tr("How they pay")}</h2>
                <Wallet size={18} />
              </div>
              {methods.length ? (
                methods.map((m, i) => {
                  const amount = sales.reduce(
                    (a, s) =>
                      a +
                      s.payments
                        .filter((p) => p.method === m)
                        .reduce((t, p) => t + p.amount, 0) -
                      (m === "Cash" ? s.change_amount : 0),
                    0,
                  );
                  const gross = sales.reduce((a, s) => a + s.total, 0);
                  return (
                    <div className="payment-method" key={tr(m)}>
                      <div>
                        <span>
                          <i className={"method-dot dot-" + i} />
                          {tr(m)}
                        </span>
                        <strong>{money(amount)}</strong>
                      </div>
                      <div className="payment-track">
                        <span
                          style={{
                            width: (gross ? (amount / gross) * 100 : 0) + "%",
                          }}
                        />
                      </div>
                    </div>
                  );
                })
              ) : (
                <Empty
                  icon={Wallet}
                  title={tr("Ready for your first payment")}
                />
              )}
              <small className="muted">
                {tr("Tender totals before refunds.")}
              </small>
            </section>
          </div>
          <section className="panel">
            <div className="panel-heading">
              <h2>{tr("The favorites, by the numbers")}</h2>
            </div>
            <BestProducts sales={sales} products={data.products} />
          </section>
        </>
      )}
    </>
  );
}
