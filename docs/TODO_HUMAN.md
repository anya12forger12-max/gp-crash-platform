# TODO (human-gated): what only a human can provide

Per `00_MASTER_INSTRUCTIONS.md`: "If you need something only a human can
provide (provider keys, keystore, domain), add a placeholder to
`.env.example`, list it in `docs/TODO_HUMAN.md`, and continue."

This file collects **every** item that blocks the sports-betting
addendum (`docs/specs/11_SPORTS_BETTING_ADDENDUM.md`) from being built,
plus the standing licence items from `README.md#licensing-and-compliance`
that block *operating* the existing crash platform for real money.
Engineers cannot close these; the placeholders are so the work stops
being blocked on missing values once the decisions are made.

## A. Decisions (owner: product/legal — unblocks all engineering)

- [ ] **D1 — Crash-only vs new sports book.** Record in
  `docs/DECISIONS.md`. If crash-only: close this addendum as declined.
- [ ] **D2 — Real-money vs free-play/social.** If free-play: no gaming
  licence, no money rails, no payout — a different backend configuration,
  not a flag (README Store distribution §). If real-money: items B1–B6
  are the critical path.
- [ ] **D3 — V1 scope**: named sports/leagues, bet types (single /
  accumulator / system / teaser / future), and the odds provider.
  Decides the data model in the addendum §2; no migrations are written
  before this is recorded.

## B. Licence and compliance (owner: legal — blocks real-money operation)

- [ ] **B1 — Gaming licence** in every jurisdiction where a player is
  served, including a sports-betting sub-licence where required.
- [ ] **B2 — Player-funds segregation** and a documented safeguarding
  policy. Funds must not be the operator's working capital.
- [ ] **B3 — KYC/AML provider**: customer identification, sanctions/PEP
  screening, transaction monitoring, suspicious-activity reporting.
  The detection harness (`tools/detection`) supplies signals; it is not
  a reporting system and does not know the regulator.
- [ ] **B4 — Age-verification provider.** `responsible-gaming` now accepts a
  server-checked DOB declaration (`POST /v1/player/age-verification`) and stores
  only a pending attestation; age is computed from whole years and the DOB is
  never persisted. The external identity check/callback that turns `pending`
  into `verified` is still a human/vendor integration. Play stays refused until
  that verified outcome arrives.
- [ ] **B5 — Independent RNG/odds certification** for the relevant game
  engine, plus a published fairness methodology.
- [ ] **B6 — Tax, accounting and audit treatment** of the rake / payout
  liability.

## C. Data rights (owner: commercial — blocks the sports book specifically)

- [ ] **C1 — Odds/results data licence**: fixture, odds and result
  redistribution rights; latency tier; low-margin and stale-odds
  handling; termination rights. This is a data-rights problem before it
  is a code problem (ROADMAP §1).
- [ ] **C2 — Provider credentials** (see env placeholders below): API
  key, webhook signing secret, sandbox vs production endpoint, result
  source of truth.

## D. Published rules of engagement (owner: product/legal — blocks settlement code)

- [ ] **D1 — Odds and rounding at acceptance**; re-price vs reject when
  the price moves between slip display and acceptance.
- [ ] **D2 — Stale-odds threshold** (feed silence, in seconds) after which
  markets auto-suspend.
- [ ] **D3 — Postponement / abandonment deadlines**: when a parked bet is
  voided and refunded; how voided legs recompute accumulator odds.
- [ ] **D4 — Cash-out**: in scope or explicitly out of v1.
- [ ] **D5 — Max stake and max payout** per selection and per user;
  geofencing rules by jurisdiction.

## E. Distribution and operations (owner: release/ops)

- [ ] **E1 — Store distribution decision.** Real-money gambling is
  prohibited by Apple's App Store Review Guidelines outright (except
  regional programs) and restricted by Google Play to narrow licensed,
  country-limited programs (README Store distribution §). Default path
  if real-money: direct APK via `apps/landing`, not the stores.
