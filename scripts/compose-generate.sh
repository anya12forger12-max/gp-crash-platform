#!/usr/bin/env bash
# Generate infra/docker-compose.stack.yml: the whole platform as one stack.
#
# The per-service environment is derived from each service's OWN env schema rather
# than copied from a template, because a template is a second source of truth that
# rots silently. The first version of this file hand-fed every required variable the
# string "local", which is shorter than the schema's own minimum, so all 14
# containers crash-looped on `SERVICE_TOKEN: String must contain at least 16
# character(s)`.
#
# Reading the zod constraint beside each key means a service that gains a new
# required variable gets a value that satisfies it, and a value that cannot satisfy
# it is loud rather than a runtime crash.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

python3 - <<'PY'
import json, pathlib, re

import yaml

port_of, url = {}, {}
for df in sorted(pathlib.Path("services").glob("*/Dockerfile")):
    m = re.search(r"ENV PORT=(\d+)", df.read_text())
    if m:
        port_of[df.parent.name] = m.group(1)

def schema_of(svc):
    """The Postgres schema a service owns, taken from its own migrate script.

    Not the directory name: `responsible-gaming` owns the schema `responsible_gaming`,
    so `search_path=responsible-gaming` pointed at a schema that does not exist and
    every query would have failed at the moment one actually touched a table.
    """
    pkg = json.loads(pathlib.Path(f"services/{svc}/package.json").read_text())
    m = re.search(r"--schema[= ]([A-Za-z0-9_]+)", pkg.get("scripts", {}).get("migrate", "") or "")
    return m.group(1) if m else None
for svc, port in port_of.items():
    url[svc] = f"http://{svc}:{port}"

# keys where the schema accepts the default, so an explicit value adds nothing
OPTIONAL = {
    "NODE_ENV", "HOST", "LOG_LEVEL", "PORT",
    "REQUIRE_AGE_ATTESTATION", "REQUIRE_AGE_VERIFICATION", "MIN_AGE", "AGE_MINIMUM",
    "FEED_MAX", "HEARTBEAT_MS", "STALE_SOCKET_MS", "SEED", "CLEANUP_INTERVAL_MS",
    "ACCESS_TOKEN_TTL_MS", "REFRESH_TOKEN_TTL_MS", "REDIS_SESSION_TTL_MS",
    "RATE_LIMIT_MAX_REQUESTS", "RATE_LIMIT_WINDOW_MS", "MONEY_RATE_LIMIT_MAX_REQUESTS",
    "SOCKET_MAX_EVENTS_PER_WINDOW", "SOCKET_EVENTS_WINDOW_MS",
    "PUBLIC_RATE_LIMIT_MAX_REQUESTS", "PUBLIC_RATE_LIMIT_WINDOW_MS",
    "ADMIN_RATE_LIMIT_MAX_REQUESTS", "ADMIN_RATE_LIMIT_WINDOW_MS",
    "CDN_BASE_URL", "CRYPTO_PROVIDER_BASE_URL", "FIAT_PROVIDER_BASE_URL",
    "CRYPTO_PROVIDER_API_KEY", "FIAT_PROVIDER_API_KEY", "PAYMENT_PROVIDER",
}
# shared internal secrets for a LOCAL stack. Development values only; the production
# shape is documented in .env.example and supplied by the environment.
COMMON = {
    "SERVICE_TOKEN": "${SERVICE_TOKEN:?set SERVICE_TOKEN in .env (see .env.example)}",
    "JWT_ACCESS_SECRET": "${JWT_ACCESS_SECRET:?set JWT_ACCESS_SECRET in .env (see .env.example)}",
    "JWT_REFRESH_SECRET": "${JWT_REFRESH_SECRET:?set JWT_REFRESH_SECRET in .env (see .env.example)}",
    "ADMIN_JWT_SECRET": "${ADMIN_JWT_SECRET:?set ADMIN_JWT_SECRET in .env (see .env.example)}",
    # Derived schemas declare this as a plain string, so the generic 32-L
    # placeholder would be parsed as a CIDR and reject every proxy hop. Use
    # the same private ranges @gp/config trusts in code.
    "TRUSTED_PROXY_IPS": "127.0.0.0/8,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,169.254.0.0/16,fc00::/7,fe80::/10",
    "CDN_BASE_URL": "http://cdn.localhost:9000",
    "CRYPTO_PROVIDER_BASE_URL": "http://crypto-provider.localhost:4010",
    "FIAT_PROVIDER_BASE_URL": "http://fiat-provider.localhost:4011",
}

