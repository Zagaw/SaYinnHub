export function validQuantity(value, available) {
  const quantity = Number(value);
  return (
    String(value).trim() !== "" &&
    Number.isSafeInteger(quantity) &&
    quantity >= 1 &&
    quantity <= available
  );
}
