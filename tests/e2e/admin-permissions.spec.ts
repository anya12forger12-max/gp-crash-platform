import { expect, test } from '@playwright/test';
import { DEMO_TOKENS, API_ORIGIN, signIn, stubApi, watchRequests } from './fixtures.js';

test('a normal player is denied admin APIs and admin UI routes', async ({ page }) => {
  await stubApi(page);
  const calls = watchRequests(page);
  await signIn(page);

  const probe = await page.evaluate(
    async ({ origin, token }) => {
      const response = await fetch(`${origin}/v1/admin/config`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const body = (await response.json()) as { error?: { code?: string } };
      return { status: response.status, code: body.error?.code };
    },
    { origin: API_ORIGIN, token: DEMO_TOKENS.accessToken }
  );

  expect(probe.status).toBe(403);
  expect(probe.code).toBe('FORBIDDEN');

  // Unknown player routes fall through to the authenticated game lobby, not an admin shell.
  await page.goto('/admin/config');
  await expect(page).toHaveURL(/\/lobby$/);
  await expect(page.getByText('Total balance')).toBeVisible();

  // The only admin call is the deliberate probe above.
  expect(calls.filter((call) => call.includes('/v1/admin/'))).toHaveLength(1);
});

const adminBase = process.env.E2E_ADMIN_BASE_URL;

test.describe('admin dashboard role gate', () => {
  test.skip(!adminBase, 'Set E2E_ADMIN_BASE_URL to run the admin-dashboard gate test');

  test.use({ baseURL: adminBase ?? 'http://127.0.0.1:5174' });

  test('a low-privilege role cannot open a superadmin route', async ({ page }) => {
    await page.route('**/v1/admin/**', (route) =>
      route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Not allowed' } }),
      })
    );
    await page.route('**/v1/admin/auth/login', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          request_id: 'e2e',
          success: true,
          data: {
            token: 'e2e-admin-token-not-a-secret',
            admin: { id: 'e2e-support', email: 'support@example.test', role: 'support' },
          },
        }),
      })
    );

    await page.goto('/login');
    await page.getByLabel('Email').fill('support@example.test');
    await page.getByLabel(/^Password/).fill('e2e-only-password');
    await page.getByLabel(/6-digit TOTP/).fill('123456');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/$/);

    await expect(page.getByRole('link', { name: 'Config' })).toHaveCount(0);
    // The admin session is intentionally in-memory only. A full page.goto
    // would clear the Redux role before the gate runs and exercise the
    // unauthenticated redirect instead of the role check under test.
    await page.evaluate(() => {
      window.history.pushState({}, '', '/config');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page).toHaveURL(/\/$/);
  });
});
