export function canAccessPage(page, user) {
  if (page === "Provider") return user.isProviderAdmin === true;
  if (user.role === "PROVIDER") return false;
  if (user.role === "OWNER")
    return [
      "Overview",
      "Point of sale",
      "Sales",
      "Products",
      "Inventory",
      "Categories",
      "Reports",
      "AI Assistant",
      "Team",
      "Activity",
      "Settings",
      "User Guide",
      "Profile",
      "Customers",
    ].includes(page);
  if (["Products", "Inventory", "Categories"].includes(page))
    return user.canManageInventory === true;
  return [
    "Point of sale",
    "Sales",
    "Profile",
    "Customers",
    "User Guide",
    "AI Assistant",
  ].includes(page);
}

export function workspacePage(page, user) {
  if (!canAccessPage(page, user))
    return user.role === "OWNER" ? "Overview" : "Point of sale";
  return page === "Inventory" ? "Products" : page;
}
