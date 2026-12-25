import type { ControlRepo } from '../control/controlDb.js';
import { DAY_MS } from './lifecycle.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}
export type SendMail = (mail: Mail) => Promise<void>;

/** Sends through any SMTP service. The address, user and password all live in SMTP_URL. */
export async function smtpSender(url: string, from: string): Promise<SendMail> {
  const { createTransport } = await import('nodemailer');
  const transport = createTransport(url);
  return async (mail) => void (await transport.sendMail({ from, ...mail }));
}

/**
 * Emails the owner 7 days and 1 day before a trial or a paid period ends. Each reminder goes out once
 * per period, even with several servers: whoever stores the row first is the one that sends it.
 * Nobody is reminded about a plan that renews by itself or was already canceled.
 */
export async function sendReminders(control: ControlRepo, send: SendMail, appUrl: string, now = new Date()): Promise<number> {
  const rs = await control.db.execute({
    sql: `SELECT s.id, s.status, t.business_name, u.email, CASE s.status WHEN 'trialing' THEN s.trial_ends_at ELSE s.current_period_end END AS ends_at
            FROM subscriptions s
            JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active'
            JOIN tenant_members m ON m.tenant_id = t.id AND m.role = 'owner'
            JOIN users u ON u.id = m.user_id AND u.email IS NOT NULL
           WHERE s.status IN ('trialing','active') AND s.renewal = 'manual' AND s.cancel_at_period_end = 0
             AND ends_at > ? AND ends_at <= ?`,
    args: [now.toISOString(), new Date(now.getTime() + 7 * DAY_MS).toISOString()],
  });
  let sent = 0;
  for (const r of rs.rows) {
    const endsAt = String(r.ends_at);
    const days = Date.parse(endsAt) - now.getTime() <= DAY_MS ? 1 : 7;
    const key = [String(r.id), endsAt, days, String(r.email)];
    const mine = await control.db.execute({
      sql: 'INSERT OR IGNORE INTO billing_reminders (subscription_id, ends_at, days, email, sent_at) VALUES (?, ?, ?, ?, ?)',
      args: [...key, now.toISOString()],
    });
    if (!mine.rowsAffected) continue;
    const date = new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'long' }).format(new Date(endsAt));
    const what = r.status === 'trialing' ? 'free trial' : 'paid time';
    try {
      await send({
        to: String(r.email),
        subject: `Your ${what} ends on ${date}`,
        text: `Hi,\n\nThe ${what} for ${String(r.business_name)} ends on ${date}.\n\nTo keep selling without a break, pay here:\n${appUrl.replace(/\/$/, '')}/manage/billing\n\nPaying early loses nothing: the new period starts when this one ends. If you do nothing, everything keeps working for a few more days, and your records are never deleted without notice.\n`,
      });
      sent++;
    } catch (e) {
      // Not sent, so let the next round try again
      await control.db.execute({ sql: 'DELETE FROM billing_reminders WHERE subscription_id = ? AND ends_at = ? AND days = ? AND email = ?', args: key });
      console.error('[billing] reminder failed', e instanceof Error ? e.message : e);
    }
  }
  return sent;
}
