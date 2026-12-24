# Phase 3 review

**Scope:** sign-up and the setup wizard, staff roles and PIN sign-in, menu management, and register
(device) set-up. Your seven money rules from the Phase 2 review are now marked confirmed in the code.
Stopped here for your review.

## What was built

**Sign-up and the setup wizard** (`apps/web/src/pages/Welcome.tsx`, `Onboarding.tsx`, `apps/api/src/routes/accountApi.ts`)

- Sign in with an email and a 6-digit code. In dev the API prints the code in its console. In
  production the app uses Supabase Auth email codes instead. The dev codes are switched off when
  `NODE_ENV=production` or a Supabase key URL is set. They allow 5 tries, last 10 minutes, and work
  once.
- The wizard has 4 steps:
  - Business name and type.
  - Your name and a 4–6 digit owner PIN. Easy PINs like 1111 or 1234 are refused on the screen and on
    the server.
  - Two tax questions: VAT-registered, and whether prices include VAT.
  - Sample menu or an empty one.
- **Create my business** builds the business and its own database while a progress list shows each
  step. In tests this takes about 0.9 s.
- A sign-up interrupted part-way (closed tab, lost signal) picks up the same business when the
  owner signs in again.
- **Bug found and fixed during testing:** one sign-up through the wizard created *two* businesses,
  each with its own database. The screen sent the request twice, and the server let two requests
  that arrived together both through. Both sides are fixed:
  - The screen sends the request once.
  - The control database now allows only one self-serve business per account (control migration 3).
    A second request gets "already being set up" and waits for the first.
  - An API test fires three sign-ups at once and checks that exactly one business exists.
- Businesses an admin creates aren't counted against that limit, so one person can still own
  several shops that way.

**Registers and PIN sign-in** (`PinLogin.tsx`, `Registers.tsx`, `apps/api/src/routes/deviceApi.ts`)

- An owner or manager signed in by email chooses **Manage → Registers → Set up this device**. That
  browser becomes a register: the email sign-in leaves it, and it shows "Who's selling?" with staff
  names.
- Staff tap their name and type their PIN. They get a 12-hour session tied to that register and
  that business. **Lock** goes back to the name screen.
- Wrong PINs lock that person out on that register. The lockout starts at 5 minutes and doubles
  each time, up to 1 hour. Every sign-in and failure is audited.
- Removing a register signs it out at its next tap. Turning a staff member off signs them out
  everywhere.
