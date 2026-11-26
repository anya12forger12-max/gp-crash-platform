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