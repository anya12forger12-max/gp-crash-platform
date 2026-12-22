# Play-money audit

Goal: the app must be a **FREE play-money game** -- no real money may enter,
leave, or be exchanged for anything of value.

Audit target: `gp-crash-platform` main at `fb8c8307` (2026-12-19), plus the
runtime configuration in `/home/anya/gp-launch-audit-runtime.sh`. Read-only
audit: this document is the only file written.

Legend for the checklist: every item is a surface that has to be removed,
disabled, or explicitly kept-but-disconnected before the app is play-money only.

---

## 1. Deposits (real money in)

- [ ] `services/payment/src/app.ts:314` -- `POST /v1/payments/deposit/crypto`: creates a crypto deposit (address + QR) for a player.
- [ ] `services/payment/src/app.ts:393` -- `POST /v1/payments/deposit/fiat`: creates a fiat deposit with a provider checkout redirect (`https://pay.<provider>.example/checkout/...` at :430).
- [ ] `services/payment/src/app.ts:648` -- `POST /v1/payments/webhook/crypto`: provider callback that confirms a deposit and credits the wallet.
- [ ] `services/payment/src/app.ts:777` -- `POST /v1/payments/webhook/fiat`: fiat provider callback that confirms a deposit.
- [ ] `services/payment/src/payment.ts:189` -- deposit address matching; a provider-reported address mismatch must refuse the credit.
- [ ] `services/payment/src/env.ts:24` -- `CRYPTO_WEBHOOK_SECRET` (HMAC secret for the crypto deposit webhook).
- [ ] `services/payment/src/env.ts:25` -- `FIAT_WEBHOOK_SECRET` (HMAC secret for the fiat deposit webhook).
- [ ] `services/payment/src/env.ts:17` -- `CRYPTO_CONFIRMATIONS` (block depth before a deposit credits).
- [ ] `.env.example:31` -- `CRYPTO_WEBHOOK_SECRET` placeholder.
- [ ] `.env.example:32` -- `FIAT_WEBHOOK_SECRET` placeholder.
- [ ] `services/payment/migrations/001_payment.cjs:7` -- `payment.payments` table (`direction = deposit | withdrawal`, `currency`, `amount NUMERIC(20,8)`, `tx_hash`, `confirmations`).
- [ ] `services/payment/migrations/001_payment.cjs:38` -- `payment.crypto_addresses` table (per-user derived deposit addresses per coin/network).
- [ ] `services/payment/migrations/001_payment.cjs:55` -- `payment.webhook_events` table (provider callback dedupe).
- [ ] `apps/web/src/app/router.tsx:140` -- `/wallet/deposit/crypto` route.
- [ ] `apps/web/src/app/router.tsx:141` -- `/wallet/deposit/fiat` route.
- [ ] `apps/web/src/features/wallet/payments-screens.tsx:73` -- `CryptoDepositScreen` (address, QR, coin/network).
- [ ] `apps/web/src/features/wallet/payments-screens.tsx:139` -- `FiatDepositScreen` (UPI / bank provider list).
- [ ] `apps/web/src/features/wallet/wallet-screen.tsx` -- Wallet screen with "Deposit" entry points.
- [ ] `apps/web/src/features/lobby/home-screen.tsx:147` -- "Add demo credits" button, which opens the crypto deposit screen.
- [ ] `apps/web/src/api/client.ts` -- client calls for deposit/withdraw/payment status (`endpoints` payment surface).
- [ ] `services/api-gateway/src/app.ts:176` -- `payments: "PAYMENT_URL"` gateway route prefix; `/v1/payments/*` is reachable by players.
- [ ] `services/api-gateway/src/app.ts:106` -- `/v1/payments/webhook/crypto` is an anonymous public path (HMAC-authenticated instead).
- [ ] `services/api-gateway/src/app.ts:107` -- `/v1/payments/webhook/fiat` is an anonymous public path.
- [ ] `infra/docker-compose.stack.yml` -- `payment` service (port 3006) and `CRYPTO_PROVIDER_BASE_URL` / `FIAT_PROVIDER_BASE_URL` wiring.

## 2. Withdrawals (real money out)

