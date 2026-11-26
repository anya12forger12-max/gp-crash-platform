import type { Page } from '@playwright/test';

/**
 * Shared E2E fixtures.
 *
 * Every REST response is stubbed. The browser is pointed at an unreachable
 * loopback port so the socket.io client cannot connect to a real gateway; the
 * route stubs still answer the REST calls. Tokens below are obviously fake and
 * are not credentials. No test places a bet, creates a payment, or moves money.
 */
export const API_ORIGIN = 'http://127.0.0.1:9';

export const DEMO_USER = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'demo_player',
  email: 'demo@example.test',
  phone: null,
  role: 'user',
  status: 'active',
  vipTier: 'Bronze',
  language: 'en',
  theme: 'dark',
  avatarUrl: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};

export const DEMO_TOKENS = {
  accessToken: 'e2e-access-token-not-a-secret',
  refreshToken: 'e2e-refresh-token-not-a-secret',
};

/** Fake E2E password. It is never sent to a real backend. */
export const DEMO_PASSWORD = 'e2e-only-password';

export const TOURNAMENT = {
  id: '22222222-2222-4222-8222-222222222222',
  code: 'demo-open-cup',
  name: 'Demo Open Cup',
  entryFee: '0.00000000',
  prizePool: '1000.00000000',
  maxEntries: 64,
  startsAt: '2026-12-01T10:00:00.000Z',
  endsAt: '2026-12-01T12:00:00.000Z',
  status: 'open',
  createdAt: '2026-11-01T00:00:00.000Z',
};

export function ok<T>(data: T) {
  return { request_id: 'e2e', success: true as const, data };
}

export function err(code: string, message: string) {
  return { error: { code, message } };
}

function json(body: unknown, status = 200) {
  return { status, contentType: 'application/json', body: JSON.stringify(body) };
}

/** Route used by the web client after `addInitScript` sets the stored API base. */
export async function stubApi(page: Page): Promise<void> {
  await page.addInitScript((origin) => {
    localStorage.setItem('gp.api.baseUrl', origin);
  }, API_ORIGIN);

  await page.route('**/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();

    if (path === '/v1/app/version') {
      return route.fulfill(json(ok({ updateAvailable: false, version: '0.1.0' })));
    }
    if (path === '/v1/auth/login' && method === 'POST') {
      return route.fulfill(json(ok({ user: DEMO_USER, tokens: DEMO_TOKENS })));
    }
    if (path === '/v1/auth/me') {
      return route.fulfill(json(ok({ user: DEMO_USER })));
    }
    if (path === '/v1/user/profile') {
      return route.fulfill(json(ok({ profile: DEMO_USER })));
    }
    if (path === '/v1/wallet/balance') {
      return route.fulfill(json(ok({ balance: '1000.00000000', currency: '₹' })));
    }
    if (path.startsWith('/v1/wallet/transactions')) {
      return route.fulfill(json(ok({ items: [], nextCursor: null })));
    }
    if (path.startsWith('/v1/history/bets')) {
      return route.fulfill(
        json(
          ok({
            items: [],
            total: 0,
            limit: 20,
            offset: 0,
            summary: { totalWagered: '0', totalPayout: '0', net: '0' },
          })
        )
      );
    }
    if (path === '/v1/vip/status') {
      return route.fulfill(
        json(
          ok({
            tier: { id: 1, name: 'Bronze', level: 1 },
            nextTier: { id: 2, name: 'Silver', level: 2 },
            totalWagered: '0',
            percentToNext: 0,
            wageredToNext: '1000',
            rakebackAccrued: '0',
            loyaltyCoins: '0',
          })
        )
      );
    }
    if (path === '/v1/games') {
      return route.fulfill(
        json(
          ok({
            items: [
              { code: 'crash', name: 'Crash', enabled: true },
              { code: 'roulette', name: 'Roulette', enabled: true },
              { code: 'blackjack', name: 'Blackjack', enabled: true },
            ],
          })
        )
      );
    }
    if (path === '/v1/games/crash/current') {
      return route.fulfill(
        json(
          ok({
            state: {
              roundId: 'e2e-round',
              game: 'crash',
              status: 'waiting',
              startedAt: null,
              serverSeedHash: 'e2e-seed-hash',
            },
          })
        )
      );
    }
    if (path === '/v1/games/crash/rounds') {
      return route.fulfill(json(ok({ items: [] })));
    }
    if (path === '/v1/tournaments') {
      return route.fulfill(json(ok({ items: [TOURNAMENT] })));
    }
    if (path === `/v1/tournaments/${TOURNAMENT.code}/standings`) {
      return route.fulfill(
        json(
          ok({
            tournament: TOURNAMENT.code,
            standings: [
              {
                userId: DEMO_USER.id,
                username: 'demo_player',
                winnings: '250.00000000',
                bestMultiplier: '2.50',
                rank: 1,
              },
            ],
          })
        )
      );
    }
    if (path === `/v1/tournaments/${TOURNAMENT.code}`) {
      return route.fulfill(json(ok({ tournament: TOURNAMENT })));
    }
    if (path.startsWith('/v1/admin/')) {
      return route.fulfill(json(err('FORBIDDEN', 'Admin access denied'), 403));
    }

    // Unknown routes fail loudly instead of silently reaching a real backend.
    return route.fulfill(json(err('E2E_STUB_MISSING', `No stub for ${method} ${path}`), 501));
  });
}

/** Sign in through the real login form using stubbed credentials. */
export async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email, phone or username').fill(DEMO_USER.username);
  await page.getByLabel(/^Password/).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/$/, { timeout: 10_000 });
}

/** Record all API requests initiated by the page, including fetch() in evaluate. */
export function watchRequests(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/v1/'))
      calls.push(`${request.method()} ${url.pathname}${url.search}`);
  });
  return calls;
}

/** Money-moving endpoints that demo-mode tests must never call. */
export function isMoneyMutation(call: string): boolean {
  if (!/^(POST|PATCH|PUT|DELETE) /.test(call)) return false;
  return (
    call.includes('/v1/payments/') ||
    call.includes('/bets') ||
    call.includes('/withdraw') ||
    call.includes('/enter') ||
    call.includes('/rakeback/claim')
  );
}
