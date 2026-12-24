# Phase 4 review

**Scope:** subscriptions. That covers plans and the trial, paying on PayMongo's hosted pages,
webhooks, one entitlement check for limits and features, the lapse policy and the super-admin
console. Everything runs against a built-in **fake provider** (a TEST MODE pay page on the API). No
real PayMongo call has been made yet; see "Not yet verified". Stopped here for your review. Phase 5
has not started.

## What was built

**Plans and the trial** (`apps/api/src/control/migrations.ts` v4, `apps/api/src/billing/`)

- These are the plans you confirmed, seeded into the control DB:

  | Plan | Monthly | Yearly | Registers | Staff | Items | Features |
  |---|---|---|---|---|---|---|
  | Starter | ₱499 | ₱4,990 | 1 | 3 | 200 | daily report |
  | Growth | ₱999 | ₱9,990 | 3 | 10 | unlimited | + full reports, CSV, inventory, shifts |
  | Pro | ₱1,999 | ₱19,990 | unlimited | unlimited | unlimited | + multi-branch, loyalty |

  Yearly is 10 months' price. Prices are the amounts charged, with no VAT line, as you asked, until
  you confirm your BIR status.
- The setup wizard has a 5th step, **Pick a plan to try**, with Growth preselected. The trial runs
  14 days on that plan, with no card. During the trial the owner can switch plans for free.
- Trial length and grace days are settings in the console (`platform_settings`), not hard-coded.

**Paying** (`apps/web/src/pages/manage/Billing.tsx`, `apps/api/src/billing/service.ts`, `paymongo.ts`)

- **Manage → Plan** is owner only. It shows the plan, the trial or paid-through date, usage against
  limits, a monthly/yearly plan picker with the exact price and dates, payment history, and cancel or
  undo.
- **Pay** opens PayMongo's hosted checkout (GCash, Maya, card, QR Ph). The app never sees card or
  wallet details. When the owner comes back, the page waits for the webhook. It shows "Payment
  received" only after the server marks the payment paid. The redirect alone proves nothing.
- **Pay with Maya and auto-renew** uses PayMongo Subscriptions, with Maya approving on its own page.
  GCash and cards pay one period at a time on the hosted checkout, because GCash has no recurring
  option and card auto-renew would put card fields on our page.
- Upgrading mid-period starts the new plan now. The unused value of the old plan becomes extra days,
  in whole days, rounded down, with integer centavos. The page shows the days and the peso amount
  they stand for before the owner pays.
- Downgrades and cancellation take effect at the end of the paid period. There are no refunds from
  the system.
- Paying early adds to the end of the paid time, so nothing is lost.

**Webhooks** (`apps/api/src/routes/billingApi.ts`, `provider.ts`)

- `POST /webhooks/paymongo` checks the signature before reading anything. A bad signature gets 400.
- Each event is stored once (`UNIQUE(provider, provider_event_id)`), so a repeat is a no-op. A
  payment moves from pending to paid only once, guarded in SQL. Per-business work runs one at a time.
- If the amount or currency doesn't match what we asked for, the payment is marked **mismatch** and
  logged, and the plan doesn't change.
- Unpaid checkouts expire after 24 hours.

**Entitlements** (`packages/core/src/entitlements.ts`)

- One function maps a plan to features and limits. The API uses it to refuse adding a register,
  staff member or menu item past the limit (402 `plan_limit`). The web app uses it for the same
  prompts.
- Over the limit after a downgrade or lapse, everything is kept. Adding more is blocked, and the
  Plan page says how many to remove, for example "4 staff members (plan allows 3)".

**Lapse policy** (`apps/api/src/billing/lifecycle.ts`, `routing/tenantRouter.ts`)

- When the trial or the paid period ends, the plan becomes **overdue** and a **7-day grace** starts.
  Everything works during grace, with a banner: "Payment overdue: selling stops on <date>".
- After grace the business becomes **read-only**. The API refuses sales (403 `read_only`). Orders,
  receipts, reprints and settings still open, and paying still works, because `/api/billing/*` stays
  open.
