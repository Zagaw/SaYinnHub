import React, { useState } from "react";
import { api } from "../../api";
import { t as tr, LanguageSwitcher } from "../../i18n";
import { Brand, Button, Field } from "../../components/ui";
import { validatePersonal } from "./validation";

export function FirstPasswordChange({ done, logout }) {
  const [busy, B] = useState(false),
    [error, E] = useState("");
  async function submit(e) {
    e.preventDefault();
    B(true);
    E("");
    try {
      const d = Object.fromEntries(new FormData(e.currentTarget));
      validatePersonal(d, { password: true });
      if (d.password !== d.confirmPassword)
        throw new Error("Passwords must match.");
      await api("/profile/password", d, "PUT");
      await done();
    } catch (e) {
      E(e.message);
    } finally {
      B(false);
    }
  }
  return (
    <main className="provider-shell password-activation">
      <header>
        <Brand />
        <LanguageSwitcher />
      </header>
      <section className="panel activation-panel">
        <h1>{tr("Set your own password")}</h1>
        <p>
          {tr(
            "Your provider created this account. Replace your temporary password before opening your shop.",
          )}
        </p>
        <form onSubmit={submit}>
          <Field
            label={tr("Temporary password")}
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
          {error && (
            <p className="form-error" role="alert">
              {tr(error)}
            </p>
          )}
          <Button kind="primary" disabled={busy}>
            {tr(busy ? "Please wait…" : "Save password and continue")}
          </Button>
        </form>
        <Button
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
      </section>
    </main>
  );
}
