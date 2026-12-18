import React, { useState } from "react";
import { Badge, Button } from "../components/ui";
import { t as tr } from "../i18n";

export function Team({ data, act, notify }) {
  return (
    <section className="panel table-panel">
      <div className="panel-heading">
        <h2>
          {tr("Your people ")}
          <span className="count">{data.team.length}</span>
        </h2>
        <span className="muted">
          {tr("Shop code: ")}
          <strong>{data.shopCode || tr("main")}</strong>
          {tr(" · Review member requests before approving access.")}
        </span>
      </div>
      <p className="modal-copy">
        {tr(
          "Cashiers start with selling only. Grant inventory access to let them manage products and categories, update stock, and archive/restore.",
        )}
      </p>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>{tr("Team member")}</th>
              <th>{tr("Username")}</th>
              <th>{tr("Role")}</th>
              <th>{tr("Status")}</th>
              <th>{tr("Inventory access")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.team.map((u) => (
              <Member key={u.id} member={u} act={act} notify={notify} />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Member({ member: u, act, notify }) {
  const [busy, setBusy] = useState(false);
  async function update(body, permissions = false) {
    setBusy(true);
    try {
      await act(
        "/team/" + u.id + (permissions ? "/permissions" : ""),
        body,
        "PATCH",
      );
      notify(
        permissions ? "Inventory access updated." : "Account access updated.",
      );
    } catch (e) {
      notify(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <tr>
      <td>
        <div className="person">
          <span className="avatar">{u.name[0]}</span>
          <strong>{u.name}</strong>
        </div>
      </td>
      <td>
        {u.username}
        {u.pending && (
          <>
            <small>{u.email}</small>
            <small>{u.phone}</small>
          </>
        )}
      </td>
      <td>{u.role === "OWNER" ? tr("Owner") : tr("Cashier")}</td>
      <td>
        <Badge tone={u.active ? "green" : "neutral"}>
          {u.pending
            ? tr("Pending approval")
            : u.active
              ? tr("Active")
              : u.requestStatus === "rejected"
                ? tr("Rejected")
                : tr("Disabled")}
        </Badge>
      </td>
      <td>
        {u.role === "OWNER" ? (
          tr("Full access")
        ) : (
          <select
            aria-label={tr("Inventory access for {{name}}", { name: u.name })}
            value={u.canManageInventory ? "inventory" : "selling"}
            disabled={busy}
            onChange={(e) =>
              update(
                { canManageInventory: e.target.value === "inventory" },
                true,
              )
            }
          >
            <option value="selling">{tr("Selling only")}</option>
            <option value="inventory">{tr("Selling + inventory")}</option>
          </select>
        )}
      </td>
      <td>
        {u.pending && (
          <Button
            disabled={busy}
            onClick={() => update({ active: false, decision: "rejected" })}
          >
            {tr("Reject request")}
          </Button>
        )}
        {u.role === "CASHIER" && (
          <Button disabled={busy} onClick={() => update({ active: !u.active })}>
            {u.pending
              ? tr("Approve member")
              : u.active
                ? tr("Disable")
                : tr("Enable")}
          </Button>
        )}
      </td>
    </tr>
  );
}
