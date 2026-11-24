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
# SECURITY: the generated file contains NO secret values. Every credential is an
# environment reference of the form `${NAME:?message}`, so `docker compose config`
# and `docker compose up` fail immediately when an operator has not supplied one.
# There is deliberately no `:-dev-value` fallback: a predictable token, JWT key or
# database password in a tracked file is a credential that has already leaked.
# See .env.example / README.md for the local-dev path (NODE_ENV defaults to
# development; production must set NODE_ENV=production explicitly and supply real
# secrets).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

python3 - <<'PY'
import json, pathlib, re, sys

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

# Never emit a seeded superadmin. The admin-risk service treats both variables as
# optional; when they are absent no privileged row is created. Operators bootstrap
# an admin out of band with a one-off job and rotate the bootstrap credential at
# first login (see README.md). Generating a predictable `LLLL...` superadmin
# password in a tracked file handed every reader of the repository admin access.
OMIT = {"SEED_ADMIN_EMAIL", "SEED_ADMIN_PASSWORD"}

def env_ref(name):
    """A required interpolation with no fallback; compose fails on a missing value."""
    return "${%s:?set %s in the environment (see .env.example)}" % (name, name)

# Shared secrets are references, never values. The message is part of the
# interpolation, so an unset variable is a loud `docker compose config` error
# rather than a container that boots with a published development credential.
COMMON = {name: env_ref(name) for name in (
    "SERVICE_TOKEN", "JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "ADMIN_JWT_SECRET",
    "OTP_HMAC_SECRET", "CRYPTO_WEBHOOK_SECRET", "FIAT_WEBHOOK_SECRET",
)}
# Derived schemas declare this as a plain string, so the generic 32-L
# placeholder would be parsed as a CIDR and reject every proxy hop. Use
# the same private ranges @gp/config trusts in code.
COMMON.update({
    "TRUSTED_PROXY_IPS": "127.0.0.0/8,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,169.254.0.0/16,fc00::/7,fe80::/10",
    "CDN_BASE_URL": "http://cdn.localhost:9000",
    "CRYPTO_PROVIDER_BASE_URL": "http://crypto-provider.localhost:4010",
    "FIAT_PROVIDER_BASE_URL": "http://fiat-provider.localhost:4011",
})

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
    src = pathlib.Path(f"services/{svc}/src/env.ts").read_text()
    out = []
    for line in src.splitlines():
        m = re.match(r"^  ([A-Z][A-Z0-9_]*):\s*(.+?),?$", line)
        if m and m.group(2).lstrip().startswith("z."):
            out.append((m.group(1), m.group(2)))
    return out

def number(token):
    """Parse a zod numeric literal, including JS separators such as 60_000."""
    return token.replace("_", "")

def numeric_default(rule):
    m = re.search(r"\.default\(\s*(-?\d[\d_]*(?:\.\d+)?)\s*\)", rule)
    return number(m.group(1)) if m else None

def value_for(key, rule):
    """A value that satisfies the zod rule beside the key."""
    if key in COMMON:
        return COMMON[key]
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
    default_number = numeric_default(rule)
    if default_number is not None:
        return default_number
    dm = re.search(r"\.default\(\s*(true|false)\s*\)", rule)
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
            m = re.search(r"(?:\.min\(|positive\(\)\s*(?:&&|\)))\(?(\d[\d_]*)", rule)
            floor = int(number(m.group(1))) if m else lo
            v = max(lo, floor)
            if v <= hi:
                return str(v)
        # A large explicit floor (e.g. `.min(60_000)`) must not collapse to "1".
        return str(max(1, int(number(m.group(1))))) if m else "1"
    if ".boolean" in rule or "z.coerce.boolean" in rule:
        return "true"
    # a string: satisfy its own minimum, generously
    m = re.search(r"\.min\((\d+)\)", rule)
    return "L" * (int(m.group(1)) * 2 if m else 32)

def check_windows(service, env, rules):
    """Rate-limit windows of 1ms disable rate limiting; fail generation if one appears."""
    for key, value in env.items():
        if not key.endswith("_WINDOW_MS"):
            continue
        try:
            got = int(str(value))
        except ValueError:
            raise SystemExit(f"{service}: {key} is not numeric: {value!r}")
        if got < 1000:
            raise SystemExit(f"{service}: {key}={got} is below the 1000ms floor")
        default = numeric_default(rules.get(key, ""))
        if default is not None and got != int(float(default)):
            raise SystemExit(f"{service}: {key}={got} does not match schema default {default}")
    for key in ("RATELIMIT_WINDOW_MS", "GAMEPLAY_RATE_LIMIT_WINDOW_MS"):
        if key in rules and key not in env:
            raise SystemExit(f"{service}: {key} was not generated")

