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
#   * every service has a healthcheck, so `docker-compose ps` can report readiness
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
    # Only the gateway may be published on the host. Every other service is
    # internal: publishing its port bypasses the gateway's auth, rate limits and
    # trusted-proxy checks, which is how an internal debit route became public.
    if "ports" in services[name] and name != "api-gateway":
        problems.append(f"{name}: publishes a host port; only api-gateway may be public")

pg_ports = (doc.get("services", {}).get("postgres", {}) or {}).get("ports") or []
if any(not str(p).startswith("127.0.0.1:") for p in pg_ports):
    problems.append("postgres must bind to loopback only; a public database is not a dev convenience")

# nginx is the only intended public entry. A generator that restores
# "8080:8080" puts the unauthenticated internal/admin proxy paths on the host.
gw_ports = (services.get("api-gateway", {}).get("ports") or [])
if any(not str(p).startswith("127.0.0.1:") for p in gw_ports):
    problems.append("api-gateway must bind to loopback only; nginx is the public entry point")
for name in ("api-gateway", "admin-risk"):
    trusted = str((services.get(name, {}).get("environment") or {}).get("TRUSTED_PROXY_IPS", ""))
    if not trusted.startswith("${TRUSTED_PROXY_IPS:-"):
        problems.append(f"{name}: TRUSTED_PROXY_IPS must be operator-overridable, got {trusted!r}")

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

# Time windows are consumed as milliseconds. A generator that missed TS numeric
# separators (`60_000`) used to emit "1" for every rate-limit window, turning
# each one into a one-millisecond bucket that denied almost every request.
windows = {}
for name, svc in services.items():
    for key, value in (svc.get("environment") or {}).items():
        if not key.endswith("_WINDOW_MS"):
            continue
        raw = str(value)
        try:
            n = int(raw)
        except ValueError:
            problems.append(f"{name}: {key}={raw!r} is not an integer millisecond value")
            continue
        windows.setdefault(name, {})[key] = n
        if n < 1000:
            problems.append(f"{name}: {key}={n} is below 1000ms (bad generator default?)")

for service, keys in {
    "api-gateway": [
        "RATE_LIMIT_WINDOW_MS", "GAMEPLAY_RATE_LIMIT_WINDOW_MS",
        "ADMIN_RATE_LIMIT_WINDOW_MS", "PUBLIC_RATE_LIMIT_WINDOW_MS",
    ],
    "auth": ["RATELIMIT_WINDOW_MS"],
    "game": ["RATELIMIT_WINDOW_MS"],
}.items():
    for key in keys:
        if windows.get(service, {}).get(key) != 60000:
            problems.append(f"{service}: {key} must be 60000, got {windows.get(service, {}).get(key)!r}")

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
import os, pathlib, re, sys, yaml

stack = yaml.safe_load(pathlib.Path("infra/docker-compose.stack.yml").read_text())
# Tests can point this at a modified copy without touching the tracked file.
prod_file = pathlib.Path(os.environ.get("PROD_COMPOSE_FILE", "infra/docker-compose.prod.yml"))
if not prod_file.is_file():
    print(f"  {prod_file} is missing", file=sys.stderr)
    sys.exit(1)
prod = yaml.safe_load(prod_file.read_text())
services = prod.get("services") or {}
problems = []
BAD_NUMERIC = {
    "ADMIN_JWT_TTL_MS", "GAMEPLAY_RATE_LIMIT_WINDOW_MS", "RATELIMIT_WINDOW_MS", "MAX_ENTRIES",
}

# This branch deploys as a single VPS stack: nginx is the only public edge and
# the in-stack Postgres/Redis are deliberate. The upstream gate assumed an
# external database and a public gateway, so allow the extra edge/UI services
# here while keeping the safety property that matters: no service other than
# nginx may publish a host port.
edge_services = {"nginx"}
infra_services = {"postgres", "redis", "mysql"}
missing_services = set(stack["services"]) - set(services)
if missing_services:
    problems.append(f"production compose omits stack services: {', '.join(sorted(missing_services))}")