def base_keys():
    """Keys every service inherits from `baseEnvSchema` in @gp/config.

    Several services take their required variables from the shared schema rather
    than declaring them locally -- auth needs the JWT secrets that way, and
    api-gateway needs the base service URLs that way. Scanning only the service's
    own file misses all of them, which is how a stack came up with
    `OTA_URL=http://ota-url.localhost:9999` and no `AUTH_URL` at all.
    """
    src = pathlib.Path("packages/config/src/index.ts").read_text()
    block = src.split("baseEnvSchema = z.object({", 1)[-1].split("})", 1)[0]
    return {m.group(1): m.group(2).strip().rstrip(",")
            for m in re.finditer(r"^\s{2}([A-Z][A-Z0-9_]*):\s*(.+?),?$", block, re.M)}

def schema_keys(svc):
    # A key's zod expression is often wrapped across lines, e.g.
    #   APK_DOWNLOAD_URL: z
    #     .union([z.string().url(), z.literal("")])
    #     .default("")
    # Reading only the first line silently omitted the key from Compose and
    # Kubernetes, so operators could not configure it at all. Join indented
    # continuation lines before deciding whether the key belongs to the schema.
    src = pathlib.Path(f"services/{svc}/src/env.ts").read_text()
    entries = []
    current = None
    for line in src.splitlines():
        m = re.match(r"^  ([A-Z][A-Z0-9_]*):\s*(.*)$", line)
        if m:
            if current:
                entries.append(current)
            current = (m.group(1), m.group(2).strip())
        elif current and line.startswith("    "):
            stripped = line.strip()
            if stripped and not stripped.startswith(("//", "*")):
                current = (current[0], current[1] + " " + stripped)
    if current:
        entries.append(current)
    # `APK_DOWNLOAD_URL: z` puts the dot on the next continuation line, so the
    # joined rule starts with `z .union(...)`, not `z.union(...)`.
    # `envBoolean(default)` is the local helper for boolean env flags: it is
    # still a zod rule, so it must not be dropped from the generated stack.
    return [(key, rule.rstrip(",")) for key, rule in entries
            if re.match(r"^z\s*\.", rule.lstrip()) or rule.startswith("envBoolean(")]

def numeric_default(expr):
    """Evaluate the plain integer arithmetic JS uses in schema defaults.

    Zod defaults such as `60_000` and `15 * 60 * 1000` are common here. Parsing
    only the leading digits used to turn a minute into `60` (and, via the
    generic positive-number fallback, into `1`), which silently broke token
    lifetimes, rate-limit windows and tournament capacity.
    """
    compact = expr.replace("_", "")
    if not re.fullmatch(r"\d+(?:\s*\*\s*\d+)*", compact):
        return None
    value = 1
    for factor in compact.split("*"):
        value *= int(factor.strip())
    return str(value)

# Shared secrets are never written into the generated stack. The compose file
# references the operator's environment instead, so a leaked checkout cannot
# leak a usable credential and a missing value fails at startup rather than
# silently running with an empty one.
SECRET_KEYS = {
    "SERVICE_TOKEN",
    "JWT_ACCESS_SECRET",
    "JWT_REFRESH_SECRET",
    "ADMIN_JWT_SECRET",
    "OTP_HMAC_SECRET",
    "SEED_ADMIN_EMAIL",
    "SEED_ADMIN_PASSWORD",
    "SEED_ADMIN_TOTP_SECRET",
    "CRYPTO_WEBHOOK_SECRET",
    "CRYPTO_PROVIDER_WEBHOOK_SECRET",
    "FIAT_WEBHOOK_SECRET",
    "FIAT_PROVIDER_WEBHOOK_SECRET",
    "PAYOUT_API_TOKEN",
}
# Optional credentials are still credentials: the local stack must reference the
# operator environment rather than a fabricated L-filled placeholder, which the
# predeploy secret scan (correctly) rejects.
LOCAL_OPTIONAL_SECRET_KEYS = {
    "OTP_DELIVERY_TOKEN",
    "OPERATOR_API_KEY",
    "OPERATOR_WEBHOOK_SECRET",
}
# Browser-facing URLs must not bake in `localhost` in the generated stack: that
# host is not a service in the stack and the URL checker (correctly) rejects it.
LOCAL_ENV_FROM_ENV = {
    "OPERATOR_LAUNCH_BASE_URL",
}
# The generated local stack runs auth with NODE_ENV=production, where console
# OTP delivery is rejected by the auth schema. Those two values must come from
# the operator just as they do in the production compose.
LOCAL_REQUIRED_ENV = {
    "OTP_DELIVERY_MODE",
    "OTP_DELIVERY_URL",
}

