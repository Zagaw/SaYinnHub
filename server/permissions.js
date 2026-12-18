// Missing rows deliberately mean selling only, including for existing cashiers.
export const inventoryPermissionTable =
  "CREATE TABLE IF NOT EXISTS user_permissions (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, manage_inventory INTEGER NOT NULL DEFAULT 0 CHECK(manage_inventory IN (0,1)))";

export function inventoryUser(user) {
  const { manage_inventory, ...profile } = user;
  return {
    ...profile,
    canManageInventory: user.role === "OWNER" || Number(manage_inventory) === 1,
  };
}

export function requireInventory(req, res, next) {
  if (req.user.canManageInventory) return next();
  return res.status(403).json({
    error: {
      code: "INVENTORY_ACCESS_REQUIRED",
      message:
        "Inventory access required. Ask your shop owner to grant access from Team.",
    },
  });
}
