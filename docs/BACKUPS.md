# Offsite backups

`scripts/backup-db.sh` makes the local, encrypted Postgres snapshot.
`scripts/backup-offsite.sh` copies an encrypted Postgres dump and a Redis RDB
snapshot to an S3-compatible bucket. It is a dry-run by default: no database is
read, no file is written and no network call is made unless
`BACKUP_OFFSITE_EXECUTE=1` is set explicitly.

## Flow (execute mode)

1. Preflight checks `GP_APP_DIR`, the compose file, `scripts/backup-db.sh`,
   required credentials and local tools. Nothing is printed except variable
   names when a value is missing.
2. `backup-db.sh` writes a Postgres custom-format dump to a temporary staging
   directory and encrypts it with the same passphrase used by the local backup.
3. `docker compose exec -T redis redis-cli --rdb -` streams an RDB snapshot; it
   is encrypted with `openssl enc -aes-256-cbc -pbkdf2` using the same
   passphrase. Redis holds live state only; Postgres remains the source of
   truth.
4. SHA-256 checksums and a manifest are generated locally, then every artifact
   is uploaded with `aws s3 cp` to `s3://<BACKUP_S3_BUCKET>/<BACKUP_S3_PREFIX>/<UTC timestamp>/`.
   Credentials reach `aws` through the environment, never through argv.
5. Objects under that prefix whose `LastModified` is older than
   `BACKUP_OFFSITE_RETENTION_DAYS` (default 30) are deleted. Only that prefix is
   touched; local application data and other buckets are never pruned.

## Configuration

All values come from the operator-owned `chmod 600` env file in `GP_APP_DIR` or
the process environment. No credential is stored in this repository.

| Name | Purpose |
|---|---|
| `BACKUP_ENCRYPTION_PASSPHRASE` | Passphrase for both Postgres and Redis artifacts (escrow separately) |
| `BACKUP_S3_BUCKET` | Destination bucket |
| `S3_ENDPOINT` | S3-compatible endpoint URL |
| `S3_KEY`, `S3_SECRET` | Access credentials for that bucket |
| `BACKUP_S3_PREFIX` | Optional key prefix (default `offsite/`) |
| `BACKUP_OFFSITE_RETENTION_DAYS` | Optional whole-number retention window (default 30) |
| `S3_REGION` | Optional region (default `us-east-1`) |
| `REDIS_PASSWORD` | Optional, only when Redis AUTH is enabled |
| `BACKUP_OFFSITE_EXECUTE` | `1` enables the real run; unset/`0` is a dry run |

## Verification and restore

Run `bash scripts/backup-offsite.sh` in CI or on a staging host to confirm the
dry-run plan without touching data. Execute mode is an operator action on the
VPS only. Restore procedure and the monthly restore drill remain in
[`BACKUP_RESTORE.md`](BACKUP_RESTORE.md); never restore into production without
a rehearsed round trip on staging. No real-money operation depends on this
script being run from a developer machine.