def value_for(key, rule):
    """A value that satisfies the zod rule beside the key."""
    if key in SECRET_KEYS:
        # Require the operator's value; do not embed a usable default.
        return "${" + key + ":?set " + key + " in .env (see .env.example)}"
    if key in LOCAL_OPTIONAL_SECRET_KEYS or key in LOCAL_ENV_FROM_ENV:
        return "${" + key + ":-}"
    if key in LOCAL_REQUIRED_ENV:
        return "${" + key + ":?required}"
    # `envBoolean(false)` carries its default as the argument; the generic
    # `.default(...)` patterns below never see it.
    em = re.match(r"envBoolean\(\s*(true|false)\s*\)", rule)
    if em:
        return em.group(1)
    if key.endswith("_URL"):
        # `OTA_URL` names the `ota` service; the constant is upper case and the
        # service name is not, so a plain lookup misses every one of them
        target = key.removesuffix("_URL").lower().replace("_", "-")
        if target in url:
            return url[target]
    # The schema's own default is the most faithful value there is: it is what
    # the service documents for an unset variable, and it is a value the schema
    # author chose to be meaningful. The fabricated placeholder below is only a
    # fallback, and for any key whose VALUE is consulted it was actively wrong:
    # `REALTIME_SOCKET_PATH: z.string().default("/socket.io/")` came out as 32
    # L's, `new URL("LLLL..", realtimeUrl)` resolved it as a relative path, and
    # every /ws handshake 404'd; CORS_ORIGIN as 32 L's allowed no browser
    # origin at all. Checked after the _URL mapping, because a URL default may
    # name localhost while inside compose the service has its own host name.
    dm = re.search(r"\.default\(\s*([\"'])(.*?)\1\s*\)", rule)
    if dm:
        return dm.group(2)
    dm = re.search(r"\.default\(\s*([^)]+)\s*\)", rule)
    if dm:
        n = numeric_default(dm.group(1))
        if n is not None:
            return n
    dm = re.search(r"\.default\(\s*(-?\d+(?:\.\d+)?|true|false)\s*\)", rule)
    if dm:
        return dm.group(1)
    if ".url(" in rule or ".url()" in rule:
        return f"http://{key.lower().replace('_', '-')}.localhost:9999"
    if ".email(" in rule:
        return f"seed-{key.lower().replace('_', '-')}@example.test"
    if ".enum(" in rule:
        first = re.search(r"\.enum\(\[([^\]]+)\]", rule)
        if first:
            return first.group(1).split(",")[0].strip().strip('"\'')
    if "z.coerce.number" in rule or re.search(r"z\.number\(\)", rule):
        for lo, hi in ((1, 3), (1, 60), (100, 900), (1000, 9999)):
            m = re.search(r"(?:\.min\(|positive\(\)\s*(?:&&|\)))\(?(\d+)", rule)
            floor = int(m.group(1)) if m else lo
            v = max(lo, floor)
            if v <= hi:
                return str(v)
        return "1"
    if ".boolean" in rule or "z.coerce.boolean" in rule:
        return "true"
    # a string: satisfy its own minimum, generously
    m = re.search(r"\.min\((\d+)\)", rule)
    return "L" * (int(m.group(1)) * 2 if m else 32)