- A register can only save orders it started itself.
- Plan limit (acceptance #9): adding a register past the plan's limit is refused with "Your Starter
  plan allows 1 register. Upgrade to add another." The screen shows this prompt and a link to the
  plan card. The limit comes from the plan's `limits_json` in the control database. **No real plans
  exist yet**: the test uses a made-up "Starter, 1 register" plan, and businesses with no
  subscription have no limit until Phase 4.

**Roles** (`apps/api/src/routing/tenantRouter.ts`, `manageApi.ts`)

| | Cashier | Manager | Owner |
|---|---|---|---|
| Sell, queue, orders, reprint, mark sold out | ✓ | ✓ | ✓ |
| Approve discounts and voids with their PIN | | ✓ | ✓ |
| Edit the menu, add cashiers, set up registers | | ✓ | ✓ |
| Add managers, business, receipt and tax settings | | | ✓ |

- The server checks every rule. The screens only hide what you can't use.
- A manager can't change another manager.
- Nobody can turn themselves off.
- Changing your own PIN needs your current one.
- Staff names must be unique, so the name screen is never ambiguous.

**Menu management** (`MenuManager.tsx`)

- Items:
  - Name and category.
  - One price or several sizes. Prices are typed like `90` or `90.50` and stored as centavos, never
    floats.
  - Which option groups apply.
  - Sold out.
- Option groups: pick one or pick any (with an optional limit), required or not, options with extra
  prices and a default.
- Categories: rename and reorder. A category can't be archived while it still has items.
- Nothing is deleted. Archived items, groups and categories can be restored.
- Old receipts keep the names and prices they were sold at. A test changes a price and checks that
  an earlier order is unchanged. A test also checks that a register still showing the old price is
  refused with "Prices changed".

**Business settings** (owner, `BusinessSettings.tsx`)

- Business name, address and TIN.
- Receipt header, footer and paper width. "THIS IS NOT AN OFFICIAL RECEIPT" can't be removed.
- Tax: before saving, the owner sees a worked example of what a ₱112.00 item comes to, including
  with Senior/PWD.
- A Plan card shows the register limit.
- Every change is audited with the old and new values.

## Acceptance tests

| # | Test | Status |
|---|---|---|
| 1 | Two sign-ups → two databases, both in the control DB | ✓ Now through the real sign-up route as well as the admin route (API tests) |
| 2 | A's token can't read B's orders | ✓ Still passing. Register and staff tokens are also tied to one business, and a staff token can't be used on another register |
| 3 | Migration upgrades every tenant; a broken one is reported | ✓ Now covers tenant schema v2 (archiving option groups) |
| 4–6, 8 | Phase 2 money and void tests | ✓ All still pass (API and browser) |
| 9 | A Starter tenant's 2nd register is blocked with an upgrade prompt | ✓ API (402) and browser, **with a made-up test plan**. Real plans come in Phase 4 |
| 11 | WCAG AA on every screen | ✓ axe finds nothing on all 21 new screens and sheets, light and dark, phone and tablet |
| 13 | Reduced transparency | Not re-tested on the new screens. They use solid surfaces, and their only glass is the same header and sheet styling the Phase 2 test covers |
| 14 | New cashier completes #4 in under 20 s | **Proxy only.** A script did it as a brand-new cashier, from tapping their name through the PIN to the receipt, in about 1 s and 13–14 taps. The real test needs a person and a stopwatch |
| 7, 10, 12 | Offline sync, lapsed plan, 60 fps on the tablet | Later phases (7, 10) or needs your tablet (12) |

Counts: core 22, API 63, web unit 115. Browser: 18 new, 76 passing in total across phone and tablet, plus 2 tablet-only layout checks that are skipped on the phone, as in Phase 2. Every new
screen is in `docs/phase-3/screenshots/` (84 images).

## Design self-review

What holds:

- Glass stays on chrome only. The browser tests confirm no price is drawn on glass in the item
  editor or the menu list, and there are at most 3 blurred layers with an editor sheet open.
- Every button and switch is at least 48 × 48 px. Nothing scrolls sideways at 320 px (200% zoom),
  checked on the sign-in, menu, editors, staff, business, registers and PIN screens.
- The wizard moves focus to each step's heading, so screen readers hear where they are. The choice
  cards work with arrow keys.
- Destructive actions all ask first and say what happens. This covers archiving an item, group or
  category, turning staff off, and removing a register.
- Money inputs never use floats. Mistakes show under the field in words ("Enter a price like 90 or
  90.50").

Fixed during this phase:

- At 320 px the new 4-item tab bar plus Sign out pushed the page 61 px sideways. The phone tab bar
  now uses smaller labels.
- In dark mode the PIN keypad digits had no visible edge. They now have a border.

Worth a look from you:

- **Tablet PIN screen:** the business name sits left of the centred keypad card. It reads fine but
  isn't aligned. A small polish item for Phase 8.
- **Phone item editor:** "Add a size" sits under the sticky Save bar until you scroll. That's
  normal sheet behaviour, but some owners may miss it.
- The **cashier's Manage tab** shows only the menu with sold-out switches. That's on purpose, so
  cashiers can mark things sold out without asking.

## Decisions I made (tell me if any are wrong)

- **One business per sign-up account.** Owners with several shops get them through an admin for
  now. Self-serve multi-shop accounts could come with billing.
- **Registers stay signed in until removed.** Staff sessions last 12 hours. There's no auto-lock
  when idle yet.
- **Adding a register needs an email sign-in.** Without it, a staff PIN alone could add registers.
- **Easy PINs are refused for everyone.** This means repeated digits or straight runs like 1234.

## Not done or not verified

- **Supabase not tried for real.** The production email sign-in is wired to Supabase's documented
  endpoints, but I have no project to test it against. The README lists the setup, including the
  email template change.
- **Plans and prices are your call (Phase 4).** How many registers each plan allows, trial length,
  and prices are billing decisions I won't assume.
- **Tax defaults still unconfirmed.** 12% VAT, and 20% Senior/PWD with VAT removed first, are
  placeholders. The wizard and the Business screen both say to check them with an accountant or the
  BIR.
- Not built yet:
  - Manager email invites (managers get a PIN; owners can give them an email sign-in later).
  - Pairing codes for adding a register without signing in on it.
  - Auto-lock on idle.
- The PIN lockout counter lives in memory, so restarting the API resets it. That's fine for one API
  process. It needs a shared store when there's more than one (Phase 8).
- Acceptance #14 needs a real person on the real tablet.

## Commands

Set up (first time, or after pulling this phase). Control migration 3 runs when the API starts.

```powershell
npm install
```

```powershell
npm run seed:dev
```

Run:

```powershell
npm run dev:api
```

```powershell
npm run dev:web
```

Open http://localhost:5173, sign in as `owner@example.test` (or any email to try the wizard). The
6-digit code prints in the `dev:api` window.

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

Deploy: not yet (Phase 8). New production settings this phase: `DEVICE_TOKEN_SECRET` (32+
characters, different from `APPROVAL_TOKEN_SECRET`) and the Supabase settings in the README.
