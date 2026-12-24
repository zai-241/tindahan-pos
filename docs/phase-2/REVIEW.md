# Phase 2 review

**Scope:** sell screen, totals function with tests, checkout, receipts, order queue. You also chose
Turso for tenant databases, so the Turso provider is in this phase too. Stopped here for your review.

## What was built

**Turso tenant databases** (`apps/api/src/db/tursoProvider.ts`)

- Each tenant gets its own database named `t-<tenant id>`, created through the Turso Platform API in
  one group. Retrying is safe: if the database already exists (Turso answers 409), the provider looks
  it up instead of failing.
- The control database stores only the database hostname. Both tokens (Platform API and group) stay
  in environment variables. The control database itself can also live on Turso (`CONTROL_DB_URL`).
- A hostname that isn't one of your org's `t-<uuid>` databases is refused, so a tampered control-DB
  row can't point a tenant at another server.
- Switch with `TENANT_DB_PROVIDER=turso`. The server refuses to start if any of the four Turso
  settings is missing. Local dev still uses SQLite files and needs no account.
- **Tested against a fake Turso API, not a real account.** I don't have your Turso org or tokens.

**The one totals function** (`packages/core/src/totals.ts`, shared by the API and the screens)

- Covers line totals, add-ons, promo % or ₱, Senior/PWD, VAT (inclusive or exclusive), payments,
  split payment, change, and what's still owed.
- Integer centavos only. Floats, negatives and bad quantities throw.
- The server recomputes every order from its own catalog prices. If the device's total differs, the
  sale is refused ("Prices changed") and nothing is saved.
- 22 tests: acceptance #4, #5 and #6, the Senior/PWD cases, rounding, payment problems, and 2,000
  random orders checking that every figure is a whole number of centavos and the parts add up.

**Orders API** (`apps/api/src/tenant/orders.ts`, `src/routes/tenantApi.ts`)

- `PUT /api/orders/:id` uses the device's own order id, so sending the same order twice returns the
  first one instead of making a duplicate. Phase 5's offline sync builds on this.
- One transaction writes the order, its lines (name, size, options and price snapshotted), the
  discount, the payments and an audit entry.
- Required choices are enforced (a drink needs a sugar and an ice level), as are sold-out items and
  options that no longer exist.
- Order numbers restart each Manila business day and stay unique even when two sales save at once.
- **Manager approval:** `POST /api/approvals` checks the PIN on the server (scrypt hash). It returns a
  5-minute approval that only works for that one action on that one order in that one business. The
  PIN is never stored on the device.
- PIN guessing: after 5 wrong PINs, that business's approvals lock for 5 minutes. Right and wrong
  attempts are both logged.
- **Void:** needs a reason and a manager approval. It adds a record and never edits the order. Two
  taps can't void twice. Net sales leave voided orders out (`salesSummary`, tested).

**Screens** (`apps/web/src/pages/`)

- **Sell:**
  - Category chips and item tiles (≥ 88 px).
  - An item sheet with size, sugar and ice (single choice), add-ons (switches with prices) and
    quantity. Defaults are preselected.
  - Tablet keeps the order on a solid side panel. Phone uses a floating cart bar that opens the order
    in a sheet.
  - The order survives a reload or crash (local storage).
  - The most common order (item → Add → Charge) takes 3 taps.
