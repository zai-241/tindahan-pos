# Phase 1 review

**Scope:** control database, tenant provisioning, routing layer, migration runner, design tokens and
base components, one seeded tenant. Stopped here for your review as the build prompt asks.

## What was built

**Backend (`apps/api`)**

- **Control DB** (`src/control/migrations.ts`): tenants, users, memberships, tenant database
  locations and schema versions, provisioning steps, plans, subscriptions, billing events
  (unique per provider event, so a replayed webhook is a no-op), devices, migration runs, platform
  audit log. It has no tables for sales, menus or customers.
- **Tenant DB** (`src/tenant/migrations/0001_init.ts`): settings, members, catalog (categories,
  items, variants, modifier groups, modifiers), orders, order lines (name, variant, modifiers and
  price snapshotted), discounts, payments, voids/refunds, audit log. No `tenant_id` anywhere.
  The schema itself enforces the money and immutability rules:
  - every `*_centavos` column rejects non-integers and negatives
  - GCash and Maya payments need a reference number
  - completed orders, their lines and payments can't be edited or deleted (triggers); only the queue
    status and sync time may change
  - voids and refunds need a reason and an approver, and can't be edited
  - the audit log is append-only
- **Provisioning** (`src/provisioning/provision.ts`): six recorded steps. Every step is
  idempotent, a retry resumes from the failed step, and two signups for the same slug share one
  run. The demo tenant provisions in about 0.4 s locally (budget 30 s).
- **Routing** (`src/routing/tenantRouter.ts`): token → user → memberships (control DB) → tenant →
  database location (control DB) → cached connection. A request can name a tenant
  (`X-Tenant-Id`) only if the user is a member, and the check happens before any database is
  opened. Read-only tenants can `GET` but not write. Tenants below the minimum supported schema
  get "being upgraded".
- **Migration runner** (`src/tenant/migrateAll.ts`): runs per tenant, one transaction per version,
  records each tenant's version, continues past failures, reports them, safe to re-run. During a
  rollout the code accepts tenants one version behind (`MIN_SUPPORTED_TENANT_SCHEMA`).
- **Auth**: verifies JWTs against a JWKS URL (Supabase or Clerk, later) or a dev HS256 secret. The
  token carries only the user.
- **Seeded tenant**: "Sample Milk Tea" with the prompt's menu, in centavos.

**Design (`apps/web`)**

- **Tokens** (`src/design/tokens.ts` → generated CSS): colors (light and dark), 8pt spacing, radii
  12/16/20, three shadow levels, blur levels (12/20/20, max 20), type scale with large tabular
  money sizes, motion (150–300 ms, iOS spring curve, press scale 0.97), touch sizes (48/88/64).
- **Components**: Button, Card (plus GroupedList, ListRow, ItemTile), Sheet (plus ConfirmSheet),
  GlassBar, SegmentedControl, NumberPad. I also added Toggle and Banner/StateView because the rules
  require switches and visible loading, empty, error, offline, pending-sync and read-only states.
- **Glass**: only on `.glass` chrome. It turns solid automatically when the OS asks for reduced
  transparency, when `backdrop-filter` is unsupported, when the in-app switch is off, or when
  a one-time frame check finds the device below about 50fps.
- **Design kit page**: every component in the layout the sell and checkout screens will use.

## Acceptance tests covered this phase

| # | Test | Result |
|---|---|---|
| 1 | Two signups → two databases, both in the control DB | ✅ automated |
| 2 | A's token asking for B → denied, B's DB never opened | ✅ automated. I also broke the check on purpose to confirm the test fails. |
| 3 | New migration → all tenants upgraded; broken tenant reported, rest succeed | ✅ automated (plus re-run and repair) |
| 11 | Contrast AA on every screen, including text over glass | ✅ for the design kit: 93 token-pair checks with glass composited over black, white, accent and danger, plus axe WCAG 2.1 AA in both themes with a sheet open. Later screens get the same checks. |
| 12 | 60fps on the low-end tablet with glass on | ⚠️ **Proxy only.** Desktop Chromium with the CPU throttled 4× held a 16.7 ms median and p95 (`perf-proxy.json`). Blur is mostly GPU work, so this needs a run on the real tablet once the sell screen exists. |
| 13 | Reduced transparency → all glass solid, still readable | ✅ automated (no blurred layers, fully opaque backgrounds) |
| 4–10, 14 | Orders, payments, VAT, offline, voids, devices, lapse, new-cashier timing | Later phases. Test #4's numbers (₱210.00, change ₱290.00) already work on the keypad demo, and the schema rejects a void without a reason. |