- [ ] `services/payment/src/app.ts:440` -- `POST /v1/payments/withdraw`: creates a withdrawal (crypto or fiat destination).
- [ ] `services/payment/src/app.ts:619` -- `GET /v1/payments/:id`: payment status for the owning player.
- [ ] `services/payment/src/app.ts:638` -- `GET /v1/payments`: the player's payment list.
- [ ] `services/payment/src/app.ts:860` -- `POST /internal/payments/:id/review`: internal approve/reject that drives the withdrawal state machine.
- [ ] `services/payment/src/risk.ts:4` -- withdrawal risk scoring (turnover ratio at :56, amount versus balance at :65); score decides hold/approve.
- [ ] `services/payment/src/env.ts:22` -- `WITHDRAW_REVIEW_THRESHOLD` (withdrawals at or above this need operator approval; default `1000`).
- [ ] `services/admin-risk/src/app.ts:312` -- `GET /v1/admin/withdrawals`: operator queue (roles finance/superadmin).
- [ ] `services/admin-risk/src/app.ts:322` -- `POST /v1/admin/withdrawals/:id/approve`: dual-control approval with step-up TOTP; finance capped at 5000, superadmin above.
- [ ] `services/admin-risk/src/app.ts:358` -- `POST /v1/admin/withdrawals/:id/reject`.
- [ ] `services/admin-risk/src/app.ts:40` -- `FINANCE_WITHDRAWAL_LIMIT = 5000` authority split.
- [ ] `apps/admin/src/pages/pages.tsx:431` -- `WithdrawalsPage` (approve/reject UI with step-up prompt).
- [ ] `apps/admin/src/pages/pages.tsx:345` -- Overview stats "Withdrawals today" / "Pending withdrawals".
- [ ] `apps/web/src/app/router.tsx:142` -- `/wallet/withdraw` route.
- [ ] `apps/web/src/app/router.tsx:143` -- `/payments/:id` payment-status route.
- [ ] `apps/web/src/features/wallet/payments-screens.tsx:227` -- `WithdrawScreen` (method, amount, destination).
- [ ] `apps/web/src/features/wallet/wallet-screen.tsx:102` -- "Withdraw your winnings" copy and Withdraw button.
- [ ] `services/payment/migrations/001_payment.cjs:7` -- withdrawal rows live in the same `payment.payments` table (`direction = withdrawal`, `destination jsonb`, `reviewed_by`).
- [ ] `services/wallet/src/movement.ts` -- wallet debit used to fund a withdrawal.
- [ ] `services/wallet/src/ledger.ts` -- double-entry ledger that backs every balance the withdrawal spends.

## 3. Payment providers

- [ ] `services/payment/src/payment.ts:115` -- the closed list of fiat checkout providers the player app may offer (open redirect guard).
- [ ] `services/payment/src/payment.ts:58` -- HMAC-SHA256 provider webhook signature check.
- [ ] `services/payment/src/payment.ts:130` -- `canonicalNetwork` mapping (BTC/ETH/TRX->TRC20/SOL).
- [ ] `.env.example:71` -- `CRYPTO_PROVIDER_API_KEY` (unset by default).
- [ ] `.env.example:72` -- `CRYPTO_PROVIDER_WEBHOOK_SECRET`.
- [ ] `.env.example:73` -- `CRYPTO_PROVIDER_BASE_URL=http://localhost:4010`.
- [ ] `.env.example:74` -- `FIAT_PROVIDER_API_KEY`.
- [ ] `.env.example:75` -- `FIAT_PROVIDER_WEBHOOK_SECRET`.
- [ ] `.env.example:76` -- `FIAT_PROVIDER_BASE_URL=http://localhost:4011`.
- [ ] `infra/docker-compose.stack.yml` -- `CRYPTO_PROVIDER_BASE_URL` / `FIAT_PROVIDER_BASE_URL` placeholders (`*.localhost`).
- [ ] `/home/anya/gp-launch-audit-runtime.sh` -- passes `PAYOUT_API_URL` / `PAYOUT_API_TOKEN` from the environment; **no service on main declares either key**, so they are silently ignored (zod strips unknown keys) -- dead configuration that must not be mistaken for a working payout provider.
- [ ] `apps/web/src/features/wallet/payments-screens.tsx:139` -- fiat provider choices shown to players (UPI, Bank).

## 4. Wallets, ledgers and currencies

