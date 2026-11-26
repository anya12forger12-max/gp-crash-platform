# Operations runbook

Status: operating plan for the planned staging/demo deployment. **Nothing is
deployed and no on-call rotation is configured.** Replace all `<placeholder>`
values with approved contacts and hosts before using this document.

Related: [DEPLOYMENT.md](DEPLOYMENT.md), [ENV.md](ENV.md),
[RELEASE.md](RELEASE.md), [BACKUP_RESTORE.md](BACKUP_RESTORE.md).

## Daily operations

- [ ] Check Grafana overview: service uptime, request rate, p95/p99, error rate,
      active sockets, bets/sec, wallet transaction failures.
- [ ] Check alert manager for unacknowledged alerts; acknowledge and triage.
- [ ] Check disk, memory and backup job result; confirm yesterday's backup has
      a checksum and an offsite copy.
- [ ] Confirm TLS certificate expiry is more than 14 days away.
- [ ] Confirm no secret rotation or provider key is due; if due, follow
      [ENV.md](ENV.md#secret-handling-and-rotation).
- [ ] Review failed deploys/OTA bundles and open follow-ups.
- [ ] Record the check in the shift log with operator `<name>`.

Nothing in this checklist authorizes production data changes.

## Service health

From the app host (compose project as deployed):

```bash
docker compose -f infra/docker-compose.stack.yml ps
docker compose -f infra/docker-compose.stack.yml logs --since 30m <service>
curl -fsS https://api.<domain>/health
curl -fsS https://api.<domain>/ready
curl -fsS https://api.<domain>/metrics | head -40
```

Expected: every container `healthy`; `/health` answers quickly; `/ready`
answers only when its datastore is reachable. A process that is up but not
ready is **not** healthy. Check gateway and realtime from outside the VPS too;
internal success does not prove the nginx/TLS path works.

## Database and Redis checks

```bash
# Postgres: connections, replication lag (if configured), slow queries, disk
psql "$DATABASE_URL" -c 'SELECT count(*) FROM pg_stat_activity;'
psql "$DATABASE_URL" -c 'SELECT datname, pg_size_pretty(pg_database_size(datname)) FROM pg_database;'

# Redis: AOF, memory, blocked clients
redis-cli -u "$REDIS_URL" INFO persistence
redis-cli -u "$REDIS_URL" INFO memory
redis-cli -u "$REDIS_URL" --latency
```

Do not run the commands with real credentials pasted on a command line in a
ticket or chat; use the host's protected env file. Postgres remains the source
of truth; Redis holds temporary/live state only. Never `FLUSHALL`, drop a
schema, or reseed a non-local environment without approval.

## Alert triage

| Alert | First action | Escalate if |
|---|---|---|
| Service down > 1 min | Check container status and last logs; restart once if crash-loop is not obviously code-related | Still down after one restart, or two services affected |
| `/ready` failing | Check Postgres/Redis reachability and credentials; verify no migration in progress | Datastore unreachable or ledger writes failing |
| Error rate > 2% for 5 min | Correlate with last release id; check gateway and one downstream service | Rising, or any money path affected |
| Socket disconnect/latency spike | Check realtime process, Redis adapter and nginx upgrade headers | All clients disconnected or auth failures |
| Round leader missing | Check lock holder and game logs; do not force the lock without on-call approval | Rounds stop advancing |
| Wallet transaction failures | Stop retries; check idempotency and DB locks; page finance owner | Any balance discrepancy |
| Postgres disk > 80% | Check growth and backup job; request capacity, do not delete data | Above 90% or WAL stalled |
| Redis memory > 80% | Inspect key growth; confirm `noeviction` for streams | Evictions or stream loss |
| Backup failed | Re-run once after checking credentials/storage; verify checksum | Two consecutive failures |

## Incident severity

| Severity | Meaning | Response | Examples |
|---|---|---|---|
| P1 | Player funds, ledger integrity, admin breach or full outage | Immediate page `<on-call>`, start incident log, freeze deploys, consider rollback/restore | Balance corruption, unauthorized admin access |
| P2 | Major feature outage or elevated errors | Acknowledge within `<30m>`, fix or roll back within the agreed window | Login down, game rounds stalled |
| P3 | Degraded but usable | Next business window with named owner | Slow dashboard, single non-critical service flapping |
| P4 | Cosmetic / documentation | Backlog with owner | Copy issue, non-blocking alert noise |

Every incident records: start/end time, severity, release id, affected hosts,
decision log, rollback/restore actions, and follow-up owner. Legal/KYC or
player-fund impact always escalates to P1 and to `<legal-owner>`.

## Rollback and restore pointers

- Application rollback: [DEPLOYMENT.md](DEPLOYMENT.md#rollback) and criteria in
  [RELEASE.md](RELEASE.md#rollback-criteria).
- Data recovery and restore drills: [BACKUP_RESTORE.md](BACKUP_RESTORE.md).
- **Never** reset, drop or overwrite production data to "fix" an incident
  without an approved, documented recovery plan and signoff.

## Log locations

- Structured application logs: container stdout, read with
  `docker compose ... logs --since <window> <service>`; forward to
  `<loki-or-elk-endpoint>` when configured.
- nginx access/error logs: `/var/log/nginx/<host>-access.log` and
  `/var/log/nginx/<host>-error.log` on the VPS.
- Postgres/Redis logs: container stdout and the host journal; do not log queries
  containing credentials or player PII.
- Deploy logs: GitHub Actions run for the release id; keep the artefact.
- Browser errors: error tracker with release tag `<not-configured>` until a DSN
  is supplied.

## Escalation placeholders

| Role | Contact | When |
|---|---|---|
| Primary on-call | `<name / rotation link>` | Any P1/P2 |
| Secondary on-call | `<name / rotation link>` | No ack in 15 minutes |
| Ops/infrastructure owner | `<name>` | VPS, DNS, TLS, capacity |
| Database owner | `<name>` | Postgres/Redis, migrations, restore |
| Finance owner | `<name>` | Ledger, withdrawals, provider keys |
| Security owner | `<name>` | Secret exposure, RBAC, audit log |
| Legal/KYC owner | `<name>` | Player funds, KYC/AML, regulator impact |

No contact is populated, so there is currently no on-call coverage. Do not
treat this runbook as authorizing a production deploy.