Test counts: API 20/20, web unit 96/96, browser 26/26 (plus the perf proxy).

## Design self-review

**Passes**

- Touch targets: every button, switch and segment is at least 48×48 (checked in the browser); item tiles are at least 88px.
- Total, tendered and change are the biggest text on the checkout pieces. They step down from 56 to 44px below 640px so nothing scrolls sideways at 320px (the 200% zoom check).
- Money is never drawn on glass. A test walks up from every money figure to the first painted background, and none is a glass surface. The floating cart's total sits on a solid button.
- At most 3 blurred layers with a sheet open (top bar, floating cart, sheet), each 20px or less.
- Destructive actions are red and go through ConfirmSheet. The void button stays disabled until a reason is typed.
- Keyboard: arrow keys work in segmented controls, and Escape closes a sheet and returns focus to what opened it.
- Reduced motion turns off transitions and the press scale, but color feedback stays.

**Compromises and why**

- **Accent is a deep teal, not iOS blue.** White text on iOS blue (#0A84FF) is about 3.6:1, below the 4.5:1 that button labels need.
- **Glass is more opaque than typical iOS glass** (86% light, 88% dark). At 78–80%, secondary text dropped to 3.8–4.4:1 when dark content scrolled under a light bar. This is the tint layer the prompt allows. The bars still blur, just less see-through.
- **Segmented controls are 56px tall** (iOS uses 32px) so each segment is a 48px target.
- **Accessible names now match the visible text** ("₱500", "00", "Classic Milk Tea ₱90.00 M") instead of spoken forms like "500 pesos". axe flagged the mismatch (WCAG 2.5.3, voice-control users say what they see).
- **The named design skills** (UI/UX Pro, Impeccable, iOS UI, Glassmorphism, Taste) are not installed here, so I followed the written rules in the prompt only.

Bugs the checks caught and I fixed: the 40px segments, the layout grid overflowing at 320px, focus not returning after a sheet closed, and a reduced-motion rule that turned every style change into a tiny transition.

## Decisions I need from you before Phase 2

1. **Tenant database host.** Both free tiers give about 100 databases ([Turso pricing](https://turso.tech/pricing): unlimited on paid plans; [Neon](https://neon.com/faqs/free-plan-limits-and-quotas): 100 projects, 20 GB total). I recommend **Turso**: the code already runs on libSQL, so production is a new provider class. Local dev uses SQLite files and needs no account.
2. **Tax defaults.** Every tenant is seeded with VAT **off** and, flagged unconfirmed, 12% VAT and a 20% Senior/PWD discount with VAT exemption. Phase 2's totals function depends on these. Please confirm them with an accountant or the BIR, or tell me to keep them as configurable placeholders.
3. **App name and accent.** "Tindahan POS" is a placeholder (`apps/web/src/config.ts`). The accent is "Lagoon" teal.

## Not done or not verified

- No real tablet measurement yet (see #12).
- The provisioning progress API exists (`GET /admin/tenants/:id/provisioning`), but its screen comes with signup in Phase 3.
- Turso/Neon provider, backups, cancellation and deletion, support-access consent and billing tables are designed into the control DB but not built. They belong to later phases.
- An authenticated request against the running server was blocked by a permission check in my session. The same routes are covered by the in-process API tests. The live server answers `/health` and returns 401 for `/api/catalog` without a token.