- [ ] `services/wallet/migrations/001_wallet.cjs:8` -- `wallet.wallets.currency` defaults to **`INR`** (real currency).
- [ ] `services/wallet/migrations/001_wallet.cjs:4` -- `wallet.wallets` table (`balance NUMERIC(20,8)`).
- [ ] `services/wallet/migrations/001_wallet.cjs:15` -- `wallet.wallet_transactions` table (money movements).
- [ ] `services/wallet/migrations/002_double_entry.cjs:22` -- `wallet.ledger_accounts` (`currency` default `COIN` at :29).
- [ ] `services/wallet/migrations/002_double_entry.cjs:50` -- `wallet.journal_entries`.
- [ ] `services/wallet/migrations/002_double_entry.cjs:67` -- `wallet.journal_lines`.
- [ ] `services/wallet/migrations/006_currency_coin.cjs:28` -- documents the split: `INR` remains the **fiat payment** currency on `payments`, `COIN` is the play currency.
- [ ] `services/wallet/src/repo.ts:142` -- the wallet row's currency drove ledger account currency; an `INR` wallet made balances unreadable.
- [ ] `services/payment/migrations/001_payment.cjs:13` -- `payment.payments.currency` (real fiat, e.g. INR).
- [ ] `packages/ui/src/money.tsx:9` -- the shared `Money` display component used for every balance and payout.
- [ ] `apps/web/src/app/store.ts:170` -- the client's display currency is the rupee sign `"₹"`.
- [ ] `apps/web/src/components/app-shell.tsx:391` -- header balance renders with that currency.
- [ ] `apps/web/src/features/crash/components/top-wins.tsx` -- top-wins feed of payouts.

## 5. Payouts and credits

- [ ] `services/game/migrations/20261219000000_instant_payouts.cjs` -- durable instant-payout intent (`amount`, `multiplier`, `idempotency_key`, FK to `game.bets`).
- [ ] `services/game/src/repo.ts:1341` -- writes `instant_payouts` before crediting; `:1351` reads by bet; `:1367` deletes on settle.
- [ ] `services/game/src/wallet.ts` -- game -> wallet credit/debit client for stakes and payouts.
- [ ] `services/game/src/app.ts` -- crash/instant cashout and settlement paths that pay winnings.
- [ ] `services/wallet/src/movement.ts` -- the only balance mutation path (credit/debit with idempotency).
- [ ] `services/wallet/src/app.ts` -- `/internal/wallet/credit`, `/internal/wallet/debit`, `/internal/wallet/credit-bonus`.
- [ ] `services/rewards/src/env.ts:26` -- `MONETARY_REWARDS_ENABLED` (defaults off; when on, rewards become wallet credit).
- [ ] `services/rewards/src/app.ts` -- reward claim that can pay a monetary reward.
- [ ] `services/promotions/src/app.ts` -- promotion claim (bonus credit) rail.
- [ ] `services/promotions/migrations/001_promotions.cjs` -- `promotion_claims` rows record bonus amounts owed.
- [ ] `services/referral/src/batch.ts` -- referral commission wallet credits (`creditReferrerAttempt`).
- [ ] `services/referral/src/app.ts` -- `/v1/referral/claim` pays commissions.
- [ ] `services/vip/src/app.ts` -- VIP rakeback claim (wallet credit).
- [ ] `services/tournaments/src/mechanics.ts` -- prize payout and entry-fee debits.
- [ ] `services/realtime/src/realtime.ts` -- socket cash-out that settles a bet and emits the payout.
- [ ] `services/responsible-gaming/src/decision.ts` -- limits/age gate applied to every deposit, withdraw and play action.

## 6. Age-verification vendor integration

- [ ] **None exists.** There is no vendor adapter, SDK, API client or credential for an age-verification or identity provider anywhere in the tree; `docs/TODO_HUMAN.md` B4 lists the external check as not implemented.
- [ ] `services/responsible-gaming/src/app.ts:403` -- `POST /v1/player/age-verification`: player declares a date of birth; the service stores only an age band and records `pending` (never `verified`).
- [ ] `services/responsible-gaming/src/app.ts:442` -- `POST /v1/internal/attestation`: service-token write of a check outcome; this is the seam a vendor callback would use.
- [ ] `services/responsible-gaming/src/app.ts:458` -- `GET /v1/internal/attestation/:userId`: service-token read for the operator console.
- [ ] `services/responsible-gaming/src/decision.ts:130` -- the `AGE_UNVERIFIED` gate: play/money actions refused until `ageStatus = verified`.
- [ ] `services/responsible-gaming/src/env.ts:42` -- `REQUIRE_AGE_ATTESTATION` (defaults true).
- [ ] `services/responsible-gaming/src/repo.ts:17` -- attestation statuses `unverified | pending | verified | rejected`.
- [ ] `services/responsible-gaming/migrations/001_responsible_gaming.cjs` -- `responsible_gaming.attestations` table (`age_status`, `age_band`, `kyc_status`, `kyc_reference`).
- [ ] `apps/web/src/features/responsible-gaming/responsible-gaming-screen.tsx:309` -- date-of-birth declaration UI.
- [ ] `docs/legal/age-verification-child-protection-policy.md` -- published age-verification policy (vendor pending).
- [ ] `docs/TODO_HUMAN.md` B4 -- age-verification provider is a human-gated blocker.

