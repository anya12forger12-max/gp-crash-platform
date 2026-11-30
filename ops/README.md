# Operational automation snapshot

This directory records the deployment-time fixes for the audit runtime. The
scripts are **host-specific copies** of the live `/home/anya` automation; adjust
paths before reusing them on another machine. No live credentials, keystore,
`.env`, or token are included.

> Every current build, including `feat/aviator-protocol-adapter`, boots from the
> single stable `gateway-url.txt` pointer. The old endpoint-manifest mechanism
> was removed so a stale manifest cannot overwrite a pointer-discovered origin;
> do not mix the two discovery mechanisms in one APK build.

## Files

| Path | Purpose |
|---|---|
| `gp-refresh-gateway.sh` | Start/verify the Quick Tunnel and publish the current origin to `gateway-url.txt`. Retries GitHub operations, keeps the old tunnel alive through the raw-CDN cache window, and verifies publication via the GitHub API. |
| `gp-gateway-watchdog.sh` | 45-second supervisor; validates its PID against `/proc` and force-restarts a persistently unhealthy tunnel. |
| `gp-start-runtime.sh` | Idempotent cold-start wrapper for Postgres, Redis, nginx on 8444, services, and the watchdog. Used by `systemd/gp-runtime.service`. |
| `gp-launch-audit-runtime.sh.example` | Sanitized service launcher template. All secrets are `REPLACE_WITH_*` placeholders; the executable launcher stays outside version control. |
| `gp-nginx-8444.conf` | Public listener with case-insensitive admin-route block and WebSocket proxying. |
| `gp-configure-payment.sh` | Opt-in payment activation helper. Refuses missing, `http://`, localhost, or placeholder payout URLs so payment stays fail-closed. |
| `gp-disable-stale-admins.mjs` | Disables and re-hashes superadmins other than the seeded one. Run with `--apply` only after reviewing the dry run; refuses a secrets file that is not mode 600/400. |
| `env/gp-payment.env.example` | Payout provider env template; never commit a filled copy. |
| `gp-verify-physical-device.sh` | Verifies the signed APK on a physical device; ignores emulators unless a serial is explicitly supplied. |
| `device-verify/` | CDP helpers for the pointer and REST/realtime checks used by the device verifier. |
| `systemd/gp-runtime.service` | User-session unit for reboot recovery (requires lingering). |
| `PUBLIC-APK-LINK.md` | Canonical public download, checksum, gateway, and verification record. |
| `assets/` | QR codes pointing at the permanent raw APK URLs. |

## Rotation behavior

`raw.githubusercontent.com` caches `gateway-url.txt` for up to five minutes. A
rotation therefore publishes the replacement origin first, keeps the old tunnel
alive for `CACHE_GRACE_SECONDS=330`, and only then retires it. Publication is
confirmed through the GitHub API, which reflects the new commit immediately, so
a stale CDN response cannot trigger a restart loop.

## Security notes

- Signing is `GP_RELEASE_*`-only; no `.jks`, `.keystore`, `.p12`,
  `key.properties`, or signing password is tracked.
- The payment service stays down until a real licensed `PAYOUT_API_URL` is set
  in a mode-600 file and passed explicitly.
- The live launcher contains local secrets and is deliberately not versioned;
  only the sanitized `.example` is stored here.
- Repository visibility for `aviator-crash` is restored to public: the gateway
  refresh retries the idempotent `private=false` PATCH even when the visibility
  read fails, and raw anonymous APK/pointer downloads are part of the design.
- The cold-start wrapper checks listener health, not just the nginx process
  name, and retires a stale master before starting a new one. The user unit
  retries on failure, so an interrupted boot cannot leave the runtime failed
  until someone logs in.
- `systemd/keep-aviator-private.service.d/override.conf` replaces the timer's
  `ExecStart` with `/bin/true`. Disabling the timer alone is not enough because
  local automation re-enabled it once before.