lines = [
"# The whole platform as one stack: 21 services, Postgres and Redis.",
"#",
"# GENERATED by scripts/compose-generate.sh -- do not hand-edit. Regenerate after",
"# adding a service or moving a port.",
"#",
"# Every value below is a LOCAL development value. Real deployments supply these",
"# from the environment; `.env.example` documents the production shape and nothing",
"# here is a secret.",
"#",
"# Per-service env is derived from each service's OWN env schema, so the file cannot",
"# drift from what a service actually requires.",
"",
"networks:",
"  gp:",
"    driver: bridge",
"",
"services:",
"  postgres:",
"    image: postgres:16-alpine",
"    environment:",
"      POSTGRES_USER: gp",
"      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD in .env (see .env.example)}",
"      POSTGRES_DB: gp",
"    ports: [\"5432:5432\"]",
"    networks: [gp]",
"    volumes: [pgdata:/var/lib/postgresql/data]",
"    healthcheck:",
"      test: [\"CMD-SHELL\", \"pg_isready -U gp -d gp\"]",
"      interval: 5s",
"      timeout: 3s",
"      retries: 20",
"",
"  redis:",
"    image: redis:7-alpine",
"    # No published host port: stack services reach Redis as `redis:6379` on the",
"    # compose network. Publishing 6379 here collides with the gp-redis container",
"    # that host-side tooling runs on the same port (README, image smoke checks),",
"    # which fails the whole stack at `up` with `address already in use`.",
"    networks: [gp]",
"    healthcheck:",
"      test: [\"CMD-SHELL\", \"redis-cli ping | grep -q PONG\"]",
"      interval: 5s",
"      timeout: 3s",
"      retries: 20",
"",
]

def healthcheck(path, port):
    return ("    healthcheck:\n"
            f"      test: [\"CMD-SHELL\", \"wget -qO- http://127.0.0.1:{port}{path} || exit 1\"]\n"
            "      interval: 10s\n      timeout: 5s\n      retries: 12\n      start_period: 20s")

for svc in sorted(port_of):
    port = port_of[svc]
    env = {"NODE_ENV": "production"}
    rules = {**base_keys(), **dict(schema_keys(svc))}
    for key, rule in rules.items():
        # REDIS_URL and DATABASE_URL are set from the stack's own service names
        # afterwards. Letting the generic resolver touch them is what produced
        # `REDIS_URL=http://redis-url.localhost:9999`, ioredis then read the path as
        # a filename and every service failed with `connect EACCES /`.
        if key in OPTIONAL or key in ("REDIS_URL", "DATABASE_URL"):
            continue
        env[key] = value_for(key, rule)
    schema = schema_of(svc)
    has_db = schema is not None
    if has_db:
        # Keep this interpolation free of `:`/`?` so urlparse in stack-check can
        # read `options=-csearch_path%3D...`; the required POSTGRES_PASSWORD
        # entry above still makes a missing value fail at compose interpolation.
        env["DATABASE_URL"] = f"postgres://gp:${{POSTGRES_PASSWORD}}@postgres:5432/gp?options=-csearch_path%3D{schema}"
    env["REDIS_URL"] = "redis://redis:6379"
    # COMMON goes last: several services take the required secrets from
    # `baseEnvSchema` in @gp/config rather than declaring them locally, so a
    # service-scoped scan misses them entirely -- which is why auth and api-gateway
    # both crash-looped on `JWT_ACCESS_SECRET: Required`.
    env.update(COMMON)
    env = {k: v for k, v in env.items() if v is not None}
    body = [f"  {svc}:", f"    image: gp/{svc}:local", "    restart: unless-stopped",
            "    networks: [gp]", f"    ports: [\"{port}:{port}\"]", "    environment:"]
    for k in sorted(env):
        body.append(f"      {k}: \"{env[k]}\"")
    deps = ["      redis:", "        condition: service_healthy"]
    if has_db:
        deps = ["      postgres:", "        condition: service_healthy"] + deps
    body.append("    depends_on:")
    body += deps
    body.append(healthcheck("/v1/health" if svc == "api-gateway" else "/health", port))
    lines += ["\n".join(body), ""]