for name, svc in services.items():
    if "build" in svc:
        problems.append(f"{name}: production image is built on the host instead of pulled")
    if name not in infra_services | edge_services and "${GP_IMAGE_TAG" not in str(svc.get("image", "")):
        problems.append(f"{name}: image is not tag-driven (expected ${{GP_IMAGE_TAG...}})")
    if name != "aviator-bot" and "healthcheck" not in svc:
        problems.append(f"{name}: production healthcheck missing")
    if "deploy" not in svc or "limits" not in (svc.get("deploy", {}).get("resources") or {}):
        problems.append(f"{name}: no resource limits")
    if name != "postgres":
        env = svc.get("environment") or {}
        if "DATABASE_URL" in env:
            dsn = str(env["DATABASE_URL"])
            if "@postgres:5432" not in dsn or "${POSTGRES_PASSWORD:" not in dsn:
                problems.append(f"{name}: DATABASE_URL must use the in-stack Postgres with a required password")
    for port in svc.get("ports") or []:
        public_port = str(port).strip("'\"").startswith(("80:80", "443:443"))
        if name not in edge_services and not str(port).startswith("127.0.0.1:"):
            problems.append(f"{name}: port {port} is not bound to loopback")
        elif name in edge_services and not public_port:
            problems.append(f"{name}: only 80/443 may be published publicly, not {port}")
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
        if key in {"CRYPTO_WEBHOOK_SECRET", "FIAT_WEBHOOK_SECRET"} and ":?" not in str(value):
            problems.append(f"{name}: {key} allows an empty webhook secret in production")
    for key in BAD_NUMERIC:
        if key in (svc.get("environment") or {}) and str((svc["environment"])[key]).strip("'\"") == "1":
            problems.append(f"{name}: {key}=1 is the broken numeric-default fallback")

if "APK_DOWNLOAD_URL" not in (services.get("ota", {}).get("environment") or {}):
    problems.append("ota has no APK_DOWNLOAD_URL in the production environment")

# More generally, any copied numeric default written with underscores or JS
# multiplication (60_000, 15 * 60 * 1000) must reach Compose as its real value.
# The generator once parsed only the leading digits and silently shortened
# several TTLs and windows by orders of magnitude.
def evaluated_number(expr):
    compact = expr.replace("_", "")
    if not re.fullmatch(r"\d+(?:\s*\*\s*\d+)*", compact):
        return None
    out = 1
    for factor in compact.split("*"):
        out *= int(factor.strip())
    return str(out)

schemas = sorted(pathlib.Path("services").glob("*/src/env.ts"))
schemas.append(pathlib.Path("packages/config/src/index.ts"))
for schema in schemas:
    for line in schema.read_text().splitlines():
        m = re.search(r"^\s*([A-Z][A-Z0-9_]*):\s*.*?\.default\(\s*([0-9][0-9_\s*]*)\s*\)", line)
        if not m or ("_" not in m.group(2) and "*" not in m.group(2)):
            continue
        expected = evaluated_number(m.group(2))
        for name, svc in services.items():
            got = (svc.get("environment") or {}).get(m.group(1))
            if got is not None and str(got).strip("'\"") != expected:
                problems.append(
                    f"{name}: {m.group(1)} is {got!r}, schema default {m.group(2)} means {expected}"
                )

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
# Some values are intentionally required-by-interpolation: an empty Laravel app
# key, empty webhook secrets and a missing image tag are exactly what production
# must reject, but a config parse check needs syntactically valid stand-ins.
TMP_ENV="$(mktemp)"
trap 'rm -f "$TMP_ENV"' EXIT
grep -vE '^(WIN2X_APP_KEY|CRYPTO_PROVIDER_WEBHOOK_SECRET|FIAT_PROVIDER_WEBHOOK_SECRET)=' .env.example > "$TMP_ENV"
printf '%s\n' \
  'WIN2X_APP_KEY=base64:example-key-for-config-check' \
  'CRYPTO_PROVIDER_WEBHOOK_SECRET=example-webhook-secret-0123456789' \
  'FIAT_PROVIDER_WEBHOOK_SECRET=example-webhook-secret-0123456789' \
  'APK_DOWNLOAD_URL=https://example.invalid/gp-crash-release.apk' \
  'IMAGE_TAG=check-only' >> "$TMP_ENV"
docker compose --env-file "$TMP_ENV" -f infra/docker-compose.prod.yml config --quiet
echo "stack check passed: local and production compose files are consistent"