lines = [
    "# The whole platform as one stack: 21 core services, Postgres, Redis and",
    "# 3 imported extensions.",
    "#",
    "# GENERATED by scripts/compose-generate.sh -- do not hand-edit. Regenerate after",
    "# adding a service or moving a port.",
    "#",
    "# NO secrets are stored here. All credentials (service tokens, JWT keys, webhook",
    "# secrets, database and Redis passwords, Win2x bootstrap values) are required",
    "# `${VAR:?...}` interpolations: `docker compose config` and `up` fail if they are",
    "# unset. Local development defaults NODE_ENV to `development`; production must",
    "# set NODE_ENV=production and supply real secrets (see README.md / .env.example).",
    "#",
    "# Only the public edges (gateway, Aviator nginx, Win2x) publish a port, and only",
    "# on 127.0.0.1. Databases, Redis and internal services have no host ports.",
    "",
    "networks:",
    "  gp:",
    "    driver: bridge",
    "",
    "services:",
    "  postgres:",
    "    image: postgres:16-alpine",
    "    restart: unless-stopped",
    "    security_opt: [\"no-new-privileges:true\"]",
    "    environment:",
    "      POSTGRES_USER: gp",
    "      POSTGRES_PASSWORD: " + env_ref("GP_DB_PASSWORD"),
    "      POSTGRES_DB: gp",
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
    "    restart: unless-stopped",
    "    security_opt: [\"no-new-privileges:true\"]",
    "    # No published host port: stack services reach Redis as `redis:6379` on the",
    "    # compose network. Password is mandatory; an unauthenticated Redis would let",
    "    # any container on the network read sessions and rate-limit state.",
    "    environment:",
    "      REDIS_PASSWORD: " + env_ref("REDIS_PASSWORD"),
    "    command: [\"sh\", \"-c\", \"exec redis-server --appendonly yes --requirepass \\\"$$REDIS_PASSWORD\\\"\"]",
    "    networks: [gp]",
    "    healthcheck:",
    "      test: [\"CMD-SHELL\", \"REDISCLI_AUTH=\\\"$$REDIS_PASSWORD\\\" redis-cli ping | grep -q PONG\"]",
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
    # NODE_ENV is operator-controlled. A tracked file must never pair
    # `production` with a development credential, and no credential is tracked.
    env = {"NODE_ENV": "${NODE_ENV:-development}"}
    rules = {**base_keys(), **dict(schema_keys(svc))}
    for key, rule in rules.items():
        # REDIS_URL and DATABASE_URL are set from the stack's own service names
        # afterwards. Letting the generic resolver touch them is what produced
        # `REDIS_URL=http://redis-url.localhost:9999`, ioredis then read the path as
        # a filename and every service failed with `connect EACCES /`.
        if key in OPTIONAL or key in OMIT or key in ("REDIS_URL", "DATABASE_URL"):
            continue
        env[key] = value_for(key, rule)
    check_windows(svc, env, rules)
    schema = schema_of(svc)
    has_db = schema is not None
    if has_db:
        # The `?` in `${VAR:?}` would be read as the start of the URL query by
        # anything parsing DATABASE_URL (including scripts/stack-check.sh). Keep
        # the password as a plain required interpolation here and enforce its
        # presence with PGPASSWORD, which node-postgres uses when the URL has no
        # password. There is still no fallback value: an unset password fails at
        # `docker compose config`, not at a database connection.
        env["DATABASE_URL"] = ("postgres://gp:${GP_DB_PASSWORD}"
                               + f"@postgres:5432/gp?options=-csearch_path%3D{schema}")
        env["PGPASSWORD"] = env_ref("GP_DB_PASSWORD")
    env["REDIS_URL"] = "redis://:" + env_ref("REDIS_PASSWORD") + "@redis:6379"
    # COMMON goes last: several services take the required secrets from
    # `baseEnvSchema` in @gp/config rather than declaring them locally, so a
    # service-scoped scan misses them entirely -- which is why auth and api-gateway
    # both crash-looped on `JWT_ACCESS_SECRET: Required`.
    env.update(COMMON)
    env = {k: v for k, v in env.items() if v is not None}
    body = [f"  {svc}:", f"    image: gp/{svc}:local", "    restart: unless-stopped",
            "    security_opt: [\"no-new-privileges:true\"]", "    networks: [gp]"]
    # Internal services are never reachable from the host. The gateway is the
    # single public API edge; the two imported UIs have their own loopback ports.
    if svc == "api-gateway":
        body.append(f"    ports: [\"127.0.0.1:{port}:{port}\"]")
    body.append("    environment:")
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
# share the `gp` network with the audited services; no database port is published,
# and each UI is bound to loopback only.
EXTENSIONS = """
  # --- Imported gaming extensions -------------------------------------------
  # Aviator client: static SPA on nginx. Its nginx config proxies the legacy
  # /api/* and /socket.io/* surfaces to the gateway, so the browser only ever
  # talks to one origin and never sees a service token. Loopback only: external
  # traffic terminates at the platform edge (TLS nginx / ingress).
  aviator-crash:
    build:
      context: ../apps/aviator-crash
    image: gp/aviator-crash:local
    restart: unless-stopped
    security_opt: ["no-new-privileges:true"]
    networks: [gp]
    ports: ["127.0.0.1:4000:80"]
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
    security_opt: ["no-new-privileges:true"]
    networks: [gp]
    depends_on:
      aviator-crash:
        condition: service_started
    environment:
      BOT_STRATEGY: "${BOT_STRATEGY:-moderate}"
      BOT_HEADLESS: "${BOT_HEADLESS:-true}"
      BOT_BASE_URL: "${BOT_BASE_URL:-https://spribe.co/welcome}"
      BOT_ALLOW_NO_SANDBOX: "${BOT_ALLOW_NO_SANDBOX:-0}"
      # Chromium keeps its sandbox by default. BOT_ALLOW_NO_SANDBOX=1 is an
      # explicit, documented opt-in for hosts that cannot run user namespaces.

  # Dedicated MySQL for Win2x. Kept separate from the platform's Postgres: the
  # imported Laravel app speaks MySQL and owns a completely separate schema.
  # No host port: it is reachable only as `mysql` on the gp network.
  mysql:
    image: mysql:8.0
    restart: unless-stopped
    security_opt: ["no-new-privileges:true"]
    networks: [gp]
    volumes: [win2x-mysql:/var/lib/mysql]
    environment:
      MYSQL_ROOT_PASSWORD: ${WIN2X_DB_ROOT_PASSWORD:?set WIN2X_DB_ROOT_PASSWORD in the environment (see .env.example)}
      MYSQL_DATABASE: "${WIN2X_DB_NAME:-win2x}"
      MYSQL_USER: "${WIN2X_DB_USER:-win2x}"
      MYSQL_PASSWORD: ${WIN2X_DB_PASSWORD:?set WIN2X_DB_PASSWORD in the environment (see .env.example)}
    healthcheck:
      test: ["CMD-SHELL", "mysqladmin ping -h 127.0.0.1 -p\\\"$$MYSQL_ROOT_PASSWORD\\\""]
      interval: 10s
      timeout: 5s
      retries: 12

  win2x:
    build:
      context: ../apps/win2x
    image: gp/win2x:local
    restart: unless-stopped
    security_opt: ["no-new-privileges:true"]
    networks: [gp]
    # Loopback only; put a TLS reverse proxy in front for non-local use.
    ports: ["127.0.0.1:8100:80"]
    depends_on:
      mysql:
        condition: service_healthy
      redis:
        condition: service_healthy
    environment:
      APP_ENV: "${APP_ENV:-local}"
      APP_DEBUG: "${APP_DEBUG:-false}"
      APP_URL: "${WIN2X_APP_URL:-http://localhost:8100}"
      APP_KEY: ${WIN2X_APP_KEY:?set WIN2X_APP_KEY in the environment (see .env.example)}
      DB_CONNECTION: mysql
      DB_HOST: mysql
      DB_PORT: "3306"
      DB_DATABASE: "${WIN2X_DB_NAME:-win2x}"
      DB_USERNAME: "${WIN2X_DB_USER:-win2x}"
      DB_PASSWORD: ${WIN2X_DB_PASSWORD:?set WIN2X_DB_PASSWORD in the environment (see .env.example)}
      REDIS_HOST: redis
      REDIS_PORT: "6379"
      REDIS_PASSWORD: ${REDIS_PASSWORD:?set REDIS_PASSWORD in the environment (see .env.example)}
      # adminer.php is not shipped inside this image. This flag is not an access
      # control: never add an adminer.php to a host reachable from the internet.
      WIN2X_ADMINER_ENABLED: "${WIN2X_ADMINER_ENABLED:-false}"
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1/ >/dev/null || exit 1"]
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 30s
"""
lines += [EXTENSIONS]
lines += ["volumes:", "  pgdata:", "  win2x-mysql:", ""]

rendered = "\n".join(lines)
# Fail generation (rather than shipping) if a predictable credential sneaks back
# in through a schema default or a copied template.
for leaked in ("gp_dev_password", "win2xroot", "local-internal-service-token",
               "local-access-secret", "local-refresh-secret", "local-admin-secret",
               "LLLLLLLL", "minioadmin", "SEED_ADMIN_"):
    if leaked in rendered:
        raise SystemExit(f"generated stack contains a development credential ({leaked})")
pathlib.Path("infra/docker-compose.stack.yml").write_text(rendered)
print(f"wrote infra/docker-compose.stack.yml with {len(port_of)} core services + 3 extensions")
PY

python3 -c "
import yaml
d = yaml.safe_load(open('infra/docker-compose.stack.yml'))
print('parses; services:', len(d['services']))
"
echo "regenerated infra/docker-compose.stack.yml"
