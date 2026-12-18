# Provider-managed customer onboarding

Only provider administrators can create new customer Owner accounts or shops. Public registration is for Members and still requires the shop owner's approval. Signed-in users can continue requesting membership of another shop. Owners continue creating cashiers and managing permissions in Team.

## Set up your provider login once

Use Node 24 and the project's existing server-side `.env` database/TLS settings. From the project directory, run:

```powershell
npm.cmd run provider:admin
```

The command asks for your administrator name, username, email, phone, password and password confirmation. Password input is hidden. It creates a separate provider account and does not turn an existing customer account into an administrator. There is no default administrator password and no public administrator-signup API.

Restart the updated backend and open the website's normal Login screen. Sign in with **shop code `provider`**, the administrator username and the password you chose. Your private provider dashboard opens automatically. Keep the database connection string and this setup command on the trusted operator machine; neither belongs in the frontend.

Use **Change password** in the provider dashboard to rotate your administrator password. Other provider sessions are signed out and the action is audited.

## Create a customer and first shop

1. Select **New customer and shop** in the provider dashboard.
2. Enter the owner's name, username, email, phone and shop name.
3. Select **Create customer and shop**.
4. Hand over the website URL, generated sign-in shop code, username and temporary password securely. The password is shown only in that creation response and the open handover panel; it is not kept in the directory, audit log or browser storage.
5. The owner signs in and replaces the temporary password before accessing any business APIs. Other sessions issued using that temporary password are revoked when it changes.

Provider onboarding does not send email or messages automatically. The owner manages their own products, cashiers and staff permissions after activation.

## Add a shop to an existing customer

Select **Additional customer shop**, choose the customer and enter the new shop name. The owner retains their existing username, password and original sign-in shop code, and can switch to the new shop through the shop selector. A provider does not automatically become a member of the customer's shop.

## Existing data and deployment

Existing customer accounts, memberships, passwords and shop data are preserved. Existing accounts do not require password activation. Existing shops are added to the provider directory when an administrator first opens it. Additive provider/security tables and immutable audit triggers are initialized by the backend; no SQLite re-import or manual Supabase SQL is needed.

Deploy the updated backend and frontend together. The normal website has no Owner signup or Create a shop action; backend checks also block those public/customer provisioning routes. Provider permissions are checked against the database on each request, separately from a shop's OWNER/CASHIER role.

The provider dashboard manages onboarding and directory information. It does not grant a provider access to a customer's inventory, sales or POS session.

## Validation

`npm test` uses isolated SQLite databases and temporary files. `npm run test:postgres` uses only disposable generated schemas. Neither test command provisions real customer shops.
