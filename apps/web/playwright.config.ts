import { defineConfig, devices } from '@playwright/test';

/**
 * Browser checks on two devices:
 *  - phone: 375×812 portrait, touch
 *  - tablet: 1280×800 landscape, touch (a typical low-end Android counter tablet)
 *
 * They run against their own servers: an API on :8788 with a fresh `data-e2e` folder
 * (wiped and re-seeded every run, never your dev data) and the web app on :5174.
 * The secret below is a test value used only by these throwaway servers.
 */
export const E2E_SECRET = 'e2e-only-secret-not-used-anywhere-else-0123456789';
export const E2E_PIN = '2580';
/** The email code the throwaway e2e API accepts (test value; the API refuses this outside NODE_ENV=test). */
export const E2E_EMAIL_CODE = '246810';
export const E2E_DEVICE_SECRET = 'e2e-device-secret-not-used-anywhere-else-987654';
// Set these when another program already uses the usual ports.
const API_PORT = process.env.E2E_API_PORT || '8788';
const WEB_PORT = process.env.E2E_WEB_PORT || '5174';
export const E2E_API = `http://localhost:${API_PORT}`;
const WEB = `http://localhost:${WEB_PORT}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  workers: 4,
  reporter: [['list']],
  // Tests that stand in for the API need every request to reach them, so only the offline test
  // turns the service worker on. E2E_BROWSER picks an installed browser, e.g. msedge or chrome.
  use: { baseURL: WEB, trace: 'off', serviceWorkers: 'block', channel: process.env.E2E_BROWSER || undefined },
  webServer: [
    {
      command: 'npx tsx src/scripts/seedE2e.ts && npx tsx src/index.ts',
      cwd: '../api',
      url: `${E2E_API}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: 'test',
        PORT: API_PORT,
        DATA_DIR: './data-e2e',
        TENANT_DB_PROVIDER: 'local',
        AUTH_JWT_SECRET: E2E_SECRET,
        AUTH_JWKS_URL: '',
        APPROVAL_TOKEN_SECRET: E2E_SECRET,
        ADMIN_API_KEY: 'e2e-admin-key-not-a-real-secret',
        CONTROL_DB_URL: '',
        E2E_MANAGER_PIN: E2E_PIN,
        DEVICE_TOKEN_SECRET: E2E_DEVICE_SECRET,
        DEV_AUTH_FIXED_CODE: E2E_EMAIL_CODE,
        // Billing runs on the built-in fake provider: its pay page lives on this API, no real money.
        BILLING_PROVIDER: 'fake',
        BILLING_FAKE_WEBHOOK_SECRET: 'e2e-fake-webhook-secret-not-real',
        APP_URL: WEB,
        API_PUBLIC_URL: E2E_API,
      },
    },
    {
      // The built app, not the dev server: this is what shops run, service worker included.
      command: `npx vite build --outDir dist-e2e --emptyOutDir && npx vite preview --outDir dist-e2e --port ${WEB_PORT} --strictPort`,
      url: WEB,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { VITE_API_URL: E2E_API, VITE_AUTH_PROVIDER: 'dev' },
    },
  ],
  projects: [
    {
      name: 'phone',
      use: { ...devices['Desktop Chrome'], viewport: { width: 375, height: 812 }, hasTouch: true, deviceScaleFactor: 2 },
    },
    {
      name: 'tablet',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, hasTouch: true, deviceScaleFactor: 1 },
    },
  ],
});
