import React, { useEffect, useRef, useState } from "react";
import {
  Sparkles,
  Send,
  Plus,
  ArrowUpRight,
  ShieldCheck,
  Clock3,
  MessageCircle,
  RefreshCw,
  Database,
  LoaderCircle,
} from "lucide-react";
import { api, money, number, date } from "../../api";
import { t as tr, getLanguage } from "../../i18n";

const titles = {
  search_products: "Products",
  unsold_products: "Unsold products",
  inventory_summary: "Inventory snapshot",
  categories: "Categories",
  sales_summary: "Sales summary",
  top_products: "Top products",
  recent_sales: "Recent receipts",
  stock_movements: "Stock history",
  current_shift: "Your current shift",
  system_help: "SaYinnHub guide",
};
function AnswerText({ text }) {
  return (
    <div className="ai-answer-text">
      {text.split("\n").map((line, i) => (
        <p key={i}>
          {line
            .replace(/^#{1,4}\s+/, "")
            .split(/(\*\*[^*]+\*\*)/g)
            .map((part, n) =>
              part.startsWith("**") && part.endsWith("**") ? (
                <strong key={n}>{part.slice(2, -2)}</strong>
              ) : (
                part
              ),
            )}
        </p>
      ))}
    </div>
  );
}
function SourceCard({ source, go }) {
  const d = source.data;
  const stats =
    source.title === "sales_summary"
      ? [
          ["Receipts", number(d.receipts)],
          ["Net receipts", money(d.netReceipts)],
          ["Refunds to date", money(d.refundsToDate)],
          ...(d.estimatedGrossProfit !== undefined
            ? [["Estimated gross profit", money(d.estimatedGrossProfit)]]
            : []),
        ]
      : source.title === "inventory_summary"
        ? [
            ["Active variants", number(d.activeVariants)],
            ["Units in stock", number(d.units)],
            ["Low stock", number(d.lowStockVariants)],
            ["Out of stock", number(d.outOfStockVariants)],
            ...(d.stockCostValue !== undefined
              ? [["Stock cost value", money(d.stockCostValue)]]
              : []),
          ]
        : source.title === "current_shift" && d.open
          ? [
              ["Opening cash", money(d.openingCash)],
              ["Expected cash", money(d.expectedCash)],
              ["Receipts", number(d.receipts)],
            ]
          : [];
  const chart = d.daily || [];
  const peak = Math.max(1, ...chart.map((v) => Math.abs(v.netReceipts)));
  return (
    <details className="ai-source">
      <summary>
        <span className="ai-source-id">{source.id}</span>
        <span>{tr(titles[source.title] || "Source")}</span>
        <span className="ai-source-toggle">+</span>
      </summary>
      <div className="ai-source-body">
        <div className="ai-source-meta">
          <span>
            {source.range
              ? `${source.range.start} — ${source.range.end}`
              : tr("Current snapshot")}
          </span>
          <span>
            {tr(source.scope === "shop" ? "This shop" : "Your permitted data")}
          </span>
        </div>
        {stats.length > 0 && (
          <div className="ai-metrics">
            {stats.map(([label, value]) => (
              <div key={label}>
                <small>{tr(label)}</small>
                <strong>{value}</strong>
              </div>
            ))}
          </div>
        )}
        {chart.length > 0 && (
          <div
            className="ai-chart"
            aria-label={tr("Daily net receipts")}
            role="img"
          >
            {chart.map((v) => (
              <div key={v.day} title={`${v.day}: ${money(v.netReceipts)}`}>
                <span
                  style={{
                    height: `${Math.max(3, (Math.abs(v.netReceipts) / peak) * 100)}%`,
                  }}
                  className={v.netReceipts < 0 ? "negative" : ""}
                />
                <small>{v.day.slice(8)}</small>
              </div>
            ))}
          </div>
        )}
        {["search_products", "unsold_products"].includes(source.title) && (
          <div className="ai-result-list">
            {d.items.map((p) => (
              <div key={p.id}>
                <span>
                  <strong>{p.name}</strong>
                  <small>
                    {p.variant} · {p.sku}
                  </small>
                </span>
                <span>
                  {money(p.price)}
                  <small>
                    {tr("Stock")}: {number(p.stock)}
                  </small>
                </span>
              </div>
            ))}
          </div>
        )}
        {source.title === "top_products" && (
          <div className="ai-result-list">
            {d.items.map((p) => (
              <div key={p.id}>
                <span>
                  <strong>{p.name}</strong>
                  <small>{p.variant}</small>
                </span>
                <span>
                  {number(p.units)} {tr("units")}
                  <small>{money(p.lineRevenueBeforeDiscountAndTax)}</small>
                </span>
              </div>
            ))}
          </div>
        )}
        {source.title === "recent_sales" && (
          <div className="ai-result-list">
            {d.items.map((s) => (
              <div key={s.id}>
                <span>
                  <strong>{s.receipt}</strong>
                  <small>{date(s.created)}</small>
                </span>
                <span>{money(s.total)}</span>
              </div>
            ))}
          </div>
        )}
        {source.title === "current_shift" && !d.open && (
          <p className="ai-source-note">{tr("You have no open shift.")}</p>
        )}
        {source.title === "categories" && (
          <div className="ai-result-list">
            {d.items.map((c) => (
              <div key={c.name}>
                <strong>{c.name}</strong>
                <span>
                  {number(c.variants)} {tr("variants")}
                </span>
              </div>
            ))}
          </div>
        )}
        {source.title === "stock_movements" && (
          <div className="ai-result-list">
            {d.items.map((m, i) => (
              <div key={i}>
                <span>
                  <strong>{m.reason}</strong>
                  <small>
                    {date(m.created, {
                      month: "short",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </small>
                </span>
                <span>
                  {m.delta > 0 ? "+" : ""}
                  {number(m.delta)}
                </span>
              </div>
            ))}
          </div>
        )}
        {(d.partial || d.moreAvailable || d.chartPartial) && (
          <p className="ai-source-note">
            {tr(
              "A limited list is shown. Ask a more specific question for more detail.",
            )}
          </p>
        )}
        {source.title === "unsold_products" && (
          <p className="ai-source-note">
            {tr(
              source.range
                ? "Products with no recorded sales in this period. Returned sales still count as sold."
                : "Products with no sales in all recorded history. Returned sales still count as sold.",
            )}
            {source.scope !== "shop" &&
              " " +
                tr(
                  "These results use only your own sales, not other staff sales.",
                )}
          </p>
        )}
        {d.basis && source.title !== "unsold_products" && (
          <p className="ai-source-note">
            {tr(
              "Sales are grouped by sale date, with all recorded returns to date. Gross profit is an estimate; expenses are not included.",
            )}
          </p>
        )}
        {source.title === "system_help" && <p>{d.instructions}</p>}
        <div className="ai-source-bottom">
          <small>
            <Clock3 size={12} />
            {date(source.retrievedAt, {
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })}{" "}
            · Yangon
          </small>
          <button type="button" onClick={() => go(source.page)}>
            {tr("Open page")}
            <ArrowUpRight size={14} />
          </button>
        </div>
      </div>
    </details>
  );
}

export function AIAssistant({ data, go, owner, canManageInventory }) {
  const [chat, setChat] = useState(null),
    [messages, setMessages] = useState([]),
    [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const controller = useRef(),
    live = useRef(true),
    end = useRef(),
    input = useRef(),
    sending = useRef(false);
  useEffect(() => {
    const textarea = input.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`;
  }, [question]);
  async function load() {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setLoading(true);
    setError("");
    try {
      const result = await api("/ai/chat", undefined, "GET", {
        signal: abort.signal,
      });
      if (!live.current || abort.signal.aborted) return;
      setChat(result);
      setMessages(result.messages);
    } catch (e) {
      if (live.current && !abort.signal.aborted) setError(e.message);
    } finally {
      if (live.current && !abort.signal.aborted) setLoading(false);
    }
  }
  useEffect(() => {
    live.current = true;
    load();
    return () => {
      live.current = false;
      controller.current?.abort();
    };
  }, []);
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "instant", block: "nearest" });
  }, [messages, busy]);
  const suggestions = [
    owner ? "Summarize this week's sales." : "How much did I sell today?",
    "Find products with serum in their name.",
    ...(canManageInventory
      ? ["Which products are running low on stock?"]
      : ["What is my current shift's expected cash?"]),
    owner
      ? "What were my top-selling products this month?"
      : "Show my recent receipts from today.",
  ];
  async function send(value = question) {
    const message = value.trim();
    if (
      !message ||
      message.length > 1500 ||
      !chat?.configured ||
      sending.current
    )
      return;
    sending.current = true;
    setBusy(true);
    setError("");
    setQuestion("");
    const previous = messages;
    setMessages([...previous, { role: "user", content: message }]);
    const abort = new AbortController();
    controller.current = abort;
    try {
      const result = await api(
        "/ai/chat",
        { message, revision: chat.revision, language: getLanguage() },
        "POST",
        { signal: abort.signal },
      );
      if (!live.current || abort.signal.aborted) return;
      setMessages(
        [...previous, { role: "user", content: message }, result.answer].slice(
          -12,
        ),
      );
      setChat((c) => ({ ...c, revision: result.revision }));
      input.current?.focus();
    } catch (e) {
      if (!live.current || abort.signal.aborted) return;
      setMessages(previous);
      setQuestion(message);
      if (["AI_CHAT_CHANGED", "AI_CONTEXT_CHANGED"].includes(e.code))
        await load();
      setError(e.message);
    } finally {
      sending.current = false;
      if (live.current) setBusy(false);
    }
  }
  async function reset() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    const abort = new AbortController();
    controller.current = abort;
    try {
      const result = await api("/ai/chat", undefined, "DELETE", {
        signal: abort.signal,
      });
      if (!live.current || abort.signal.aborted) return;
      setMessages([]);
      setQuestion("");
      setChat((c) => ({ ...c, revision: result.revision }));
      input.current?.focus();
    } catch (e) {
      if (live.current && !abort.signal.aborted) setError(e.message);
    } finally {
      sending.current = false;
      if (live.current) setBusy(false);
    }
  }
  return (
    <section className="ai-workspace" aria-label={tr("AI Assistant")}>
      <div className="ai-chat-panel">
        <header className="ai-chat-header">
          <div className="ai-assistant-mark">
            <Sparkles size={22} />
          </div>
          <div>
            <h2>{tr("Your shop, in conversation")}</h2>
            <p>
              <span className="ai-live-dot" />
              {tr("Read-only answers from your permitted data")}
            </p>
          </div>
          <button
            type="button"
            className="ai-new-chat"
            onClick={reset}
            disabled={busy || loading || !chat}
          >
            <Plus size={17} />
            <span>{tr("New chat")}</span>
          </button>
        </header>
        <div
          className="ai-conversation"
          role="log"
          aria-label={tr("Conversation")}
          aria-busy={busy || loading}
        >
          {loading ? (
            <div className="ai-placeholder">
              <LoaderCircle className="ai-spin" size={25} />
              <p>{tr("Loading your conversation…")}</p>
            </div>
          ) : (
            messages.length === 0 && (
              <div className="ai-welcome">
                <span className="ai-welcome-icon">
                  <MessageCircle size={35} strokeWidth={1.5} />
                </span>
                <span className="ai-eyebrow">
                  {tr("A LITTLE CLARITY, WHENEVER YOU NEED IT")}
                </span>
                <h3>{tr("What would you like to know?")}</h3>
                <p>
                  {tr(
                    owner
                      ? "Explore sales, products and inventory with a simple question."
                      : "Ask about products, your sales and your current shift.",
                  )}
                </p>
                <div className="ai-starters">
                  {suggestions.map((q) => (
                    <button
                      type="button"
                      key={q}
                      onClick={() => send(tr(q))}
                      disabled={busy || !chat?.configured}
                    >
                      <span>{tr(q)}</span>
                      <ArrowUpRight size={17} />
                    </button>
                  ))}
                </div>
              </div>
            )
          )}
          {messages.map((m, i) => (
            <article key={i} className={`ai-message ai-message-${m.role}`}>
              <span className="ai-message-avatar">
                {m.role === "assistant" ? (
                  <Sparkles size={17} />
                ) : (
                  data.user.name.slice(0, 1)
                )}
              </span>
              <div className="ai-message-content">
                <small>
                  {tr(m.role === "assistant" ? "SaYinn Assistant" : "You")}
                </small>
                <AnswerText text={m.content} />
                {m.sources?.length > 0 && (
                  <div className="ai-sources">
                    {m.sources.map((source) => (
                      <SourceCard key={source.id} source={source} go={go} />
                    ))}
                  </div>
                )}
                {m.models?.length > 0 && (
                  <details className="ai-model-detail">
                    <summary>{tr("Response details")}</summary>
                    <span>{m.models.join(" → ")}</span>
                  </details>
                )}
              </div>
            </article>
          ))}
          {busy && (
            <div className="ai-thinking" role="status">
              <Sparkles size={17} />
              <span>{tr("Checking your data…")}</span>
              <span className="ai-thinking-dots">•••</span>
            </div>
          )}
          <div ref={end} />
        </div>
        <div className="ai-compose-area">
          {!loading && chat && !chat.configured && (
            <p className="ai-alert" role="status">
              {tr(
                "The AI assistant is not configured. Contact your service provider.",
              )}
            </p>
          )}
          {error && (
            <div className="ai-alert" role="alert">
              <span>{tr(error)}</span>
              {!busy && (
                <button type="button" onClick={load}>
                  <RefreshCw size={14} />
                  {tr("Reload chat")}
                </button>
              )}
            </div>
          )}
          <form
            className="ai-composer"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <MessageCircle
              className="ai-composer-icon"
              size={20}
              aria-hidden="true"
            />
            <textarea
              id="ai-question"
              aria-label={tr("Ask a question")}
              aria-describedby="ai-compose-hint"
              ref={input}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              maxLength={1500}
              rows={1}
              placeholder={tr("Ask about your shop…")}
              disabled={loading || busy || !chat?.configured}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <button
              type="submit"
              aria-label={tr("Send question")}
              disabled={
                !question.trim() || busy || loading || !chat?.configured
              }
            >
              {busy ? (
                <LoaderCircle className="ai-spin" size={20} />
              ) : (
                <Send size={20} />
              )}
            </button>
          </form>
          <div className="ai-compose-note">
            <span id="ai-compose-hint">
              {tr(
                "AI can make mistakes. Check the sources before making decisions.",
              )}
            </span>
            <span>{question.length}/1500</span>
          </div>
        </div>
      </div>
      <aside className="ai-context-panel">
        <div className="ai-context-heading">
          <ShieldCheck size={20} />
          <span>{tr("Your workspace, your access")}</span>
        </div>
        <h3>{data.settings.storeName}</h3>
        <span className="ai-access-pill">
          {tr(
            owner
              ? "Owner access"
              : canManageInventory
                ? "Selling + inventory"
                : "Selling only",
          )}
        </span>
        <p>
          {tr(
            owner
              ? "Answers cover this shop only, including sales, costs and estimated gross profit."
              : canManageInventory
                ? "Explore your own sales, products, categories and inventory. Costs and profit are reserved for the owner."
                : "Explore active products, prices, available stock, your own sales and your shift.",
          )}
        </p>
        <div className="ai-context-divider" />
        <div className="ai-context-feature">
          <Database size={18} />
          <div>
            <strong>{tr("Fresh data, clear sources")}</strong>
            <p>
              {tr(
                "Open a source card to check the figures and when they were retrieved.",
              )}
            </p>
          </div>
        </div>
        <div className="ai-context-feature">
          <Clock3 size={18} />
          <div>
            <strong>{tr("Your local business day")}</strong>
            <p>{tr("Dates use Yangon time. Amounts are in MMK.")}</p>
          </div>
        </div>
        <div className="ai-context-tip">
          <Sparkles size={17} />
          <p>
            {tr(
              "Try a date range and a specific product name for a more useful answer.",
            )}
          </p>
        </div>
      </aside>
    </section>
  );
}
