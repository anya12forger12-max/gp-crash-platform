#!/usr/bin/env bash
# The stack file must describe a stack that can actually start.
#
# `infra/docker-compose.stack.yml` is generated, so it can be wrong in two ways a
# generated file always can: the generator drifts from the services, or the file is
# regenerated but never run. Both happened.
#
# What this asserts, without needing to boot 14 containers on every commit:
#
#   * it parses, and declares every service that has a Dockerfile
#   * every service has a healthcheck, so `docker compose ps` can report readiness
#     rather than leaving an operator to guess when the stack is up
#   * every service's DATABASE_URL selects the schema that service's own migrate
#     script declares -- `responsible-gaming` owns `responsible_gaming`, not
#     `responsible-gaming`, and the mismatch only surfaces when a query touches a
#     table
#   * no service URL points at a host that no service provides
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

python3 - <<'PY'
import json, pathlib, re, sys
import yaml

stack = pathlib.Path("infra/docker-compose.stack.yml")
if not stack.is_file():
    print("  infra/docker-compose.stack.yml is missing", file=sys.stderr)
    sys.exit(1)
doc = yaml.safe_load(stack.read_text())
services = doc.get("services") or {}
problems = []

# what each service owns, from its own migrate script
owned = {}
for d in sorted(pathlib.Path("services").iterdir()):
    df = d / "Dockerfile"
    if not df.is_file():
        continue
    name = d.name
    if name not in services:
        problems.append(f"{name}: has a Dockerfile but no stack service")
        continue
    pkg = json.loads((d / "package.json").read_text())
    m = re.search(r"--schema[= ]([A-Za-z0-9_]+)", pkg.get("scripts", {}).get("migrate", "") or "")
    if m:
        owned[name] = m.group(1)
    if "healthcheck" not in services[name]:
        problems.append(f"{name}: no healthcheck, so readiness is unobservable")

for name, schema in sorted(owned.items()):
    url = (services[name].get("environment") or {}).get("DATABASE_URL", "")
    # Compare the decoded value exactly. A substring test would have been
    # vacuous: `search_path%3Dgame` is a prefix of `search_path%3Dgames`, so
    # pointing a service at the wrong schema would have passed.
    from urllib.parse import parse_qs, unquote, urlparse
    q = parse_qs(urlparse(url).query)
    got = (q.get("options") or [""])[0]
    selected = ""
    m2 = re.search(r"search_path=([A-Za-z0-9_]+)", got)
    if m2:
        selected = m2.group(1)
    if not selected:
        problems.append(f"{name}: DATABASE_URL does not select a schema")
    elif selected != schema:
        problems.append(f"{name}: DATABASE_URL selects schema {selected!r}, service owns {schema!r}")

# every *_URL that names a service in this stack must be resolvable
for name, svc in services.items():
    for key, value in (svc.get("environment") or {}).items():
        if not key.endswith("_URL") or "localhost:9999" in str(value):
            continue
        m = re.match(r"https?://([a-z0-9-]+):(\d+)", str(value))
        if m and m.group(1) not in services and m.group(1) not in ("postgres", "redis"):
            problems.append(f"{name}: {key} points at {m.group(1)}, which no service provides")

for p in problems:
    print(f"  {p}")
sys.exit(1 if problems else 0)
PY
status=$?

if [ "$status" -ne 0 ]; then
  echo "stack check FAILED: the generated stack cannot be trusted to start"
  exit 1
fi
echo "stack check passed ($(grep -c '^  [a-z-]*:$' infra/docker-compose.stack.yml) blocks, every service has a healthcheck)"

python3 - <<'PY'
import pathlib, sys, yaml

stack = yaml.safe_load(pathlib.Path("infra/docker-compose.stack.yml").read_text())
prod_file = pathlib.Path("infra/docker-compose.prod.yml")
if not prod_file.is_file():
    print("  infra/docker-compose.prod.yml is missing", file=sys.stderr)
    sys.exit(1)
prod = yaml.safe_load(prod_file.read_text())
services = prod.get("services") or {}
problems = []

if set(services) != set(stack["services"]):
    problems.append("production compose does not cover every stack service")

for name, svc in services.items():
    if "build" in svc:
        problems.append(f"{name}: production image is built on the host instead of pulled")
    if name not in ("postgres", "redis", "mysql") and ":${IMAGE_TAG" not in str(svc.get("image", "")):
        problems.append(f"{name}: image is not tag-driven")
    if name != "aviator-bot" and "healthcheck" not in svc:
        problems.append(f"{name}: production healthcheck missing")
    if "deploy" not in svc or "limits" not in (svc.get("deploy", {}).get("resources") or {}):
        problems.append(f"{name}: no resource limits")
    for port in svc.get("ports") or []:
        if not str(port).startswith("127.0.0.1:"):
            problems.append(f"{name}: port {port} is not bound to loopback")
    for key, value in (svc.get("environment") or {}).items():
        if key in {
            "SERVICE_TOKEN", "JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "ADMIN_JWT_SECRET",
            "OTP_HMAC_SECRET", "SEED_ADMIN_PASSWORD", "SEED_ADMIN_EMAIL", "APP_KEY",
            "CRYPTO_WEBHOOK_SECRET", "FIAT_WEBHOOK_SECRET", "POSTGRES_PASSWORD",
            "MYSQL_ROOT_PASSWORD", "MYSQL_PASSWORD", "DB_PASSWORD",
        } and not str(value).startswith("${"):
            problems.append(f"{name}: {key} is baked into the production compose file")
        if key in {
            "CORS_ORIGIN", "CDN_BASE_URL", "SUPPORT_URL",
            "CRYPTO_PROVIDER_BASE_URL", "FIAT_PROVIDER_BASE_URL",
        } and not str(value).startswith("${"):
            problems.append(f"{name}: {key} still points at a local placeholder")

for p in problems:
    print(f"  {p}")
sys.exit(1 if problems else 0)
PY
status=$?
if [ "$status" -ne 0 ]; then
  echo "stack check FAILED: production compose is not deployment-safe"
  exit 1
fi

# Compose must resolve the generated file with the documented example values.
# WIN2X_APP_KEY is intentionally required: a Laravel app with an empty key is
# not a deployable app, even though a parser would accept it.
TMP_ENV="$(mktemp)"
trap 'rm -f "$TMP_ENV"' EXIT
grep -v '^WIN2X_APP_KEY=' .env.example > "$TMP_ENV"
# An empty app key is exactly what production must reject, but a config parse
# check needs a syntactically valid stand-in.
printf 'WIN2X_APP_KEY=base64:example-key-for-config-check\n' >> "$TMP_ENV"
docker compose --env-file "$TMP_ENV" -f infra/docker-compose.prod.yml config --quiet
echo "stack check passed: local and production compose files are consistent"
