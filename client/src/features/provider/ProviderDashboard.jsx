import React, { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  Clock3,
  KeyRound,
  LogOut,
  RefreshCw,
  Search,
  ShieldCheck,
  Store,
  UserRoundPlus,
  Users,
  X,
  Activity,
} from "lucide-react";
import { api, date, number } from "../../api";
import { t as tr, LanguageSwitcher } from "../../i18n";
import { Brand, Button, Field, Badge, Modal } from "../../components/ui";
import { validatePersonal } from "../account/validation";

const directories = {
  shops: {
    label: "Customer shops",
    search: "Search customer shops",
    empty: "No customer shops yet",
    Icon: Store,
  },
  customers: {
    label: "Customer accounts",
    search: "Search customer accounts",
    empty: "No customer accounts yet",
    Icon: Users,
  },
  audit: {
    label: "Provider activity",
    search: "Search provider activity",
    empty: "No provider activity yet",
    Icon: Activity,
  },
};
function Person({ name, username }) {
  const initials = (name || "?")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((n) => n[0])
    .join("");
  return (
    <div className="provider-person">
      <span className="provider-avatar" aria-hidden="true">
        {initials}
      </span>
      <span>
        <strong>{name}</strong>
        <small>{username}</small>
      </span>
    </div>
  );
}
function DirectoryTable({ section, items }) {
  const columns =
    section === "shops"
      ? ["Shop name", "Shop code", "Owner", "Sign-in shop code"]
      : section === "customers"
        ? ["Owner", "Email address", "Phone number", "Account setup"]
        : ["Action", "Administrator", "Record", "Date"];
  function cells(item) {
    if (section === "shops")
      return [
        <span className="provider-shop-title">
          <Store size={17} aria-hidden="true" />
          <strong>{item.name}</strong>
        </span>,
        <code className="provider-code">{item.shop_code}</code>,
        <Person name={item.owner_name} username={item.username} />,
        <code className="provider-code">{item.home_code}</code>,
      ];
    if (section === "customers")
      return [
        <Person name={item.name} username={item.username} />,
        item.email,
        item.phone,
        <Badge tone={item.mustChangePassword ? "amber" : "green"}>
          {tr(item.mustChangePassword ? "Password change pending" : "Ready")}
        </Badge>,
      ];
    return [
      <strong>{tr(item.action)}</strong>,
      item.actor_name,
      <code className="provider-code">{item.record}</code>,
      date(item.created),
    ];
  }
  return (
    <div className="provider-table-wrap">
      <table className="provider-table" role="table">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {tr(column)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const values = cells(item);
            return (
              <tr key={item.shop_code || item.id}>
                {columns.map((column, i) => (
                  <td key={column} data-label={tr(column)}>
                    <div className="provider-cell-value">{values[i]}</div>
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
export function ProviderDashboard({ standalone = false, user, logout, back }) {
  const [data, D] = useState(null),
    [error, E] = useState(""),
    [busy, B] = useState(false),
    [refreshing, RF] = useState(false),
    [mode, M] = useState("customer"),
    [handoff, H] = useState(null),
    [query, Q] = useState(""),
    [directory, DIR] = useState("shops"),
    [passwordOpen, PO] = useState(false),
    [passwordError, PE] = useState(""),
    [passwordSaved, PS] = useState(false);
  async function changePassword(e) {
    e.preventDefault();
    B(true);
    PE("");
    PS(false);
    try {
      const d = Object.fromEntries(new FormData(e.currentTarget));
      validatePersonal(d, { password: true });
      if (d.password !== d.confirmPassword)
        throw new Error("Passwords must match.");
      await api("/profile/password", d, "PUT");
      PO(false);
      PS(true);
    } catch (e) {
      PE(e.message);
    } finally {
      B(false);
    }
  }
  async function load() {
    RF(true);
    try {
      D(await api("/provider/dashboard"));
      E("");
    } catch (e) {
      E(e.message);
    } finally {
      RF(false);
    }
  }
  useEffect(() => {
    load();
  }, []);
  async function submit(e) {
    e.preventDefault();
    const form = e.currentTarget;
    B(true);
    E("");
    H(null);
    try {
      const details = Object.fromEntries(new FormData(form));
      const result = await api(
        mode === "customer" ? "/provider/customers" : "/provider/shops",
        details,
      );
      H(result);
      form.reset();
      await load();
    } catch (e) {
      E(e.message);
    } finally {
      B(false);
    }
  }
  const customers = data?.customers || [],
    shops = data?.shops || [],
    audit = data?.audit || [];
  const pending = customers.filter((c) => c.mustChangePassword).length;
  const allRecords = { shops, customers, audit };
  const needle = query.trim().toLocaleLowerCase();
  const visible = allRecords[directory].filter((item) => {
    const values =
      directory === "shops"
        ? [
            item.name,
            item.shop_code,
            item.owner_name,
            item.username,
            item.home_code,
          ]
        : directory === "customers"
          ? [item.name, item.username, item.email, item.phone]
          : [tr(item.action), item.actor_name, item.record, date(item.created)];
    return values.join(" ").toLocaleLowerCase().includes(needle);
  });
  const listing = directories[directory],
    ListingIcon = listing.Icon;
  const content = (
    <>
      <section className="provider-intro" aria-labelledby="provider-title">
        <div className="provider-intro-copy">
          <span className="provider-eyebrow">
            <ShieldCheck size={14} aria-hidden="true" />
            {tr("PROVIDER WORKSPACE")}
          </span>
          <h1 id="provider-title">{tr("Customers and shops")}</h1>
          <p>
            {tr("Create customer accounts and manage their shop onboarding.")}
          </p>
        </div>
        <div className="provider-toolbar">
          <Button
            icon={KeyRound}
            disabled={busy}
            onClick={() => {
              PE("");
              PO(true);
            }}
          >
            {tr("Change password")}
          </Button>
          <Button
            icon={RefreshCw}
            className={
              refreshing ? "provider-refresh is-refreshing" : "provider-refresh"
            }
            disabled={busy || refreshing}
            aria-busy={refreshing}
            onClick={load}
          >
            {tr("Refresh")}
          </Button>
        </div>
      </section>
      {error && (
        <div className="provider-notice provider-notice--error" role="alert">
          <CircleAlert size={19} aria-hidden="true" />
          <p>{tr(error)}</p>
        </div>
      )}
      {passwordSaved && (
        <div className="provider-notice" role="status">
          <CheckCircle2 size={19} aria-hidden="true" />
          <p>{tr("Password updated. Other sessions have been signed out.")}</p>
        </div>
      )}
      {passwordOpen && (
        <Modal title="Change password" close={() => PO(false)}>
          <form className="provider-password-form" onSubmit={changePassword}>
            <Field
              label={tr("Current password")}
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              required
              maxLength={128}
            />
            <Field
              label={tr("New password")}
              name="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={10}
              maxLength={128}
            />
            <Field
              label={tr("Confirm new password")}
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              required
              minLength={10}
              maxLength={128}
            />
            {passwordError && (
              <p className="form-error" role="alert">
                {tr(passwordError)}
              </p>
            )}
            <Button kind="primary" disabled={busy}>
              {tr("Update password")}
            </Button>
          </form>
        </Modal>
      )}
      <div className="provider-stats">
        {[
          ["Customers", customers.length, Users, "customers"],
          ["Shops", shops.length, Store, "shops"],
          ["Awaiting activation", pending, Clock3, "pending"],
        ].map(([label, value, Icon, tone]) => (
          <section
            className={"provider-stat provider-stat--" + tone}
            key={label}
          >
            <span className="provider-stat-icon">
              <Icon size={21} aria-hidden="true" />
            </span>
            <div>
              <span>{tr(label)}</span>
              <strong>{data ? number(value) : "—"}</strong>
            </div>
          </section>
        ))}
      </div>
      <section
        className="panel provider-onboarding"
        aria-labelledby="provider-onboarding-title"
      >
        <div className="provider-section-heading">
          <span className="provider-section-icon">
            <UserRoundPlus size={21} aria-hidden="true" />
          </span>
          <div>
            <h2 id="provider-onboarding-title">{tr("Customer onboarding")}</h2>
            <p>
              {tr("Create a first shop or add another to an existing account.")}
            </p>
          </div>
        </div>
        <div
          className="provider-mode-switch"
          role="group"
          aria-label={tr("Customer onboarding")}
        >
          <Button
            icon={UserRoundPlus}
            type="button"
            aria-pressed={mode === "customer"}
            disabled={busy}
            onClick={() => M("customer")}
          >
            {tr("New customer and shop")}
          </Button>
          <Button
            icon={Store}
            type="button"
            aria-pressed={mode === "shop"}
            disabled={busy || !customers.length}
            onClick={() => M("shop")}
          >
            {tr("Additional customer shop")}
          </Button>
        </div>
        <form key={mode} className="provider-create-form" onSubmit={submit}>
          <div
            className={
              "provider-form-grid " +
              (mode === "shop" ? "provider-form-grid--shop" : "")
            }
          >
            {mode === "customer" ? (
              <>
                <Field
                  label={tr("Owner name")}
                  name="name"
                  required
                  minLength={2}
                  maxLength={100}
                  autoComplete="off"
                />
                <Field
                  label={tr("Username")}
                  name="username"
                  required
                  minLength={3}
                  maxLength={60}
                  pattern="[a-zA-Z0-9_.\-]+"
                  autoComplete="off"
                />
                <Field
                  label={tr("Email address")}
                  name="email"
                  type="email"
                  required
                  maxLength={254}
                  autoComplete="off"
                />
                <Field
                  label={tr("Phone number")}
                  name="phone"
                  type="tel"
                  required
                  maxLength={40}
                  autoComplete="off"
                />
              </>
            ) : (
              <Field label={tr("Customer account")}>
                <select name="ownerAccountId" required defaultValue="">
                  <option value="">{tr("Select a customer")}</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {c.username} · {c.home_code}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <div className="provider-shop-field">
              <Field
                label={tr("Shop name")}
                name="storeName"
                required
                maxLength={150}
              />
            </div>
          </div>
          <div className="provider-form-footer">
            <div className="provider-form-note">
              <ShieldCheck size={18} aria-hidden="true" />
              <p>
                {tr(
                  mode === "customer"
                    ? "A temporary password will be generated. The owner must change it at first sign-in."
                    : "This shop will use the customer's existing login and account.",
                )}
              </p>
            </div>
            <Button
              className="provider-submit"
              kind="primary"
              disabled={busy || !data}
              aria-busy={busy}
            >
              {busy && (
                <RefreshCw
                  className="provider-spin"
                  size={16}
                  aria-hidden="true"
                />
              )}
              {tr(
                busy
                  ? "Creating…"
                  : mode === "customer"
                    ? "Create customer and shop"
                    : "Create customer shop",
              )}
              {!busy && <ArrowRight size={17} aria-hidden="true" />}
            </Button>
          </div>
        </form>
      </section>
      {handoff && (
        <section className="panel provider-handoff" role="status">
          <div className="provider-section-heading">
            <span className="provider-section-icon">
              <CheckCircle2 size={23} aria-hidden="true" />
            </span>
            <div>
              <h2>{tr("Shop is ready")}</h2>
              <p>
                {tr(
                  "Give these sign-in details to the customer using your secure handover process.",
                )}
              </p>
            </div>
          </div>
          <dl>
            <dt>{tr("Website")}</dt>
            <dd>{window.location.origin}</dd>
            <dt>{tr("Shop code")}</dt>
            <dd>
              <code>{handoff.homeCode || handoff.shopCode}</code>
            </dd>
            {handoff.username && (
              <>
                <dt>{tr("Username")}</dt>
                <dd>{handoff.username}</dd>
                <dt>{tr("Temporary password")}</dt>
                <dd>
                  <code>{handoff.temporaryPassword}</code>
                </dd>
              </>
            )}
            {handoff.homeCode && (
              <>
                <dt>{tr("New shop code")}</dt>
                <dd>
                  <code>{handoff.shopCode}</code>
                </dd>
              </>
            )}
          </dl>
          <div className="provider-handoff-footer">
            {handoff.temporaryPassword && (
              <p>
                {tr(
                  "The temporary password is shown only here. Dismiss these details after handing them over.",
                )}
              </p>
            )}
            <Button icon={X} onClick={() => H(null)}>
              {tr("Dismiss sign-in details")}
            </Button>
          </div>
        </section>
      )}
      <section
        className="panel provider-directory"
        aria-labelledby="provider-directory-title"
      >
        <div className="provider-directory-heading">
          <div>
            <span className="provider-eyebrow">{tr("YOUR DIRECTORY")}</span>
            <h2 id="provider-directory-title">
              {tr("Customers, shops and activity")}
            </h2>
          </div>
          <div className="provider-search">
            <Search size={17} aria-hidden="true" />
            <input
              aria-label={tr(listing.search)}
              placeholder={tr(listing.search)}
              value={query}
              onChange={(e) => Q(e.target.value)}
            />
            {query && (
              <button
                type="button"
                aria-label={tr("Clear search")}
                onClick={() => Q("")}
              >
                <X size={16} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        <div
          className="provider-directory-switch"
          role="group"
          aria-label={tr("Browse directory")}
        >
          {Object.entries(directories).map(([key, { label, Icon }]) => (
            <Button
              icon={Icon}
              key={key}
              type="button"
              aria-pressed={directory === key}
              onClick={() => {
                DIR(key);
                Q("");
              }}
            >
              {tr(label)}
              <span className="provider-tab-count">
                {number(allRecords[key].length)}
              </span>
            </Button>
          ))}
        </div>
        {!data ? (
          <div className="provider-directory-state" role="status">
            {error ? (
              <CircleAlert size={25} aria-hidden="true" />
            ) : (
              <RefreshCw
                size={25}
                className="provider-spin"
                aria-hidden="true"
              />
            )}
            <p>
              {tr(
                error
                  ? "Refresh to load the customer directory."
                  : "Loading customer directory…",
              )}
            </p>
          </div>
        ) : visible.length ? (
          <DirectoryTable section={directory} items={visible} />
        ) : (
          <div className="provider-directory-state">
            <ListingIcon size={28} aria-hidden="true" />
            <h3>{tr(needle ? "No matching records" : listing.empty)}</h3>
            <p>
              {tr(
                needle
                  ? "Try a different search."
                  : "Your records will appear here as you work.",
              )}
            </p>
          </div>
        )}
      </section>
    </>
  );
  return standalone ? (
    <main className="provider-shell">
      <header className="provider-topbar">
        <Brand />
        <div className="provider-header-controls">
          <div className="provider-identity">
            <ShieldCheck size={17} aria-hidden="true" />
            <span>{user.name}</span>
          </div>
          <LanguageSwitcher />
          <Button
            icon={LogOut}
            className="provider-signout"
            disabled={busy}
            onClick={async () => {
              B(true);
              try {
                await logout();
              } catch (e) {
                E(e.message);
              } finally {
                B(false);
              }
            }}
          >
            {tr("Sign out")}
          </Button>
        </div>
      </header>
      {content}
    </main>
  ) : (
    <section className="provider-dashboard">
      <Button icon={ArrowLeft} className="provider-back" onClick={back}>
        {tr("Back to workspace")}
      </Button>
      {content}
    </section>
  );
}
