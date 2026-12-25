import type { Client, Row } from '@libsql/client';

export interface ShiftView {
  id: string;
  deviceId: string;
  openedBy: string;
  openedAt: string;
  openingCentavos: number;
  closedBy: string | null;
  closedAt: string | null;
  countedCentavos: number | null;
  note: string | null;
  cashSalesCentavos: number;
  cashReturnedCentavos: number;
  movements: { changeCentavos: number; reason: string; by: string; at: string }[];
  /** What should be in the drawer. */
  expectedCentavos: number;
  /** Counted minus expected: negative means cash is missing. */
  differenceCentavos: number | null;
}

const SELECT = `SELECT s.*, o.display_name AS opener, c.display_name AS closer
  FROM shifts s JOIN members o ON o.id = s.opened_by LEFT JOIN members c ON c.id = s.closed_by`;

/**
 * Expected cash is always worked out from the orders themselves, never stored. A sale made offline
 * during the shift and synced after closing therefore still lands in the right shift.
 */
async function view(db: Client, s: Row): Promise<ShiftView> {
  const window = [String(s.device_id), String(s.opened_at), s.closed_at == null ? '9999' : String(s.closed_at)];
  const [sales, returned, moves] = await Promise.all([
    db.execute({
      sql: `SELECT COALESCE(SUM(p.amount_centavos), 0) AS n FROM payments p JOIN orders o ON o.id = p.order_id
             WHERE p.method = 'cash' AND o.status = 'completed' AND o.device_id = ? AND o.created_at >= ? AND o.created_at < ?`,
      args: window,
    }),
    db.execute({
      sql: 'SELECT COALESCE(SUM(cash_centavos), 0) AS n FROM order_adjustments WHERE device_id = ? AND created_at >= ? AND created_at < ?',
      args: window,
    }),
    db.execute({
      sql: 'SELECT c.*, m.display_name FROM cash_movements c JOIN members m ON m.id = c.member_id WHERE c.shift_id = ? ORDER BY c.at',
      args: [String(s.id)],
    }),
  ]);
  const cashSales = Number(sales.rows[0]!.n);
  const cashReturned = Number(returned.rows[0]!.n);
  const movements = moves.rows.map((m) => ({ changeCentavos: Number(m.change_centavos), reason: String(m.reason), by: String(m.display_name), at: String(m.at) }));
  const expected = Number(s.opening_centavos) + cashSales - cashReturned + movements.reduce((n, m) => n + m.changeCentavos, 0);
  const counted = s.counted_centavos == null ? null : Number(s.counted_centavos);
  return {
    id: String(s.id),
    deviceId: String(s.device_id),
    openedBy: String(s.opener),
    openedAt: String(s.opened_at),
    openingCentavos: Number(s.opening_centavos),
    closedBy: s.closer == null ? null : String(s.closer),
    closedAt: s.closed_at == null ? null : String(s.closed_at),
    countedCentavos: counted,
    note: s.note == null ? null : String(s.note),
    cashSalesCentavos: cashSales,
    cashReturnedCentavos: cashReturned,
    movements,
    expectedCentavos: expected,
    differenceCentavos: counted == null ? null : counted - expected,
  };
}

export async function openShift(db: Client, deviceId: string): Promise<ShiftView | null> {
  const s = (await db.execute({ sql: `${SELECT} WHERE s.device_id = ? AND s.closed_at IS NULL`, args: [deviceId] })).rows[0];
  return s ? view(db, s) : null;
}

export async function getShift(db: Client, id: string): Promise<ShiftView | null> {
  const s = (await db.execute({ sql: `${SELECT} WHERE s.id = ?`, args: [id] })).rows[0];
  return s ? view(db, s) : null;
}

export async function recentShifts(db: Client, limit = 30): Promise<ShiftView[]> {
  const rs = await db.execute({ sql: `${SELECT} WHERE s.closed_at IS NOT NULL ORDER BY s.closed_at DESC LIMIT ?`, args: [limit] });
  return Promise.all(rs.rows.map((s) => view(db, s)));
}