## 7. Operator verification and KYC flows

- [ ] `services/admin-risk/src/app.ts:464` -- `GET /v1/admin/users/:id/attestation` (roles support/risk/superadmin; audited).
- [ ] `services/admin-risk/src/app.ts:474` -- `POST /v1/admin/users/:id/attestation` (roles risk/superadmin; step-up TOTP; audit with before/after).
- [ ] `services/admin-risk/src/app.ts:424` -- `PATCH /v1/admin/users/:id/status` (suspend/activate; KYC-adjacent account control).
- [ ] `services/admin-risk/src/app.ts:445` -- `POST /v1/admin/users/:id/logout-all`.
- [ ] `services/admin-risk/src/seed.ts` -- seeds the superadmin from `SEED_ADMIN_*` plus the operator-supplied TOTP secret.
- [ ] `services/admin-risk/src/app.ts:228` -- `POST /v1/admin/auth/login` (password + TOTP; admin JWT bound to IP/User-Agent).
- [ ] `apps/admin/src/pages/pages.tsx:585` -- `UsersPage` with the age/KYC attestation panel.
- [ ] `packages/shared-types/src/api.ts:43` -- registration requires the explicit 18+ `ageConfirmed: true` declaration (not identity evidence).
- [ ] `services/api-gateway/src/app.ts` -- operator integration auth class under `/v1/operator/*` (API key + HMAC, separate from player bearer).
- [ ] `services/admin-risk/src/operator.ts` -- operator launch/outbox bridge.
- [ ] `services/api-gateway/src/env.ts:65` -- `OPERATOR_API_KEY`.
- [ ] `services/api-gateway/src/env.ts:66` -- `OPERATOR_WEBHOOK_SECRET`.
- [ ] `services/admin-risk/src/app.ts:719` -- `GET /v1/admin/operator/outbox` (finance/superadmin).
- [ ] `docs/OPERATOR_ENABLEMENT_RUNBOOK.md` -- B2B operator onboarding and settlement process.
- [ ] `docs/TODO_HUMAN.md` B3 -- KYC/AML provider and sanctions screening are still external dependencies.

## 8. Copy text mentioning money

Files whose user-visible text names cash, rupees, INR, real money, winnings,
withdraw, deposit or bonus. Grouped by file; the quoted fragment shows what it is.

