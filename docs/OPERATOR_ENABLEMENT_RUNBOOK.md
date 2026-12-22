# Operator bridge enablement runbook

This runbook is for the human owner described in `docs/TODO_HUMAN.md` §G. The
bridge is **fail-closed by default**: no secret, URL or operator endpoint is
committed to this repository, and no live enablement happens from CI. The
runtime contract is `docs/specs/17_OPERATOR_INTEGRATION.md`; the executable
contract lives in `packages/config/src`, `packages/shared-types/src/operator.ts`
and `services/admin-risk/src/operator.ts`.

## 1. Required external inputs

Do not proceed until these are decided and recorded by product/finance/ops:

- **G1** platform role (the bridge assumes *provider*; the internal wallet stays
  the only balance writer).
- **G2** money model (free-play/social or real-money; real-money also needs
  `docs/TODO_HUMAN.md` B1–B6 closed).
- **G3** operator callback base URL, with TLS.
- **G4** `OPERATOR_LAUNCH_SECRET` and `OPERATOR_CALLBACK_SECRET`, stored only in
  the deployment secret store.
- **G5** `OPERATOR_LAUNCH_URL`, the exact `OPERATOR_LAUNCH_RETURN_URL` and
  allowed origins.
- **G6** retry window/attempt count/backoff and the dead-letter owner approved
  by finance/ops.
- **G7** operator settlement identifiers and their mapping to this repo's UUID
  bet/round ids.
- **G8** `OPERATOR_AUDIT_ADMIN_ID`: an existing admin UUID that owns the
  hash-chained `OPERATOR_CALLBACK_FAILED` rows.

G3, G4, G5 and G8 are mandatory values; G1, G2, G6 and G7 are decisions that
must be confirmed before the values above are used. Never invent or paste live
secrets into tracked files.

## 2. Local rehearsal (no live impact)

Run the focused rehearsal from the repository root:

```sh
pnpm operator:rehearse
```

This runs the operator config, shared-contract and admin-risk suites with
injected clock, Redis and HTTP fakes. It verifies fail-closed behaviour,
launch-token signing/expiry/replay, callback HMAC and idempotency, retry and
dead-letter paths, and the read-only outbox surface. It contacts no external
operator endpoint and writes no wallet state.

A rehearsal with the bridge disabled must show:

- `POST /v1/operator/launch` → `503 SERVICE_UNAVAILABLE`
- `GET /v1/admin/operator/outbox` → `503 SERVICE_UNAVAILABLE`
- no `admin.operator_outbox` rows and no outbound HTTP calls

## 3. Deployment preparation

1. Apply `services/admin-risk/migrations/003_operator_outbox.cjs` before
   enabling. Never enable against a database without the outbox table.
2. Confirm the `OPERATOR_AUDIT_ADMIN_ID` account already exists in
   `admin.admins`; it is an attribution choice, not a new privilege.
3. Set these values in the **deployment secret store only**, never in a tracked
   file:

   | Env | Required when enabled | Notes |
   |---|---|---|
   | `OPERATOR_INTEGRATION_ENABLED` | yes | exact string `true`; anything else is disabled |
   | `OPERATOR_ID` | yes | operator id carried in launch tokens |
   | `OPERATOR_CALLBACK_BASE_URL` | yes | HTTPS in production; base for `/wallet/{type}` |
   | `OPERATOR_LAUNCH_URL` | yes | HTTPS in production; token goes in `#launch=` fragment |
   | `OPERATOR_LAUNCH_RETURN_URL` | yes | exact post-session return URL |
   | `OPERATOR_LAUNCH_SECRET` | yes | HMAC secret for launch tokens |
   | `OPERATOR_CALLBACK_SECRET` | yes | HMAC secret for outbound callbacks |
   | `OPERATOR_AUDIT_ADMIN_ID` | yes | existing UUID admin for failure audits |
   | `OPERATOR_LAUNCH_TTL_SECONDS` | no | default `60` |
   | `OPERATOR_CALLBACK_MAX_ATTEMPTS` | no | default `5` |
   | `OPERATOR_CALLBACK_BACKOFF_MS` | no | default `1000` |

4. A partial configuration is a **startup error**, not a partially enabled
   bridge. Restart admin-risk once with the bridge still `false` to confirm the
   new values parse cleanly.

## 4. Enable and smoke-check

1. Flip `OPERATOR_INTEGRATION_ENABLED` to `true` in the secret store and restart
   **admin-risk**. No other service needs a config change.
2. Call `POST /v1/operator/launch` directly on admin-risk with the service
   token and a valid `{ userId, returnUrl, sessionId? }` body. Confirm the
   response has `launchToken`, `expiresAt`, and a `launchUrl` whose token is in
   the fragment, not the query string. Confirm the operator page rejects a
   replayed `jti`.
3. Place one controlled bet. Confirm exactly one `debit` outbox row appears and
   that the operator receives the signed callback with a stable
   `Idempotency-Key`, `X-Operator-Event-Id` and `X-Operator-Signature`.
4. Cash out or cancel that bet. Confirm the resulting `credit` or `rollback`
   row, the 8-decimal amount string, and the outbox status moving to
   `delivered`.
5. Inspect `GET /v1/admin/operator/outbox` with a finance/superadmin JWT. The
   response is paginated and read-only; it does not expose the internal payload.
6. Confirm any non-retryable 4xx appears as `dead` in the outbox and writes an
   `OPERATOR_CALLBACK_FAILED` hash-chained audit row attributed to
   `OPERATOR_AUDIT_ADMIN_ID`.

## 5. Rollback

Set `OPERATOR_INTEGRATION_ENABLED=false` in the secret store and restart
admin-risk. The routes immediately return the canonical
`SERVICE_UNAVAILABLE` envelope; enqueueing and dispatch stop. Existing outbox
rows are retained for reconciliation. There is deliberately no admin retry or
replay action — recovery is an operator-side idempotent replay or a human-run
job. No wallet, auth, game or session state is changed by rollback.
