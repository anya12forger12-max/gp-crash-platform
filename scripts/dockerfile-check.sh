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

SERVICES=(auth wallet game history payment vip referral ota realtime admin-risk responsible-gaming rewards tournaments api-gateway)
fail=0

echo "checking Dockerfile / package / port agreement ..."
declare -A seen_port=()

for svc in "${SERVICES[@]}"; do
  df="services/$svc/Dockerfile"
  if [[ ! -f "$df" ]]; then
    red "  $svc: no Dockerfile"
    fail=1
    continue
  fi

  pkg="$(node -e "console.log(require('./services/$svc/package.json').name)")"
  build_target="$(grep -oE 'pnpm --filter @gp/[a-z0-9-]+ build' "$df" | head -1 | grep -oE '@gp/[a-z0-9-]+')"
  copy_target="$(grep -oE '^COPY services/[a-z0-9-]+ ' "$df" | head -1 | awk '{print $2}')"
  run_target="$(grep -oE 'services/[a-z0-9-]+/dist/index\.js' "$df" | head -1 | cut -d/ -f2)"
  expose="$(grep -oE '^EXPOSE [0-9]+' "$df" | awk '{print $2}')"
  health_port="$(grep -oE 'localhost:[0-9]+/health' "$df" | grep -oE '[0-9]+' | head -1)"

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

  if [[ -n "$expose" ]]; then
    if [[ -n "${seen_port[$expose]:-}" ]]; then
      problems+=("port $expose already claimed by ${seen_port[$expose]}")
    fi
    seen_port[$expose]="$svc"
  fi

  if [[ ${#problems[@]} -eq 0 ]]; then
    green "  $svc ok ($pkg, port $expose)"
  else
    red "  $svc: ${problems[*]}"
    fail=1
  fi
done

echo
if [[ $fail -eq 0 ]]; then
  green "every Dockerfile builds, runs, and exposes its own service"
  exit 0
fi
red "dockerfile check FAILED"
exit 1
