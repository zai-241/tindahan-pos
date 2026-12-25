# Phases 5 to 8: offline selling, stock and shifts, reports, going live

The original notes never said what Phase 6 was. The plans were already selling "Inventory and recipes"
and "Shifts and cash count", which didn't exist, so that is what it became.

## Selling without internet

- The app opens with no internet (a service worker keeps its files) and uses the last menu, settings
  and plan it saw. That copy is good for **7 days**; after that the device must connect once.
- A sale is written to the device's database before "Sale complete" shows. It gets a code such as
  `Offline 3F2A9`, which is part of its id, and its real number when it is sent.
- It is recorded at the time, price and tax rules the customer paid under. If the menu changed in the
  meantime, the order says so for a manager to check.
- Sending twice makes one order. If the connection dies while a sale is being saved, the same id is
  kept, so it is still one order.
- Anything the server refuses stays on the device with the reason. Only a manager can remove it.
- **Still needs internet:** signing in with a PIN, promo discounts (a manager's PIN), voids, refunds, the
  queue on a second screen, shifts and reports. Locking the register while offline warns first.
- Because prices come from the device for these sales, someone who tampers with a register could send a
  false price. The note on the order and the audit log are there for that.

## Stock, shifts, refunds

- Counts are whole numbers in small units (ml, g, pcs). A sale never stops because of a count, so it
  can go below zero until someone counts again. Voids put stock back; refunds don't.
- What should be in the drawer is always worked out from the orders, so a late offline sale lands in the
  right shift. A cashier counts before seeing the expected amount.
- Selling doesn't require an open shift.

## Reports

- Days are Philippine days. A void counts on the day of the sale, a refund on the day of the refund.
- VAT totals leave out voided orders but don't take off refunds. **Ask an accountant.**
- Someone who canceled can still download their records.

## Going live

- PIN locks are in the database now, so a restart doesn't clear them.
- Reminder emails go out 7 days and 1 day before a period ends, only if `SMTP_URL` is set.
- A canceled shop's data is **never deleted by itself**. After 90 days a platform admin can delete it by
  typing the shop's short name. Payments and the audit log stay.

## Not done or not verified

- Nothing has run against real Turso, Supabase, PayMongo, Render or a mail server.
- Not tried on a real Android tablet or a thermal printer. Browser tests ran in Edge on Windows.
- Multi-branch reports and loyalty aren't built. Plan cards no longer list them.
