import { test } from "node:test";
import assert from "node:assert/strict";
import { validQuantity } from "../client/src/features/products/quantity.js";
test("manual quantities accept whole units within stock and reject invalid or oversized input", () => {
  for (const value of [
    "",
    " ",
    "abc",
    "-1",
    "0",
    "1.5",
    "11",
    "Infinity",
    "9007199254740992",
  ])
    assert.equal(validQuantity(value, 10), false, value);
  for (const value of ["1", "5", "10"])
    assert.equal(validQuantity(value, 10), true, value);
  assert.equal(validQuantity("1", 0), false);
});