- A canceled plan becomes read-only at the end of its paid period. The DB is kept 90 days, and
  `read_only_until` is set. **Deleting the DB is not built** (Phase 7, and it will ask you first).
- Status is re-checked on each request (cached 60 s) and by a sweep every 10 minutes, so a lapse
  doesn't wait for someone to open the app.

**Banners** (`apps/web/src/components/PlanBanner.tsx`)

- Each banner is shown only when there is something to know:
  - The trial ends in 7 days or less.
  - The paid time ends in 7 days or less (manual pay).
  - Payment is overdue.
  - The plan is canceled and ending.
  - Selling is paused (read-only).
- The owner gets a button to the Plan page. Staff are told to ask the owner.

**Super-admin console** (`apps/web/src/pages/Platform.tsx`, `apps/api/src/routes/platformApi.ts`)

- At `/platform`, for an email sign-in that is in `platform_admins`. Everyone else gets 403.
- **Overview:** MRR (yearly counts as a twelfth), paying, on trial, overdue, read-only, canceled, and
  trial conversion (paid out of ended trials). Trial and grace settings are on this tab too.
- **Businesses:** every business with its plan, status, DB state and schema version (flagged when
  behind). A detail sheet holds:
  - A **health check**, which reads only the schema version, never shop data, and is audited.
  - **Extend trial by 7 days.**
  - Payments and recent activity.
- **Plans:** edit name, prices, limits, features, and whether the plan is offered. Edits are audited
  with before and after values. Price changes apply to each shop's next payment.
- `npm run admin:grant -- <email> [--revoke]` makes an admin. It is audited.

## Acceptance tests

| # | Test | Where | Result |
|---|---|---|---|
| 9 | Starter's 2nd register is blocked with an upgrade prompt | `apps/api/test/phase4.test.ts`, `e2e/phase3.spec.ts` | Pass (now on the real Starter plan; "See plan" opens Manage → Plan) |
| 10 | Past grace, selling is disabled; reports and export still work | `phase4.test.ts`, `e2e/phase4.spec.ts` | Pass. The API refuses a sale and Charge is off; orders still open; paying reopens selling. Reports and CSV export arrive in Phase 7, so "still work" is tested on what exists today: orders, receipts and settings. |
| 11 | AA contrast, including text on glass, on the new screens | `e2e/phase4.spec.ts` (axe WCAG 2.1 AA, light + dark, phone + tablet) | Pass |
| 13 | Reduced transparency | `e2e/phase4.spec.ts` | Pass: no blur left on the Plan page, the lapsed sell screen or the console |

Totals:

- Unit tests: core 28, API 100, web 120, all passing.
- Browser tests: 92 passed and 2 skipped. The skipped ones are the two CPU-throttled perf proxies,
  skipped as in earlier phases.

## Design self-review

Screenshots are in `docs/phase-4/screenshots/`: light and dark × phone and tablet, 10 screens each
(40 files), including the fake pay page.

- **Glass only on chrome:** the banner, plan cards, prices and console rows are solid. The money check
  (`moneyOnGlass`) runs on every new screen and finds nothing.
- **Contrast:** axe (WCAG 2.1 AA) is clean on the 36 app screens it checked. The fake pay page is a
  test stand-in for PayMongo and isn't checked. Status pills in the console use the normal text
  colour on a soft tint, never white on bright red.
- **Touch targets** are 48 px or more. There is no sideways scroll at 320 px (200% zoom) on the Plan
  page, the lapsed sell screen or the console.
- **States:** trial, paid, overdue, read-only, canceled-and-ending, over-limit, no plan (comped),
  loading and error each have their own wording.
- **Screen readers:**
  - Plan choices are a radio group.
  - Price and dates sit in a polite live region, so changing plan or period is announced.
  - Each wizard step moves focus to its heading.
  - Plan banners set `aria-live="off"` so they aren't re-read while moving between screens. The
    read-only banner keeps `role="alert"`, so it is announced when it first appears.
