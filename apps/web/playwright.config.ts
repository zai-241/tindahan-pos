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
const API = 'http://localhost:8788';
const WEB = 'http://localhost:5174';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  workers: 4,
  reporter: [['list']],
  use: { baseURL: WEB, trace: 'off' },
  webServer: [
    {
      command: 'npx tsx src/scripts/seedE2e.ts && npx tsx src/index.ts',
      cwd: '../api',
      url: `${API}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: 'test',
        PORT: '8788',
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
        API_PUBLIC_URL: API,
      },
    },
    {
      command: 'npx vite --port 5174',
      url: WEB,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { VITE_API_URL: API, VITE_AUTH_PROVIDER: 'dev' },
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