# Imported gaming extensions are built from this tree rather than pulled as
# images, so `docker compose up --build` keeps them in lockstep with main. They
# share the `gp` network with the audited services; only their own ports and
# their own MySQL instance are published/created.
EXTENSIONS = """
  # --- Imported gaming extensions -------------------------------------------
  # Admin dashboard: static SPA on nginx. The documented admin.<domain> host
  # must reach the dashboard, not admin-risk's JSON API. /v1/admin/* calls are
  # proxied to the gateway by apps/admin/nginx.conf.
  admin:
    build:
      context: ..
      dockerfile: apps/admin/Dockerfile
    image: gp/admin:local
    restart: unless-stopped
    networks: [gp]
    ports: ["5174:80"]
    depends_on:
      api-gateway:
        condition: service_healthy
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1/ >/dev/null || exit 1"]
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 10s

  # Aviator client: static SPA on nginx. Its nginx config proxies the legacy
  # /api/* and /socket.io/* surfaces to the gateway, so the browser only ever
  # talks to one origin and never sees a service token.
  aviator-crash:
    build:
      context: ../apps/aviator-crash
    image: gp/aviator-crash:local
    restart: unless-stopped
    networks: [gp]
    ports: ["4000:80"]
    depends_on:
      api-gateway:
        condition: service_healthy
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1/ >/dev/null || exit 1"]
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 10s

  # Database-adjacent companion. It drives the external Spribe client and has
  # no listening API of its own; restart is disabled so an unreachable external
  # game cannot turn into an endless restart loop during `up`.
  aviator-bot:
    build:
      context: ../tools/aviator-bot
    image: gp/aviator-bot:local
    restart: "no"
    networks: [gp]
    depends_on:
      aviator-crash:
        condition: service_started
    environment:
      BOT_STRATEGY: "${BOT_STRATEGY:-moderate}"
      BOT_HEADLESS: "${BOT_HEADLESS:-true}"
      BOT_BASE_URL: "${BOT_BASE_URL:-https://spribe.co/welcome}"

  # Dedicated MySQL for Win2x. Kept separate from the platform's Postgres: the
  # imported Laravel app speaks MySQL and owns a completely separate schema.
  mysql:
    image: mysql:8.0
    restart: unless-stopped
    networks: [gp]
    volumes: [win2x-mysql:/var/lib/mysql]
    environment:
      MYSQL_ROOT_PASSWORD: "${WIN2X_DB_ROOT_PASSWORD:-win2xroot}"
      MYSQL_DATABASE: "${WIN2X_DB_NAME:-win2x}"
      MYSQL_USER: "${WIN2X_DB_USER:-win2x}"
      MYSQL_PASSWORD: "${WIN2X_DB_PASSWORD:-win2x}"
    healthcheck:
      test: ["CMD-SHELL", "mysqladmin ping -h 127.0.0.1 -p${WIN2X_DB_ROOT_PASSWORD:-win2xroot}"]
      interval: 10s
      timeout: 5s
      retries: 12

  win2x:
    build:
      context: ../apps/win2x
    image: gp/win2x:local
    restart: unless-stopped
    networks: [gp]
    ports: ["8100:80"]
    depends_on:
      mysql:
        condition: service_healthy
      redis:
        condition: service_healthy
    environment:
      APP_ENV: "${APP_ENV:-local}"
      APP_DEBUG: "${APP_DEBUG:-true}"
      APP_URL: "${WIN2X_APP_URL:-http://localhost:8100}"
      APP_KEY: "${WIN2X_APP_KEY:-}"
      DB_CONNECTION: mysql
      DB_HOST: mysql
      DB_PORT: "3306"
      DB_DATABASE: "${WIN2X_DB_NAME:-win2x}"
      DB_USERNAME: "${WIN2X_DB_USER:-win2x}"
      DB_PASSWORD: "${WIN2X_DB_PASSWORD:-win2x}"
      REDIS_HOST: redis
      REDIS_PORT: "6379"
      GAME_SERVICE_TOKEN: "${WIN2X_GAME_SERVICE_TOKEN:-}"
      # Off by default: adminer.php exposes the full database and .env secrets.
      WIN2X_ADMINER_ENABLED: "${WIN2X_ADMINER_ENABLED:-false}"
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1/ >/dev/null || exit 1"]
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 30s
"""
lines[2] = ("# The whole platform as one stack: 21 core services, Postgres, Redis and "
            "4 static/bot extensions.")
lines += [EXTENSIONS]
lines += ["volumes:", "  pgdata:", "  win2x-mysql:", ""]
pathlib.Path("infra/docker-compose.stack.yml").write_text("\n".join(lines))
print(f"wrote infra/docker-compose.stack.yml with {len(port_of)} core services + 4 static/bot extensions")

