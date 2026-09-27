# Changelog

All notable changes to GP Crash. Format follows
[Conventional Commits](https://www.conventionalcommits.org/) and the project
versioning rules in `docs/OPENCODE_VERSION_CONTROL_PROMPT.md`.

## [Unreleased]

### 🚀 Features
- **Crash game platform** — provably-fair crash engine (HMAC-SHA256 seeds, one
  crash point per round), single-currency wallet with idempotent movements.
- **Admin & Risk service** — admin JWT + TOTP, per-endpoint RBAC, and a
  hash-chained audit trail recording the operator's IP and user-agent.
- **Referral & Earn** — unique code per user, 3-tier chain (5% / 2% / 0.5%),
  commission credited on cash-out, self- and same-device referral rejected.
- **Payment rails** — crypto and fiat deposits (wallet credited only after a
  signature-verified webhook and full confirmation depth) and withdrawals with an
  admin review threshold.
- **History & leaderboard** — bet ledger fed by `bet.settled`, masked daily and
  weekly leaderboards.
- **Android APK** — Capacitor 6 wrapper (API 26+), cleartext disabled, hardware
  acceleration, `app://r/<code>` referral deep links.
- **Python landing page** — APK download with resumable range requests, SHA-256
  computed from the served file, sideload guide and referral bridge.

### 🔒 Security
- Admin sessions bound to client IP + User-Agent; 15-minute expiry.
- Gateway separates public (10/min per IP), authenticated and admin rate-limit
  budgets; `X-Forwarded-For` and `User-Agent` forwarded so downstream attribution
  survives the proxy hop.
- `X-Device-Fingerprint` style multi-account clustering at the prompt's `> 2`
  threshold, flagging every linked account.

### 🐛 Bug Fixes
- Referral commission divided by 100 (was paying 100× the intended rate).
- TRC20 deposits using the wrong confirmation depth and address prefix.
- Daily leaderboard window was empty, so the board never returned a row.
- Superadmin config changes were discarded by the game engine instead of applied.
- Multi-account clustering flagged at `> 1` account and only the triggering user.
- **Asset/OTA and VIP services** — bundle registry gated on the native wrapper
  version, with checksum and filename validation and one-active-per-range
  activation; tier progression with rakeback accrual and an idempotent claim.
- **Detection analytics (`tools/detection`)** — labelled synthetic traffic,
  risk features, and a red-team harness that scores our own admin-risk rules
  against a scikit-learn baseline.
- **Red-team & detection analytics** (`tools/detection`) — all ten brief
  capabilities: synthetic player volume, transaction-evasion transforms,
  reserved-address spoofing, evasion analysis with countermeasures, synthetic
  user behaviour, real-world event simulation, an algorithm bake-off, offline
  HTML reporting, real-time alerting, and traffic analytics.

  Three interlocks make the safe formulation safe, each enforced in code rather
  than by convention: transforms refuse any frame not tagged synthetic, generated
  addresses are drawn only from IANA-reserved ranges, and the alert sink has no
  default destination.

  Two of the six simulated evasions break our own detector — `identity_rotation`
  drops recall to exactly 0.000 (every feature we compute is per-account) and
  `amount_splitting` drops it to 0.031 (our 1000-unit withdrawal hold is a
  per-transaction check). Both are documented with concrete fixes in the README,
  and `evasion --max-recall-cost` gates the regression in CI.

  The bake-off also independently confirms the `round_amounts` blind spot in
  `rules:bands`, and refuses to present its near-perfect model scores as
  production-ready: `separability` is measured and reported, and an optimistic
  corpus is flagged in both the CLI and the HTML report.