- **One thing I'd change with more time:** on the phone, the plan cards and the Pay button sit
  below the current-plan card, so the owner scrolls to pay. It is fine at this size, but a sticky Pay
  bar on the phone would be faster.

**Bugs found and fixed by the tests:**

1. "Checking your payment…" never finished in dev. React runs effects twice in dev mode, which
   cleared the poll timer, and a guard stopped it restarting. Fixed so the poll restarts cleanly.
2. Upgrade, cancel and resume deadlocked on the per-business lock (they re-entered it). The lock now
   has a locked variant.
3. The fake pay page sent owners back to the wrong port. It now uses the billing service's app URL.

## Decisions I made (tell me if any are wrong)

1. **Paying during the trial keeps the rest of the trial.** The paid month starts when the trial
   ends, so paying early loses nothing.
2. **Upgrading during the trial** is a free switch. An upgrade after paying needs a payment
   (`pay_to_upgrade`), with the credit days applied.
3. **Over the limit after a lapse or downgrade**, everything is kept and only adding is blocked. This
   includes re-activating an archived item or staff member.
4. **A business with no subscription** is unrestricted. That covers the Phase 1/2 seed shops and
   anything provisioned by the admin API with `planId: null`, which is how you'd comp a shop.
5. **Billing overrides a manual read-only.** If a business has a subscription, its billing state
   decides its access. Forcing read-only by hand only sticks for comped shops.
6. **Grace changes apply to everyone at once. Trial-length changes apply to new trials only.**
7. **A mismatched payment** (wrong amount or currency) changes nothing and is flagged for you to look
   at. The customer would need a refund in PayMongo's dashboard.
8. **Only the owner** sees Manage → Plan and can pay or cancel. Managers and cashiers see the banners
   and are told to ask the owner.

## Not done or not verified

**Not yet verified against real PayMongo.** These parts follow PayMongo's docs, but no test-mode
call has been made, because that needs your account and keys:

- The **webhook signature format.** The code accepts both `t=…,te=…,li=…` (HMAC-SHA256 of
  `timestamp.body`) and a bare hex HMAC. One real test event will show which one PayMongo sends.
- The **Subscriptions API response shapes.** That covers plan, customer, subscription, and attaching
  a Maya payment method with billing details only.
- That `payment_method_types` accepts exactly `gcash, paymaya, card, qrph` on your account.
- Which events PayMongo sends for a Maya renewal (`subscription.invoice.paid`), and their order.

**Not built:**

- **Email reminders 7 days and 1 day before the period ends.** Only the in-app banner exists. Email
  needs a sending service; I suggest building it with Phase 8, or say so and I'll add it sooner.
- Deleting a canceled business's DB after 90 days (Phase 7, and it will ask first).
- Invoices or official receipts for subscription payments. PayMongo emails its own receipt
  (`send_email_receipt`).
- Reports and CSV export (Phase 7). The `full_reports` and `csv_export` features exist in the
  entitlement check, ready for them.

## Commands

Run locally (Windows PowerShell):

```powershell
npm install
```

```powershell
npm run seed:dev
```

```powershell
npm run dev:api
```

```powershell
npm run dev:web
```

Then open http://localhost:5173. To see the console, sign in as `admin@example.test` and open
http://localhost:5173/platform.

Test:

```powershell
npm run typecheck
```

```powershell
npm test
```

```powershell
npm run e2e
```

Make someone a super-admin:

```powershell
npm run admin:grant -- someone@example.com
```

Try PayMongo test mode (staging only):

1. Create a PayMongo account in test mode.
2. Add the webhook endpoint `https://<api>/webhooks/paymongo` with the events listed in the README.
3. Set `BILLING_PROVIDER=paymongo`, `PAYMONGO_SECRET_KEY`, `PAYMONGO_WEBHOOK_SECRET`, `APP_URL` and
   `API_PUBLIC_URL` in the API's environment, never in code.
4. Pay with a test card.

The README section "Plans and billing (PayMongo)" has the details.

Deploy: still Phase 8. The API refuses to start in production with the fake provider or a non-https
`APP_URL`.