# A production companion, derived from the same generated graph. The local stack
# deliberately bakes in development secrets and publishes every service port; a
# deployment must pull pre-built images, take secrets from the environment, bind
# only the public entrypoints to loopback and cap container resources. Keeping it
# in this generator means a new service cannot be missing from production.
prod = yaml.safe_load("\n".join(lines))
SECRET_KEYS = {
    "SERVICE_TOKEN", "JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "ADMIN_JWT_SECRET",
    "OTP_HMAC_SECRET", "SEED_ADMIN_PASSWORD", "SEED_ADMIN_EMAIL", "SEED_ADMIN_TOTP_SECRET",
    "PROTOCOL_API_KEY", "PROTOCOL_API_SECRET",
}
OPTIONAL_SECRET_KEYS = {
    "CRYPTO_PROVIDER_API_KEY", "CRYPTO_PROVIDER_WEBHOOK_SECRET",
    "FIAT_PROVIDER_API_KEY", "FIAT_PROVIDER_WEBHOOK_SECRET",
    "OTP_DELIVERY_TOKEN", "OPERATOR_API_KEY", "OPERATOR_WEBHOOK_SECRET",
}
# Service env names that differ from the documented .env.example names.
RENAMED_ENV = {
    "CRYPTO_WEBHOOK_SECRET": "CRYPTO_PROVIDER_WEBHOOK_SECRET",
    "FIAT_WEBHOOK_SECRET": "FIAT_PROVIDER_WEBHOOK_SECRET",
}
# Local-stack placeholders that must never survive into a production compose file.
REQUIRED_ENV = {
    "CDN_BASE_URL", "CORS_ORIGIN", "SUPPORT_URL", "APK_DOWNLOAD_URL",
    "CRYPTO_PROVIDER_BASE_URL", "FIAT_PROVIDER_BASE_URL", "OPERATOR_LAUNCH_BASE_URL",
    # The auth schema refuses console delivery in production, so a generated
    # placeholder would make every auth pod crash-loop at startup.
    "OTP_DELIVERY_MODE", "OTP_DELIVERY_URL",
}
LOOPBACK_PORTS = {"api-gateway", "aviator-crash", "win2x"}
LIMITS = {
    "postgres": ("2.0", "2G"), "mysql": ("1.0", "1G"), "redis": ("0.5", "512M"),
    "api-gateway": ("1.0", "1G"), "realtime": ("1.0", "1G"), "game": ("1.0", "1G"),
}
INFRA_IMAGES = {"postgres", "redis", "mysql"}
for name, service in prod["services"].items():
    service.pop("build", None)
    if name not in INFRA_IMAGES:
        service["image"] = (
            "${REGISTRY:-ghcr.io/anya12forger12-max/gp-crash-platform}/"
            f"{name}:${{IMAGE_TAG:?required}}"
        )
    if name == "aviator-bot":
        # A tool that drives an external site, not a public API. Deploy it only
        # when explicitly requested with --profile tools.
        service["profiles"] = ["tools"]
        service["restart"] = "no"
    if name == "postgres":
        # Runtime DSNs now come from DATABASE_URL (the same managed database CI
        # migrates). Keep the local Postgres for dev parity, but never start it
        # in a production `up` unless explicitly requested.
        service["profiles"] = ["local-db"]
    if name != "postgres" and "depends_on" in service:
        service["depends_on"].pop("postgres", None)
        if not service["depends_on"]:
            service.pop("depends_on")
    service.pop("ports", None)
    if name in LOOPBACK_PORTS:
        published = "8080:8080" if name == "api-gateway" else ("4000:80" if name == "aviator-crash" else "8100:80")
        service["ports"] = [f"127.0.0.1:{published}"]
    service["restart"] = "unless-stopped" if name != "aviator-bot" else "no"
    cpu, memory = LIMITS.get(name, ("0.5", "512M"))
    service["deploy"] = {
        "resources": {
            "limits": {"cpus": cpu, "memory": memory},
            "reservations": {"memory": "128M"},
        }
    }
    service["logging"] = {
        "driver": "json-file",
        "options": {"max-size": "10m", "max-file": "3"},
    }
    env = service.get("environment") or {}
    for key, value in list(env.items()):
        text = str(value)
        if name == "postgres" and key in ("POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB"):
            env[key] = "${" + key + (":-gp}" if key == "POSTGRES_DB" else ":?required}")
        elif name == "mysql" and key.startswith("MYSQL_"):
            source = {
                "MYSQL_ROOT_PASSWORD": "WIN2X_DB_ROOT_PASSWORD",
                "MYSQL_DATABASE": "WIN2X_DB_NAME",
                "MYSQL_USER": "WIN2X_DB_USER",
                "MYSQL_PASSWORD": "WIN2X_DB_PASSWORD",
            }[key]
            env[key] = "${" + source + ":?required}"
        elif name == "win2x" and key == "APP_ENV":
            env[key] = "production"
        elif name == "win2x" and key == "APP_DEBUG":
            env[key] = "false"
        elif name == "win2x" and key in ("APP_KEY", "APP_URL"):
            env[key] = "${WIN2X_" + ("APP_KEY" if key == "APP_KEY" else "APP_URL") + ":?required}"
        elif name == "win2x" and key == "GAME_SERVICE_TOKEN":
            # The legacy middleware fails closed; an unset token would make every
            # internal game-control endpoint unusable in production.
            env[key] = "${WIN2X_GAME_SERVICE_TOKEN:?required}"
        elif name == "win2x" and key in ("DB_DATABASE", "DB_USERNAME", "DB_PASSWORD"):
            source = {
                "DB_DATABASE": "WIN2X_DB_NAME",
                "DB_USERNAME": "WIN2X_DB_USER",
                "DB_PASSWORD": "WIN2X_DB_PASSWORD",
            }[key]
            env[key] = "${" + source + ":?required}"
        elif key in RENAMED_ENV:
            # The service marks these optional for dev/test, but payment hard-fails
            # in production when a webhook secret is missing. An explicit empty
            # value (`:-`) fails schema parsing before that error can be reported,
            # so production Compose must require a real value.
            env[key] = "${" + RENAMED_ENV[key] + ":?required}"
        elif key in SECRET_KEYS:
            env[key] = "${" + key + ":?required}"
        elif key in OPTIONAL_SECRET_KEYS:
            env[key] = "${" + key + ":-}"
        elif key in REQUIRED_ENV:
            env[key] = "${" + key + ":?required}"
        elif key == "DATABASE_URL":
            # CI migrates with secrets.DATABASE_URL. Runtime pods must reach
            # that same managed database, not the in-stack dev Postgres, and
            # only need to add their own search_path to the base DSN.
            schema = re.search(r"search_path(?:%3D|=)([A-Za-z0-9_]+)", text)
            if not schema:
                raise SystemExit(f"{name}: DATABASE_URL has no search_path: {text}")
            env[key] = "${DATABASE_URL:?required}?options=-csearch_path%3D" + schema.group(1)
        elif key == "REDIS_URL":
            env[key] = "redis://redis:6379"
    if env:
        service["environment"] = env

