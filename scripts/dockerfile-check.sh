#!/usr/bin/env bash
# Assert every service Dockerfile actually builds and starts *its own* code.
#
# Why this exists: the Dockerfiles were copy-pasted, and three separate classes of
# copy-paste bug shipped at once:
#
#   * six services ran `pnpm --filter @gp/referral-service build`, so the artifact
#     the container starts was never produced inside the image
#   * the realtime image started `services/history/dist/index.js` on port 3005 --
#     the wrong service entirely
#   * admin-risk and realtime both defaulted to port 3010, so they could not
#     co-exist on one host
#
# None of this is visible to `lint`, `typecheck` or `pnpm -r test`, because those
# never read a Dockerfile. Like migrate-check.sh, this asserts the artefact
# rather than trusting that the file looks right.
#
# Usage: scripts/dockerfile-check.sh
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

red() { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }

SERVICES=(auth wallet game history payment vip referral ota realtime admin-risk responsible-gaming rewards tournaments api-gateway promotions personalization)
fail=0

echo "checking Dockerfile / package / port agreement ..."
declare -A seen_port=()

for svc in "${SERVICES[@]}"; do
  svc_dir="services/$svc"
  df="$svc_dir/Dockerfile"
  if [[ ! -f "$df" ]]; then
    red "  $svc: no Dockerfile"
    fail=1
    continue
  fi

  pkg="$(node -e "console.log(require('./services/$svc/package.json').name)")"
  build_target="$(grep -oE 'pnpm --filter @gp/[a-z0-9-]+ build' "$df" | head -1 | grep -oE '@gp/[a-z0-9-]+')"
  copy_target="$(grep -oE '^COPY services/[a-z0-9-]+ ' "$df" | head -1 | awk '{print $2}')"
  # /docs merges every service's openapi.yaml at runtime, so the gateway
  # deliberately copies the whole services tree instead of its own directory.
  # Treat that as evidence its own source is present; the build/run/entrypoint
  # assertions below still pin the image to @gp/api-gateway.
  if [[ "$svc" == "api-gateway" && -z "$copy_target" ]] && grep -qE '^COPY services \./services[[:space:]]*$' "$df"; then
    copy_target="services/api-gateway"
  fi
  run_target="$(grep -oE 'services/[a-z0-9-]+/dist/index\.js' "$df" | head -1 | cut -d/ -f2)"
  expose="$(grep -oE '^EXPOSE [0-9]+' "$df" | awk '{print $2}')"
  health_port="$(grep -oE 'HEALTHCHECK CMD wget -qO- http://[^ /]*:[0-9]+' "$df" | grep -oE '[0-9]+$' | head -1)"

  problems=()
  [[ "$build_target" == "$pkg" ]] || problems+=("builds $build_target, expected $pkg")
  [[ "$copy_target" == "services/$svc" ]] || problems+=("copies $copy_target, expected services/$svc")
  [[ "$run_target" == "$svc" ]] || problems+=("runs $run_target, expected $svc")

  # The CMD string being well formed says nothing about the file existing. Both
  # the rewards and tournaments images named services/<svc>/dist/index.js while no
  # such file was ever built, so the images would have started, crashed
  # immediately, and taken the CMD string check with them. The source entrypoint
  # is what has to exist for that dist path to be produced.
  entry_src="services/$svc/src/index.ts"
  [[ -f "$entry_src" ]] || problems+=("no $entry_src, so the CMD target cannot be built")
  # A root pnpm patch is read during `pnpm install --frozen-lockfile`. If the
  # image copies only the manifest and lockfile, the install dies with ENOENT
  # before any service source is built (the OTA image-smoke failure).
  if node -e "process.exit(require('./package.json').pnpm?.patchedDependencies ? 0 : 1)" 2>/dev/null; then
    grep -qx 'COPY patches ./patches' "$df" || problems+=("root declares pnpm patches but the image does not copy patches/")
  fi
  [[ -n "$expose" ]] || problems+=("no EXPOSE")
  [[ "$expose" == "$health_port" ]] || problems+=("EXPOSE $expose != healthcheck $health_port")

  # the port must also be the one the service's own env schema defaults to, or
  # the container listens somewhere the healthcheck never probes
  env_port="$(grep -oE 'PORT[^,]*default\(([0-9]+)\)' "services/$svc/src/env.ts" 2>/dev/null | grep -oE '[0-9]+\)$' | tr -d ')' | head -1)"
  if [[ -z "$env_port" ]]; then
    # services inheriting PORT from @gp/config get it pinned by ENV in the image
    grep -q "^ENV PORT=" "$df" || problems+=("inherits PORT from @gp/config but the image does not pin it")
  elif [[ -n "$expose" && "$env_port" != "$expose" ]]; then
    problems+=("env default port $env_port != EXPOSE $expose")
  fi

  # capture the whole path, not just the last segment: a greedy [^ ]* backtracks to
  # the final slash, so /v1/health would come out as /health and then look wrong
  hc_path="$(grep -oE 'HEALTHCHECK CMD wget -qO- http://[^ ]+' "$df" | head -1 | sed -E 's|.*http://[^/]+||')"
  # 127.0.0.1 rather than localhost: on Alpine `localhost` resolves to ::1 only and
  # the server binds IPv4, so the named form always fails and the container is
  # marked unhealthy while serving perfectly.
  if grep -q 'HEALTHCHECK.*http://localhost' "$df"; then
    problems+=("HEALTHCHECK uses localhost, which resolves to ::1 on Alpine and never matches an IPv4 listener")
  fi

  if [[ -n "$expose" ]]; then
    if [[ -n "${seen_port[$expose]:-}" ]]; then
      problems+=("port $expose already claimed by ${seen_port[$expose]}")
    fi
    seen_port[$expose]="$svc"
  fi

  # A frozen install still reads the root pnpm config. Since c296d10e that
  # config references a patch file and a local `file:` override; without these
  # two paths in the build context every image build dies with ENOENT before
  # any service code is built. Requiring them here catches the drift that the
  # real `image-smoke-check.sh` build exposed.
  if grep -q 'pnpm install' "$df" && grep -qE '^COPY .*package\.json' "$df"; then
    grep -qF 'COPY patches ./patches' "$df" || problems+=("filtered pnpm install but patches/ is not copied")
    grep -qF 'COPY apps/aviator-crash/security-patches ./apps/aviator-crash/security-patches' "$df" || problems+=("filtered pnpm install but the elliptic override tarball is not copied")
  fi

  # The healthcheck must probe a path the service actually serves.
  #
  # Running the image is what proved this matters. api-gateway probed `/health`
  # while registering `/v1/health`, so the probe fell through to the auth hook and
  # got 401 forever: the container served perfectly and was marked unhealthy, so
  # any orchestrator gating on health would restart-loop it. A static comparison
  # cannot be the proof -- scripts/image-smoke-check.sh runs the image -- but
  # catching a path typo here costs nothing instead of a five-minute build.
  if [[ -n "$hc_path" && -f "$svc_dir/src/app.ts" ]]; then
    if ! grep -qE "app\.(get|route)\(\s*\"${hc_path}\"" "$svc_dir/src/app.ts"; then
      problems+=("HEALTHCHECK probes ${hc_path} which src/app.ts does not register")
    fi
  fi

  if [[ ${#problems[@]} -eq 0 ]]; then
    green "  $svc ok ($pkg, port $expose)"
  else
    red "  $svc: ${problems[*]}"
    fail=1
  fi
done

# The imported @gg services are deployed from services/<name>/Dockerfile (see
# deploy.yml's matrix), not from great-gatsby/. They use a different image
# shape: a standalone build with a copied tsconfig.build.json and a CMD that
# runs services/<name>/dist/index.js. Leaving them out of this gate meant a
# broken copy-paste in a deployed Dockerfile passed while its unused twin in
# great-gatsby/ was checked. Keep the same "build the package, copy its source,
# run its artifact" guarantees for them.
LEGACY_SERVICES=(chat codenames game-engine gin-rummy leaderboard pictionary)
for svc in "${LEGACY_SERVICES[@]}"; do
  svc_dir="services/$svc"
  df="$svc_dir/Dockerfile"
  problems=()
  if [[ ! -f "$df" ]]; then
    red "  $svc: no deployed Dockerfile at $df"
    fail=1
    continue
  fi

  pkg="$(node -e "console.log(require('./services/$svc/package.json').name)")"
  grep -qF "pnpm --filter $pkg build" "$df" || problems+=("builds the wrong workspace package (expected $pkg)")
  grep -qF "COPY services/$svc/src" "$df" || problems+=("does not copy services/$svc/src")
  grep -qF "services/$svc/tsconfig.build.json" "$df" || problems+=("does not copy the tsconfig.build.json used by its build script")
  grep -qE "CMD \[\"node\"(, \"--import\", \"tsx\")?, \"services/$svc/dist/index\\.js\"\]" "$df" \
    || problems+=("CMD does not start services/$svc/dist/index.js")
  [[ -f "$svc_dir/src/index.ts" ]] || problems+=("no $svc_dir/src/index.ts, so the CMD target cannot be built")

  expose="$(grep -oE '^EXPOSE [0-9]+' "$df" | awk '{print $2}')"
  [[ -n "$expose" ]] || problems+=("no EXPOSE")
  grep -qF "ENV PORT=$expose" "$df" || problems+=("ENV PORT does not match EXPOSE $expose")
  if [[ -n "$expose" ]]; then
    if [[ -n "${seen_port[$expose]:-}" ]]; then
      problems+=("port $expose already claimed by ${seen_port[$expose]}")
    fi
    seen_port[$expose]="$svc"
  fi
  if grep -q 'pnpm install' "$df" && grep -qE '^COPY .*package\.json' "$df"; then
    grep -qF 'COPY patches ./patches' "$df" || problems+=("filtered pnpm install but patches/ is not copied")
    grep -qF 'COPY apps/aviator-crash/security-patches ./apps/aviator-crash/security-patches' "$df" \
      || problems+=("filtered pnpm install but the elliptic override tarball is not copied")
  fi

  if [[ ${#problems[@]} -eq 0 ]]; then
    green "  $svc ok ($pkg, port $expose, deployed services/ Dockerfile)"
  else
    red "  $svc: ${problems[*]}"
    fail=1
  fi
done

echo
if [[ $fail -eq 0 ]]; then
  green "every deployed Dockerfile declares a runnable start and a unique port"
  echo "  (this is a static check; scripts/image-smoke-check.sh is what actually builds and runs an image)"
  exit 0
fi
red "dockerfile check FAILED"
exit 1