- [ ] **E2 — Domain(s)**: `api.<domain>`, `ws.<domain>`, `app.<domain>`,
  `cdn.<domain>`, `admin.<domain>` (per `09_DEPLOYMENT.md` §2), DNS,
  TLS (Let's Encrypt / CDN).
- [ ] **E3 — Release keystore** for `apps/mobile` (outside the repo,
  0600, per DECISIONS.md Android section) and the CI secret that signs
  it (`apk-release.yml`). Locally, export `RELEASE_KEYSTORE`,
  `RELEASE_STORE_PASSWORD`, `RELEASE_KEY_ALIAS` and
  `RELEASE_KEY_PASSWORD` before `pnpm --filter @gp/mobile apk:release`;
  the tracked `configure-release-signing.mjs` injects signing into the
  gitignored generated Android project and refuses an unsigned release.
- [ ] **E4 — Push credentials** if native push is wanted: FCM/APNs
  project, store consent copy. In-app real-time does not need this.
- [ ] **E5 — Payment-processor account** if fiat rails beyond the crypto
  rail are wanted: processor account, PCI-DSS posture (tokenisation at
  the processor; card data never touches this platform), 3DS/SCA,
  chargeback handling (ROADMAP §3).
- [ ] **E6 — Object storage and CDN for OTA bundles**: an S3-compatible
  endpoint, bucket, access key/secret, region, object prefix (`S3_PREFIX`,
  default `bundles` per `09_DEPLOYMENT.md` §9) and a public HTTPS CDN base
  URL whose path resolves to that prefix (placeholders are in the root
  `.env.example`). `pnpm ota:publish` can build, checksum and register in
  `--dry-run` mode without these, but a real upload needs them.
  Alternatively provide a pre-signed PUT URL in `OTA_UPLOAD_URL`. Bundle
  activation stays a superadmin TOTP action.
- [ ] **E7 — CI secrets/variables for the release workflows.** `apk-release.yml`
  (tag `apk-v*`) needs secrets `RELEASE_KEYSTORE_B64`,
  `RELEASE_STORE_PASSWORD`, `RELEASE_KEY_ALIAS`, `RELEASE_KEY_PASSWORD` and
  variable `RELEASE_API_URL` (HTTPS). `ota.yml` (tag `web-v*`) needs
  `OTA_S3_KEY`, `OTA_S3_SECRET` and `SERVICE_TOKEN` secrets plus
  `RELEASE_API_URL`, `OTA_S3_ENDPOINT`, `OTA_S3_BUCKET`, `OTA_S3_PREFIX`,
  `OTA_CDN_BASE_URL` and `OTA_SERVICE_URL` variables. No release pipeline is
  exercised until these exist.

## F. Env placeholders (to add when a service is built)

No code exists for these yet, so no placeholders are written into any
`.env.example`. When `services/sports` is created, add to its
`.env.example` (gitignored `.env` holds the real values):

```
SPORTS_PROVIDER_ID=
SPORTS_PROVIDER_API_KEY=
SPORTS_PROVIDER_WEBHOOK_SECRET=
SPORTS_PROVIDER_BASE_URL=
SPORTS_PROVIDER_SANDBOX=true
SPORTS_FEED_STALE_THRESHOLD_MS=   # from D2 above
SPORTS_MAX_STAKE=                 # from D5 above
SPORTS_MAX_PAYOUT=
```

## G. Operator integration (owner: product + operator — blocks live settlement)

The five Aviator PDFs describe a provider→operator contract (signed launch,
operator-owned wallet callbacks, rollback/reconciliation). The repo specs keep
the wallet authoritative and internal, so this is added as an opt-in bridge,
not a replacement for wallet authority. All of the following are external
inputs; until they are supplied the bridge stays fail-closed and no money or
session state changes.

- [ ] **G1 — Platform role.** Confirm this deployment acts as provider,
  operator, or both. The bridge assumes *provider*, with the internal wallet
  remaining the only balance writer; operator callbacks are settlement
  notifications, never balance mutations.
  *Answered 2026-12-02: both provider and operator. Counterparty, direction
  and inbound endpoints still unspecified, so the provider-only bridge is not
  a fit yet.*
- [ ] **G2 — Money model.** Confirm free-play/social (D2 above) vs real-money.
  Real-money settlement needs B1–B6 closed first.
  *Answered 2026-12-02: real-money. Blocked — B1–B6 all remain open, so the
  bridge stays disabled and no settlement runs.*
- [ ] **G3 — Operator callback base URL and TLS** for debit, credit and
  rollback notifications.
- [ ] **G4 — Signing secrets**: `OPERATOR_LAUNCH_SECRET` (HMAC for launch
  tokens) and `OPERATOR_CALLBACK_SECRET` (HMAC for outbound callbacks), held
  only in the deployment secret store.
- [ ] **G5 — Launch URL, return URL and allowed origins** for the signed player
  launch flow. `OPERATOR_LAUNCH_URL` is the operator-hosted page that receives
  the short-lived token; `OPERATOR_LAUNCH_RETURN_URL` is the exact post-session
  return URL.
- [ ] **G6 — Reconciliation window and retry policy** (attempt count, backoff,
  dead-letter owner) approved by finance/ops.
  *Changes requested 2026-12-02: provide attempts, backoff schedule,
  reconciliation window and dead-letter owner before the defaults are replaced.*
- [ ] **G7 — Operator settlement identifiers** and the mapping to the repo's
  UUID bet/round ids (no provider integer ids are invented).
  *Custom mapping requested 2026-12-02: provide the operator identifier scheme
  and field map; the UUID-only default will not be assumed.*
- [ ] **G8 — `OPERATOR_AUDIT_ADMIN_ID`**: an existing UUID admin account that
  owns the bridge's hash-chained `OPERATOR_CALLBACK_FAILED` audit rows. This is
  an attribution choice, not a new privilege.

The bridge's `.env.example` carries these placeholders (gitignored `.env`
holds real values; an unset or disabled bridge never moves money):

```
OPERATOR_INTEGRATION_ENABLED=false
OPERATOR_ID=
OPERATOR_CALLBACK_BASE_URL=
OPERATOR_LAUNCH_SECRET=
OPERATOR_CALLBACK_SECRET=
OPERATOR_LAUNCH_TTL_SECONDS=60
OPERATOR_CALLBACK_MAX_ATTEMPTS=5
OPERATOR_CALLBACK_BACKOFF_MS=1000
OPERATOR_LAUNCH_RETURN_URL=
OPERATOR_LAUNCH_URL=
OPERATOR_AUDIT_ADMIN_ID=
```

Do not flip the master switch until all inputs above are confirmed. The
human-only sequence, local rehearsal and rollback steps are in
`docs/OPERATOR_ENABLEMENT_RUNBOOK.md`.
