import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { sendReminders, smtpSender } from './billing/reminders.js';
import { ControlRepo, openControlDb } from './control/controlDb.js';
import { createProvider } from './db/provider.js';
import { loadEnv } from './env.js';
import { createTokenVerifier } from './routing/auth.js';

const env = loadEnv();
const control = new ControlRepo(await openControlDb(env.DATA_DIR, { url: env.CONTROL_DB_URL, authToken: env.CONTROL_DB_AUTH_TOKEN }));
const provider = await createProvider(env);
const { app, connections, billing } = createApp({ env, control, provider, verifier: createTokenVerifier(env) });

// Trials and paid periods end on the clock, not only when someone opens the app.
const sendMail = env.SMTP_URL ? await smtpSender(env.SMTP_URL, env.EMAIL_FROM!) : null;
const sweep = async () => {
  try {
    await billing.sweep();
    if (sendMail) await sendReminders(control, sendMail, env.APP_URL);
  } catch (e) {
    console.error('[billing] sweep failed', e);
  }
};
const sweepTimer = env.BILLING_SWEEP_SECONDS > 0 ? setInterval(sweep, env.BILLING_SWEEP_SECONDS * 1000) : null;
void sweep();
console.log(`Billing: ${billing.provider.kind}${billing.provider.kind === 'fake' ? ' (test payments only)' : ''}`);

const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  console.log(`API listening on http://localhost:${info.port} (tenant DBs: ${provider.kind})`);
});

const shutdown = () => {
  if (sweepTimer) clearInterval(sweepTimer);
  connections.closeAll();
  control.db.close();
  server.close(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
