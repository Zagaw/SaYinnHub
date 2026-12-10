import React, { useEffect, useState } from "react";
import { t as tr } from "../i18n";
import { validQuantity } from "../features/products/quantity";
export function QuantityInput({ value, max, onChange }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return (
    <input
      className="quantity-input"
      type="number"
      inputMode="numeric"
      min="1"
      max={max}
      step="1"
      aria-label={tr("Quantity")}
      value={draft}
      onChange={(e) => {
        const next = e.target.value;
        setDraft(next);
        const n = Number(next);
        const valid = validQuantity(next, max);
        e.target.setCustomValidity(
          valid ? "" : tr("Enter a quantity within available stock."),
        );
        if (valid) onChange(n);
      }}
      onBlur={(e) => {
        setDraft(String(value));
        e.target.setCustomValidity("");
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
    />
  );
}
