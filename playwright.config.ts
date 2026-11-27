import { defineConfig, devices } from '@playwright/test';

/**
 * E2E configuration for the browser client.
 *
 * No secrets live here. `E2E_BASE_URL` may point at a local dev server or a
 * staging deployment; the default is the Vite dev server used by `apps/web`.
 * Tests stub every `/v1/*` response themselves, so they do not need a running
 * backend, provider credentials, or a real wallet.
 */
const baseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5173';
const parsedBase = new URL(baseURL);
const isLocalTarget = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(
  parsedBase.hostname.toLowerCase()
);
const port = parsedBase.port || '5173';

export default defineConfig({
  testDir: './tests/e2e',
  outputDir: './test-results/playwright',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 10_000,
    navigationTimeout: 20_000,
  },
  expect: { timeout: 10_000 },
  // `channel: "chromium"` uses the full browser binary in headless mode rather
  // than the separate headless shell; `playwright install chromium` provides it.
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], channel: 'chromium' },
    },
  ],
  // Start the web dev server only when the configured target is local. Set
  // E2E_NO_WEBSERVER=1 when a server is already managed externally. Reuse is
  // opt-in (E2E_REUSE_SERVER=1): a stale preview or unrelated static server on
  // the same port must never be mistaken for the app under test.
  webServer:
    isLocalTarget && !process.env.E2E_NO_WEBSERVER
      ? [
          {
            command: `pnpm --filter @gp/web exec vite --host ${parsedBase.hostname === 'localhost' ? '127.0.0.1' : parsedBase.hostname} --port ${port} --strictPort`,
            url: baseURL,
            reuseExistingServer: process.env.E2E_REUSE_SERVER === '1',
            timeout: 120_000,
          },
        ]
      : undefined,
});
