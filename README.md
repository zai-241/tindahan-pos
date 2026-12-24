<div align="center">

# 🏪 Tindahan POS

**A cash register that fits in a sari-sari store and still does the math like an accountant.**

![Node 22+](https://img.shields.io/badge/Node-22+-339933?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Hono](https://img.shields.io/badge/API-Hono-E36002)
![React 18](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)
![Tailwind 4](https://img.shields.io/badge/Tailwind-4-06B6D4?logo=tailwindcss&logoColor=white)
![Status](https://img.shields.io/badge/status-phase%204%20of%208-orange)

<img src="docs/phase-2/screenshots/tablet-light-sell.png" alt="The sell screen on a tablet" width="720">

</div>

## 🧾 One sale, start to finish

```mermaid
flowchart LR
    A[👤 Cashier enters PIN] --> B[🧋 Tap items]
    B --> C[🏷️ Discounts and VAT]
    C --> D[💵 Take payment]
    D --> E[🧾 Receipt]
    D --> F[📺 Queue screen]
    D --> G[(Shop's own database)]
```

Every shop gets **its own database**, so one business can never read another's sales.

---

Subscription POS for small Philippine shops. One database per subscription.
Status: **Phase 4 of 8 done**: plans and a 14-day trial, paying through PayMongo's hosted pages
(test mode; a built-in fake provider for local work), webhooks, one entitlement check for limits and
features, the lapse policy (7-day grace, then read-only) and the super-admin console. Review notes:
[docs/phase-4/REVIEW.md](docs/phase-4/REVIEW.md) (earlier: [Phase 3](docs/phase-3/REVIEW.md),
[Phase 2](docs/phase-2/REVIEW.md), [Phase 1](docs/phase-1/REVIEW.md)).

## Layout

```
packages/core  The one totals function (money, discounts, VAT, payments, change) and the one entitlement
               check (plan → features + limits), shared by API and web.
apps/api       Node + TypeScript + Hono. Control DB, provisioning, tenant routing, migrations, orders,
               billing (plans, trial, PayMongo + fake provider, webhooks, lapse rules), platform API.
apps/web       React 18 + TypeScript + Vite + Tailwind 4. Sign-in, setup wizard, PIN sign-in, sell,
               checkout, receipt, queue, orders, Manage (menu, staff, registers, business, plan),
               and the super-admin console at /platform.
docs/          Phase reviews and screenshots.
```

## First run (Windows PowerShell)

Needs Node 22+ (built on Node 24).

```powershell
npm install
```

```powershell
Copy-Item apps/api/.env.example apps/api/.env
```

Then open `apps/api/.env` and set `AUTH_JWT_SECRET` and `ADMIN_API_KEY` to long random strings.
Leave `AUTH_JWKS_URL` empty for local dev: the API then sends sign-in codes to its own console
instead of by email.

```powershell
npm run seed:dev
```

Creates the "Sample Milk Tea" business (its own database under `apps/api/data/tenants/`) owned by
`owner@example.test`, and prints the owner's **PIN** (register sign-in, discounts and voids). Safe to
run again; it keeps the PIN unless you add `-- --reset-pin`. You can also skip this and sign up as a
new business with any email: the setup wizard creates it.

```powershell
npm run dev:api
```

```powershell
npm run dev:web
```

Open http://localhost:5173, enter `owner@example.test` (or any email to sign up a new business), and
type the 6-digit code that appears in the `dev:api` console. From there:

- **Manage → Staff**: add a cashier with a PIN.
- **Manage → Registers → Set up this device**: this browser becomes a register. Your email sign-in
  leaves it, and staff pick their name and type their PIN. **Lock** returns to the name screen.
  Remove the register under Manage → Registers (signed in as owner on another browser) to undo it.
- **Manage → Menu**: items, sizes and prices, option groups, categories, sold out.
- **Manage → Plan**: the trial, plans, paying. Locally the "payment page" is the fake provider's test
  page on the API (marked TEST MODE); no money moves and no PayMongo account is needed.

**Super-admin console**: sign in as `admin@example.test` (made a platform admin by `seed:dev`) and
open http://localhost:5173/platform. To make another email an admin (it must have signed in once):

```powershell
npm run admin:grant -- someone@example.com
```

The console shows the numbers, every business (search, and filter by status), every shop's payments
(filter by status, including failed Maya renewals) and the plans. An admin who also owns a shop gets
an **Admin** link in the shop's menu; nobody else sees it.

Add `--revoke` to take it away. Every grant and revoke is written to the control audit log.

The queue for a second screen is at http://localhost:5173/queue, and the design kit is at
http://localhost:5173/design.

## Tests

```powershell
npm test
```

Core (28): acceptance #4–#6, Senior/PWD, rounding, payments, 2,000 random orders, entitlements. API
(103): acceptance #1–#3, #9 and #10, sign-up, registers, PIN sign-in and lockouts, roles, menu edits,
settings, orders, approvals, voids, queue, Turso provider, billing rules (trial, grace, upgrade credit,
downgrade, MRR), PayMongo signature checks and request shapes, webhook idempotency, super-admin
access. Web (123): contrast audit, tokens, peso and percent inputs, billing display helpers.

```powershell
npx playwright install chromium
```

```powershell
npm run e2e
```

Starts its own API on :8788 with a throwaway `apps/api/data-e2e` folder and the web app on :5174
(your dev data is never touched). It runs acceptance #4, #5, #8, #9 and #10, the sign-up wizard (with the plan step), paying on the
fake provider's test page, the super-admin console, a new
cashier signing in on a register and selling test #4, menu edits, removing a register, the queue,
offline and read-only states, and axe WCAG 2.1 AA on every screen in light and dark. It also checks the
glass budget, that no money is drawn on glass, touch targets, 320px reflow and keyboard use, on phone
and tablet. Screenshots go to `docs/phase-2/`, `docs/phase-3/` and `docs/phase-4/screenshots/`.

```powershell
npm run typecheck
```

## Useful commands

| Command | What it does |
|---|---|
| `npm run migrate:tenants` | Apply the latest tenant schema to every tenant DB; prints per-tenant results, exits 1 if any failed. |
| `npm run admin:grant -- <email> [--revoke]` | Make an email a super-admin (or remove it). Audited. |
| `npm run tokens -w apps/web` | Regenerate `tokens.generated.css` after editing `apps/web/src/design/tokens.ts`. |

## Using Turso for tenant databases

Local dev needs none of this. For staging or production, with the Turso CLI:

```powershell
turso group create tenants
```

```powershell
turso group tokens create tenants
```

```powershell
turso auth api-tokens mint pos-api
```

Put the results in the API's environment (never in code or the database): `TENANT_DB_PROVIDER=turso`,
`TURSO_ORG`, `TURSO_GROUP=tenants`, `TURSO_DB_AUTH_TOKEN` (the group token) and `TURSO_API_TOKEN`.
For the control database on Turso too, set `CONTROL_DB_URL` and `CONTROL_DB_AUTH_TOKEN`. Production
also needs `APPROVAL_TOKEN_SECRET` and `DEVICE_TOKEN_SECRET` (32+ characters each, different).

## Email sign-in with Supabase (staging or production)

Local dev needs none of this. In a Supabase project: Authentication → Providers → Email on; edit
the "Magic Link" email template so it shows `{{ .Token }}` (the 6-digit code). Then:

- API environment: `AUTH_JWKS_URL=https://<project-ref>.supabase.co/auth/v1/.well-known/jwks.json`,
  `AUTH_ISSUER=https://<project-ref>.supabase.co/auth/v1`, `AUTH_AUDIENCE=authenticated`.
- Web build (`apps/web/.env.local`, see `apps/web/.env.example`): `VITE_AUTH_PROVIDER=supabase`,
  `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (the anon key is public by design).

Not yet tried against a real Supabase project; see the Phase 3 review.

## Plans and billing (PayMongo)

Local dev and tests use the built-in fake provider (`BILLING_PROVIDER=fake`, the default). To try
real PayMongo **test mode** on staging:

1. Create your own PayMongo account and switch the dashboard to **Test mode**. Copy the test secret
   key (`sk_test_...`).
2. Under Developers → Webhooks, add an endpoint `https://<your-api>/webhooks/paymongo` with these
   events: `checkout_session.payment.paid`, `subscription.activated`, `subscription.updated`,
   `subscription.past_due`, `subscription.unpaid`, `subscription.invoice.paid`,
   `subscription.invoice.payment_failed`. Copy its signing secret.
3. In the API's environment (never in code or git): `BILLING_PROVIDER=paymongo`,
   `PAYMONGO_SECRET_KEY=sk_test_...`, `PAYMONGO_WEBHOOK_SECRET=...`, `APP_URL=https://<your-web>`,
   `API_PUBLIC_URL=https://<your-api>`.
4. Pay for a plan from Manage → Plan with a PayMongo test card or test e-wallet, and watch the
   webhook land in the API log. **Check the review's "Not yet verified" list first.**

The app never sees card or wallet details: owners pay on PayMongo's own pages, and only a signed
webhook can mark a payment paid. Prices are the amounts charged; there is no VAT line on invoices.

- Owner: `GET /api/billing`, `GET /api/billing/status` (any role), `GET /api/billing/quote`,
  `POST /api/billing/checkout`, `POST|DELETE /api/billing/auto-renew` (Maya),
  `POST /api/billing/change-plan`, `/cancel`, `/resume`, `GET /api/billing/payments/:id`.
  These stay open while a business is read-only, so it can always pay.
- `POST /webhooks/paymongo` (or `/webhooks/fake`): signed events only; repeats are ignored.
- Super-admin (email sign-in + platform admin): `/platform/overview`, `/platform/tenants`,
  `/platform/tenants/:id`, `POST /platform/tenants/:id/health-check`, `POST /platform/tenants/:id/extend-trial`,
  `GET /platform/payments?status=&before=` (every shop, 50 at a time), `GET /platform/plans`,
  `PUT /platform/plans/:id`, `PUT /platform/settings`.

## Admin API (key-based, for scripts)

All need header `x-admin-key: <ADMIN_API_KEY>`.

- `GET /admin/tenants`: every tenant with database location, state and schema version
- `POST /admin/tenants`: provision a tenant (`slug`, `businessName`, `businessType`, `owner`); retry-safe
- `GET /admin/tenants/:id/provisioning`: step-by-step progress for the signup screen
- `POST /admin/migrations/run`: migrate every tenant; returns 207 with the report if any failed

## Account and register API

- `POST /dev-auth/code`, `POST /dev-auth/verify`: dev-only email codes (off in production and
  whenever `AUTH_JWKS_URL` is set)
- `GET /account`: your businesses; `POST /account/businesses`: the setup wizard (one per account,
  safe to retry); `GET /account/provisioning`: setup progress
- `GET /device` (register token): business name and who can sign in; `POST /device/login`: name +
  PIN → a 12-hour staff session on that register

## Tenant API

All need `Authorization: Bearer <token>` (an owner/manager email sign-in or a staff PIN session).
The tenant is resolved on the server, never from the request.

- `GET /api/me`, `GET /api/settings`, `GET /api/catalog`
- `PUT /api/orders/:id`: save a completed sale under the device's own order id (safe to retry)
- `GET /api/orders` (today, Manila time), `GET /api/orders/:id`
- `POST /api/orders/:id/queue`: `preparing` / `ready` / `completed`
- `POST /api/approvals`: manager PIN → 5-minute approval for one action on one order
- `POST /api/orders/:id/void`: reason + approval
- Manage (manager or owner unless noted): `/api/members` (staff), `/api/devices` (registers; adding
  one needs an email sign-in and respects the plan limit), `/api/catalog/manage`, `/api/catalog/...`
  (items, categories, option groups; sold-out is open to every role), `/api/settings/business|receipt|tax`
  (owner)

## Deploying

Not yet: Phase 8. Billing in production also needs `BILLING_PROVIDER=paymongo` and an https
`APP_URL`; the API refuses to start with the fake provider when `NODE_ENV=production`.

Phase 8 covers deploy instructions (Render or Fly.io for the API, Turso for databases).
