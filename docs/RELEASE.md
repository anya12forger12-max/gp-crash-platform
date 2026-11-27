# Release process

Images are tagged with the git SHA only; CI never publishes a `:latest` alias.

## Server releases (`v*.*.*`)

`release.yml` generates a changelog and a GitHub Release. Tags containing `-`
(for example `v1.2.3-rc.1`) are marked **prerelease**, not stable. Both deploy
workflows currently treat any `v*` tag as a production deploy, so only push an
RC tag when a production deploy of that RC is intended; otherwise use manual
dispatch with an explicit environment.

Deployment order:

1. `ci.yml` runs lint/typecheck/test and the other gates on `main` pushes and
   pull requests. It does **not** run on `v*` tag pushes, so tag only a commit
   whose CI run already passed; branch protection gates merges, not tags.
2. The deploy workflow builds one image per service, tagged with the git SHA.
3. `pnpm migrate` runs after the build job succeeds, using the `DATABASE_URL`
   secret. A failed image build therefore cannot mutate the production DB.
4. Compose or Kubernetes rollout of the same image tag, after build and
   migrations both succeed.
5. Health smoke test (`/v1/health` on the gateway), then rollback on failure.

Rollback redeploys the previously recorded image tag. Do not roll back
migrations; they are backward compatible by design.

## OTA bundles (`web-v*.*.*`)

`ota.yml` rebuilds `apps/web` with an HTTPS `VITE_API_URL`, zips `dist`,
computes SHA-256, uploads the exact bytes and registers the version **inactive**.
Concurrency is keyed by repository so a tag push and a manual dispatch cannot
race on the same version. Only the service-side half is implemented: installed
APKs do not yet download, verify or apply bundles, so activation alone does not
change a device. Keep bundles inactive until the client updater ships; then QA
must verify the checksummed switch and rollback on a test device before an
operator activates a version. A bad bundle is deactivated in admin.

The version must be strict semver (`x.y.z` with optional `-+suffix`). Tags like
`web-v1.2.3.4` are rejected before the build.

## Android APK (`apk-v*.*.*`)

`android.yml` requires an HTTPS `VITE_API_URL` plus signing secrets, generates
the Capacitor Android platform, builds the web bundle, signs the APK with
`apksigner`, verifies it and uploads the signed artifact. No keystore is
committed. Manual dispatches name the artifact from the commit SHA.

`APK_DOWNLOAD_URL` must be updated to the new HTTPS download link when a native
version bump forces old clients to upgrade.
