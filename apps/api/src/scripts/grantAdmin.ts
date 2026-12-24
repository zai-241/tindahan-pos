// Make an account a platform admin (the super-admin console at /platform), or take it away.
// The person must have signed in once so their account exists.
// Usage: npm run admin:grant -- someone@example.com
//        npm run admin:grant -- someone@example.com --revoke
import { ControlRepo, now, openControlDb } from '../control/controlDb.js';
import { loadEnv } from '../env.js';

const env = loadEnv();
const email = process.argv.slice(2).find((a) => !a.startsWith('--'))?.trim().toLowerCase();
const revoke = process.argv.includes('--revoke');
if (!email) {
  console.error('Usage: npm run admin:grant -- someone@example.com [--revoke]');
  process.exit(1);
}

const control = new ControlRepo(await openControlDb(env.DATA_DIR, { url: env.CONTROL_DB_URL, authToken: env.CONTROL_DB_AUTH_TOKEN }));
const users = (await control.db.execute({ sql: 'SELECT id FROM users WHERE lower(email) = ?', args: [email] })).rows;
if (users.length !== 1) {
  console.error(users.length ? `More than one account uses ${email}; nothing changed.` : `No account with ${email} yet. Ask them to sign in once, then run this again.`);
  control.db.close();
  process.exit(1);
}
const userId = String(users[0]!.id);
if (revoke) {
  await control.db.execute({ sql: 'DELETE FROM platform_admins WHERE user_id = ?', args: [userId] });
  await control.audit('cli', 'platform_admin_revoked', null, { userId });
  console.log(`${email} is no longer a platform admin.`);
} else {
  await control.db.execute({ sql: "INSERT OR IGNORE INTO platform_admins (user_id, granted_by, granted_at) VALUES (?, 'cli', ?)", args: [userId, now()] });
  await control.audit('cli', 'platform_admin_granted', null, { userId });
  console.log(`${email} is now a platform admin. They open /platform after signing in.`);
}
control.db.close();