- [ ] `apps/web/src/app/store.ts:170` -- client currency symbol `"₹"`.
- [ ] `apps/web/src/components/app-shell.tsx:391` -- header balance in `₹`.
- [ ] `apps/web/src/components/cinematic/scene-art.tsx:389` -- decorative `₹` glyph.
- [ ] `apps/web/src/features/crash/canvas.ts:315` -- floating `+₹payout @ 1.85x` label.
- [ ] `apps/web/src/features/crash/crash-screen.tsx:562` -- comment about the header reading `0₹`.
- [ ] `apps/web/src/features/vip/vip-screen.tsx:105` -- loyalty coin rate shown as `/₹`.
- [ ] `apps/web/src/features/wallet/wallet-screen.tsx:102` -- "Withdraw your winnings".
- [ ] `apps/web/src/features/wallet/wallet-screen.tsx:131` -- "Your deposits, bets and payouts will appear here."
- [ ] `apps/web/src/features/wallet/payments-screens.tsx` -- deposit/withdraw headings, "Send only <coin> on <network>", withdrawal destination copy.
- [ ] `apps/web/src/features/lobby/home-screen.tsx:147` -- "Add demo credits".
- [ ] `apps/web/src/features/landing/landing-screen.tsx:380` -- "No real-money gambling" badge.
- [ ] `apps/web/src/features/landing/landing-screen.tsx:690` -- "all credits are simulated ... no real-money transaction is implied".
- [ ] `apps/web/src/features/landing/landing-screen.tsx:723` -- footer "no real-money gambling, deposits, withdrawals or payment processing".
- [ ] `apps/web/src/features/legal/legal-disclaimer-screen.tsx:59` -- "3. No Real-Money Gambling".
- [ ] `apps/web/src/features/legal/refund-cancellation-screen.tsx:97` -- "You may only withdraw winnings in accordance ...".
- [ ] `apps/web/src/features/promotions/promotions-screen.tsx:58` -- "Bonus values are demo credits, not cash."
- [ ] `apps/web/src/features/promotions/promotions-screen.tsx:87` -- "Bonus: <amount> demo credits".
- [ ] `apps/web/src/features/command/command-center-screen.tsx:218` -- "Demo credits only · not real money".
- [ ] `apps/web/src/features/discover/discover-screen.tsx:99` -- "no expected winnings are claimed".
- [ ] `apps/web/src/features/poker/poker-screen.tsx:29` -- no "claim winnings" button by design.
- [ ] `apps/web/src/features/support/support-screen.tsx` -- deposit/withdrawal FAQ copy.
- [ ] `apps/web/src/features/settings/settings-screen.tsx` -- connection/gateway copy (no money).
- `apps/web/src/i18n/locales/en.ts` -- money strings: withdraw, deposit, cash-out, bonus, "Real money" labels.
- `apps/web/src/i18n/locales/hi.ts` -- Hindi translations of the same money strings.
- `apps/web/src/i18n/locales/te.ts` -- Telugu translations of the same money strings.
- [ ] `apps/web/src/realtime/notification-slice.ts` -- deposit/withdrawal notification text.
- [ ] `apps/web/src/api/client.ts` -- endpoint types and comments for payments, deposits, withdrawals, bonuses.
- [ ] `apps/admin/src/pages/pages.tsx` -- withdrawals page copy and INR amount formatting.
- [ ] `apps/admin/src/admin-store.ts` / `apps/admin/src/route-guard.tsx` -- role names (finance) and money formatting helpers.
- [ ] `apps/landing/static/app.js` -- APK landing page script that shows release metadata (no money copy).

Legal documents that discuss real-money play (all under `docs/legal/`):

- [ ] `docs/legal/terms-of-service.md` -- real-money terms, deposits/withdrawals, bonus rules.
- [ ] `docs/legal/privacy-policy.md` -- payment data handling.
- [ ] `docs/legal/refund-cancellation-policy.md` -- deposit/withdrawal refunds.
- [ ] `docs/legal/payment-gateway-compliance.md` -- payment processor obligations.
- [ ] `docs/legal/age-verification-child-protection-policy.md` -- age gates.
- [ ] `docs/legal/indian-gaming-regulatory-compliance-assessment.md` -- INR/real-money regulatory posture.
- [ ] `docs/legal/legal-disclaimer.md` -- no real-money operation claim.
- [ ] `docs/legal/compliance-checklist.md` -- licence/KYC/AML checklist.
- [ ] `docs/legal/master-legal-document-review-tracker.md` -- review status of the above.

---

## Conversion notes (where real money actually touches the system)

These are the choke points the checklist above converges on:

1. **Entry**: `/v1/payments/deposit/*` + provider webhooks (`services/payment`). Removing the gateway payment prefix and stopping the payment service closes both.
2. **Exit**: `/v1/payments/withdraw` + admin withdrawal approvals (`services/admin-risk`). Same closure, plus the admin queue.
3. **Currency**: `payment.payments` is denominated in fiat; `wallet.wallets` still defaults to `INR`, and the client renders `₹`. For play-money these should be one clearly labelled virtual currency (`COIN`/credits) with a non-monetary symbol.
4. **Value exchange**: any bonus/rakeback/commission/prize that can be withdrawn converts play credits into money. With withdrawals gone, they are play-money only; `MONETARY_REWARDS_ENABLED` should stay `false`.
5. **Age/KYC**: for pure play-money with no prizes of value, most jurisdictions drop the money-related KYC, but the `AGE_UNVERIFIED` gate and the attestation path exist and should be kept deliberately (or re-decided) rather than left half-configured.
6. **Copy**: the app already labels everything "demo credits / simulated", but still shows `₹`, "Withdraw your winnings" and deposit/withdraw screens -- those are the screens to remove or relabel for a free play-money product.