- **Checkout:**
  - Total, cash tendered and change are the biggest text.
  - Pay by cash (keypad with Exact/₱100/₱200/₱500/₱1000), GCash, Maya, or Split (cash part plus the
    rest by e-wallet). E-wallets need a reference number.
  - Discount sheet: promo % or ₱ (manager PIN), or Senior/PWD (ID number, pick that customer's items).
- **Receipt:** on screen and printed at 58 mm or 80 mm through the browser print dialog. It always
  ends with "THIS IS NOT AN OFFICIAL RECEIPT". It shows the VAT breakdown when VAT-registered, and the
  ID number with a signature line for Senior/PWD. Reprint from Orders.
- **Queue:** Preparing → Ready for pickup → Picked up, with undo. Refreshes every 3 s. Open `/queue` on
  a second screen signed in to the same business.
- **Orders:** today's orders. Tap one for its receipt, reprint, or void.
- **States:** offline banner (the order is kept, but Complete sale waits for the connection),
  read-only banner (selling off), and loading, empty and error views.
- **Developer sign-in:** paste the token `npm run seed:dev` prints. Real email login and cashier PINs
  are Phase 3.

## Acceptance tests

| # | Test | Result |
|---|---|---|
| 4 | 2 × Classic M + Pearls → ₱210.00; ₱500 → ₱290.00 | ✅ totals unit test, API test, and browser test (phone and tablet) through to the receipt |
| 5 | ₱350.00, manager-approved 10% → ₱315.00; ₱200 cash + ₱115 GCash with reference | ✅ same three levels. Missing approval, wrong PIN, an approval meant for another order and a missing reference are all refused. |
| 6 | VAT-inclusive ₱112.00 → VATable ₱100.00, VAT ₱12.00 | ✅ totals and API (the tenant's own tax settings switched to VAT-registered) |
| 8 | Void → manager PIN, original kept, net sales exclude it | ✅ API and browser |
| 11 | AA contrast on every screen, including over glass | ✅ axe WCAG 2.1 AA on sell, item sheet, cart sheet, checkout, PIN sheet, receipt, queue, orders and void confirm. Each runs in light and dark, on phone and tablet. |
| 12 | 60 fps on the low-end tablet with glass on | ⚠️ **Proxy only.** On the real sell screen (CPU throttled 4×, sheet opening and closing over glass): median 16.7 ms, p95 33.4 ms, 15 of 170 frames over 33 ms. Those slow frames come while the sheet opens. This still needs your real tablet. |
| 13 | Reduced transparency → all glass solid | ✅ sell screen with a sheet open: zero blurred layers |
| 1–3 | Phase 1 | ✅ still passing |

Test counts: core 22, API 38 (13 new order tests, 5 Turso), web unit 96, and browser 58 passed with
2 skipped (the speed proxies run only on tablet). Typecheck is clean.

## Design self-review

**Passes**

- No price, total or change sits on glass. The browser checks this on sell, the item sheet, the cart
  sheet and checkout.
- At most 3 blurred layers, each ≤ 20 px, even in the worst case (top bar, floating cart, item sheet).
- Every control is at least 48 × 48 on every new screen, and item tiles are at least 88 px tall.
- Nothing scrolls sideways at 320 px (200% zoom) on sell, the item sheet, checkout or the receipt.
- Escape closes a sheet and returns focus to the item that opened it.
- Void is red, needs a typed reason, then a PIN. Removing a cart line uses the red trash style.
  Removing a cart line asks no confirmation, because nothing is recorded yet.
- State is never shown by color alone: Offline, Read-only and Voided are written out.

**Bugs the browser checks caught, now fixed**

- A wrong manager PIN signed the cashier out. The API answered 401, which the app treats as an expired
  sign-in; it now answers 403.
- On the phone, cart lines and the total sat directly on the sheet's glass. They are now on a solid
  card.
- Tapping a second item within a quarter second of adding the first closed the new sheet.

**Compromises**

- The receipt is always black on white, even in dark mode, because it is paper.
- Printing goes through the browser's print dialog at 58/80 mm. **I haven't tested it on a real
  thermal printer.** Direct Bluetooth/USB printing needs a native wrapper or a print bridge, and fits
  with the PWA work in Phase 8.
- The queue refreshes every 3 seconds instead of pushing changes live. That is simpler and good enough
  for one shop. Live updates can come later if needed.

## Money decisions (confirmed by you after this review)

You asked me to check before assuming anything about money or tax. These are all in one place
(`packages/core/src/totals.ts`) and easy to change:

1. **Rounding:** to the nearest centavo, halves up.
2. **One discount per order:** a promo or Senior/PWD, not both.
3. **Senior/PWD:**
   - VAT-registered: remove the VAT first, then take 20% off the VAT-free price. ₱112.00 → ₱80.00.
   - Non-VAT: 20% off the menu price.
   - Only the lines you pick for that customer are discounted.
   - Requires the ID number, but no manager PIN.
   - **All of this needs your accountant or BIR to confirm.**
4. **Every promo (% or ₱) needs a manager PIN.** The prompt says "discount override". If you want
   small promos without a PIN, tell me the limit.
5. **E-wallets can't be overpaid:** no change from GCash/Maya, only from cash.
6. **An approved promo stays approved if items are added afterwards.** The approval is tied to the
   order, not to its exact contents.
7. **Order numbers restart at #1 every day** (Manila time).

Still open from Phase 1: the tax defaults (VAT off, 12%, 20% Senior/PWD, flagged unconfirmed).

## Not done or not verified

- No run against a real Turso account (see above).
- No real-tablet frame measurement and no real thermal printer test.
- Refunds (partial) aren't built. Only full voids. The table supports both. I'd add refunds with
  reports in Phase 7 unless you want them sooner.
- Selling offline isn't possible yet (Phase 5). The cart is kept, but completing the sale waits for
  the connection.
- Cashier PIN switching, roles, catalog editing and device registration belong to Phase 3. For now the
  signed-in owner is the cashier, and a random per-browser id stands in for the device.
- The 5-wrong-PINs lock lives in memory, so it resets when the API restarts, and each server keeps its
  own count. That is fine for one server. Phase 8 revisits it.