prod_header = """# GENERATED by scripts/compose-generate.sh -- do not hand-edit.
#
# Production deployment of the same services as infra/docker-compose.stack.yml.
# Images are pulled (never built on the host), secrets come from the environment,
# databases and internal services are not published, and only the three public
# entrypoints bind to 127.0.0.1 for a host reverse proxy.
#
# DATABASE_URL is the single base DSN: CI uses it for migrations and each
# runtime service derives its own search_path from it. The local Postgres
# service is kept only under the `local-db` profile and is not started by a
# normal production `up`.
#
# Usage:
#   set -a; . ./.env; set +a
#   docker compose --env-file .env -f infra/docker-compose.prod.yml pull
#   docker compose --env-file .env -f infra/docker-compose.prod.yml up -d
#
# REGISTRY and IMAGE_TAG select the pushed image tag. IMAGE_TAG is required:
# CI never publishes a :latest alias, so a missing tag must fail before a pull
# silently targets a stale or non-existent image. Every other :?required
# variable must be present or Compose fails before starting anything.
"""
prod_path = pathlib.Path("infra/docker-compose.prod.yml")
prod_path.write_text(prod_header + "\n" + yaml.safe_dump(prod, sort_keys=False, default_flow_style=False))
print(f"wrote infra/docker-compose.prod.yml with {len(prod['services'])} services")
PY

python3 -c "
import yaml
d = yaml.safe_load(open('infra/docker-compose.stack.yml'))
print('parses; services:', len(d['services']))
"
echo "regenerated infra/docker-compose.stack.yml"
