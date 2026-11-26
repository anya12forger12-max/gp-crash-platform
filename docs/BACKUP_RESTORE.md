# Backup and restore

Status: required procedure for the planned deployment. No backup job, storage
bucket or encryption key is configured yet. See
[DEPLOYMENT_REPORT.md](../DEPLOYMENT_REPORT.md).

> **WARNING: production data must never be reset, dropped, reseeded, restored
> over, or "cleaned up" without an approved, documented recovery plan and
> written signoff from the ops owner, data owner and (where player funds or KYC
> are involved) legal owner. A restore is a change to a system of record, not a
> debugging step.**

## Scope

- PostgreSQL: one logical dump per service schema, plus WAL archiving where
  enabled. Postgres is the source of truth for wallets, ledger, rounds, users
  and audit history.
- Redis: AOF persistence for live/temporary state. It is not a substitute for a
  database backup; losing it must not lose money.
- Object storage: OTA bundles, APK/AAB artefacts, and the backup objects
  themselves, with versioning enabled.
- Secrets, env files and signing keystore are **not** included in dumps. They
  are backed up separately in the secret manager/secure vault.

## Schedule and retention

Targets for an approved deployment (tune after real volume is known):

| Backup | Frequency | Retention | Storage |
|---|---|---|---|
| `pg_dump` per schema | Nightly, low-traffic window | 30 daily copies | Encrypted object storage, separate account/bucket |
| Weekly full logical dump | Weekly | 90 days | Same bucket, immutable/versioned |
| Monthly archive | Monthly | 180 days (or legal retention, whichever is longer) | Cold storage `<bucket>` |
| WAL archive | Continuous when enabled | 7 days minimum | Same encrypted bucket; needed for PITR |
| Redis AOF snapshot | Every 6 hours | 24 hours | Local encrypted volume + offsite copy |
| OTA/APK artefacts | On every publish | Keep all released versions | Versioned bucket with checksums |

Staging/demo may use shorter retention (7 daily / 4 weekly); never reuse those
backups for a production restore without verification.

## Encryption and checksums

- Encrypt dumps **before upload** with a dedicated key
  (`AGE_PASSPHRASE`/`RESTORE_KEY` in the secret manager, never in the repo).
- Encrypt buckets at rest with a managed key and restrict access to the backup
  role; enable object versioning and delete protection.
- For every dump write a manifest with: release id, timestamp, source host,
  schema list, SHA-256 of the encrypted file, size, and the check command.
- Verify the checksum after upload and on every restore drill:
  `sha256sum -c <manifest>` after decryption of the manifest's target.
- Rotate the backup encryption key per `<policy>` and re-encrypt retained
  objects according to the provider's procedure. Never store the key next to
  the backups.

## Restore procedure

Use only for an approved incident. Replace all placeholders.

1. **Authorize:** record incident id, approvers, target time and scope. Confirm
   the legal/data owners have signed off if player funds or KYC data is involved.
2. **Freeze writes:** put the affected service into maintenance mode or stop
   writers. Do not let new bets/ledger rows land during a restore.
3. **Pick a backup:** choose the last verified backup before the incident;
   for point-in-time recovery, note the target timestamp and available WAL.
4. **Verify:** copy the object to a scratch host, check its SHA-256 against the
   manifest, and decrypt with the vault key. Never decrypt on a public host.
5. **Restore into a scratch database first:**
   `createdb gp_restore_<incident>` then
   `pg_restore --clean --if-exists --dbname=<scratch> <dump>` (adjust flags to
   the dump format). Restore each service schema in dependency order.
6. **Validate:** compare row counts, wallet/ledger totals, audit-chain head,
   migration table and a sample of settlement records against the expected
   pre-incident state. Do not skip this step.
7. **Apply migrations only if the backup predates an approved, backward-compatible
   migration**; never hand-edit balances to make totals match.
8. **Switch over:** only after validation and approval, point the application
   at the verified database via its env file, restart services together, and
   run `/health`, `/ready` and the smoke tests in [DEPLOYMENT.md](DEPLOYMENT.md).
9. **Communicate:** record the restored time, lost window (if any), checks and
   follow-up owner in the incident and in [RELEASE.md](RELEASE.md).
10. **Preserve:** keep the pre-restore database volume as evidence until the
    incident is closed and retention allows deletion.

Redis restore: replay the AOF into a fresh Redis instance, verify stream
consumer offsets, then restart consumers. Redis must never be the authority for
a balance or bet result.

## Restore drill

- Monthly in staging: restore the most recent production-shaped backup into a
  scratch database, run the validation queries, and execute a smoke login +
  balance read. Never write restored production data into a live environment.
- Record: release id, backup id, restore duration, validation result, issues,
  and the operator. Use the drill to adjust RTO/RPO estimates.
- Rotate the on-call operator through drills so more than one person can
  perform a restore.

## RPO and RTO

| Environment | RPO | RTO | Notes |
|---|---|---|---|
| Local / test | Not guaranteed | Best effort | Throwaway data only |
| Staging / demo | 24 hours | 4 hours | Nightly dumps; acceptable for synthetic data |
| Approved production (demo/social-casino mode) | 15 minutes with WAL, otherwise 24 hours | 2 hours | Requires continuous WAL archiving, tested restore and on-call coverage |
| Real-money production | Not defined | Not defined | **Not authorized**: licensing, KYC/AML and fund segregation are unresolved |

These targets are planning values, not achieved measurements. They must be
proven by restore drills before being relied upon.

## Never do this

- Never `DROP DATABASE`, `TRUNCATE`, `FLUSHALL`, reseed, or overwrite a
  production volume to recover from an application bug.
- Never restore a staging dump into production or a production dump into a
  publicly reachable scratch host.
- Never share a backup encryption key with an application service or put one in
  a `VITE_*` variable, image layer, or CI log.
