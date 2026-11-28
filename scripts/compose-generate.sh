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
import ast, json, pathlib, re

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
    "RATE_LIMIT_MAX_REQUESTS", "MONEY_RATE_LIMIT_MAX_REQUESTS",
    "SOCKET_MAX_EVENTS_PER_WINDOW",
    "PUBLIC_RATE_LIMIT_MAX_REQUESTS",
    "ADMIN_RATE_LIMIT_MAX_REQUESTS",
    # Optional override that deliberately falls back to SERVICE_TOKEN via
    # walletServiceToken(); emitting a fabricated placeholder would break auth.
    "WALLET_SERVICE_TOKEN",
    # *_WINDOW_MS are deliberately NOT optional: they are millisecond controls
    # and the generated stack must state them so stack-check can catch a
    # generator that emits a one-millisecond window.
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
    "CDN_BASE_URL": "http://cdn.localhost:9000",
    "CRYPTO_PROVIDER_BASE_URL": "http://crypto-provider.localhost:4010",
    "FIAT_PROVIDER_BASE_URL": "http://fiat-provider.localhost:4011",
    # nginx reaches the services over the Docker bridge, so the schema default
    # (loopback only) would reject the real peer. Keep an operator override but
    # still match only the immediate socket peer, never the whole XFF chain.
    "TRUSTED_PROXY_IPS": "${TRUSTED_PROXY_IPS:-127.0.0.1,::1,::ffff:127.0.0.1,172.16.0.0/12}",
}
# A wildcard CORS origin is rejected at realtime startup; emitting it from the
# generator made a freshly regenerated stack crash-loop.
SERVICE_OVERRIDES = {
    "realtime": {"CORS_ORIGIN": "https://localhost,http://localhost,http://localhost:5173"},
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
    src = pathlib.Path(f"services/{svc}/src/env.ts").read_text()
    out = []
    for line in src.splitlines():
        m = re.match(r"^  ([A-Z][A-Z0-9_]*):\s*(.+?),?$", line)
        if m and m.group(2).lstrip().startswith("z."):
            out.append((m.group(1), m.group(2)))
    return out

# Required local dev values that the schema cannot supply a meaningful default
# for. Scoped by key here rather than in COMMON, which every service inherits.
LOCAL_SECRETS = {
    "OTP_HASH_KEY": "local-otp-hmac-key-0123456789abcdef",
}

# Shared secrets are never written into the generated stack. The compose file
# references the operator's environment instead, so a leaked checkout cannot
# leak a usable credential and a missing value fails at startup rather than
# silently running with an empty one.
SECRET_KEYS = {
    "SERVICE_TOKEN",
    "JWT_ACCESS_SECRET",
    "JWT_REFRESH_SECRET",
    "ADMIN_JWT_SECRET",
    "OTP_HASH_KEY",
    "SEED_ADMIN_PASSWORD",
    "CRYPTO_WEBHOOK_SECRET",
    "FIAT_WEBHOOK_SECRET",
    "PAYOUT_API_TOKEN",
}

def _safe_eval_arithmetic(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
        return node.value
    if isinstance(node, ast.BinOp) and type(node.op) in (ast.Add, ast.Sub, ast.Mult, ast.Div, ast.FloorDiv, ast.Mod, ast.Pow):
        left = _safe_eval_arithmetic(node.left)
        right = _safe_eval_arithmetic(node.right)
        if type(node.op) is ast.Add:
            return left + right
        if type(node.op) is ast.Sub:
            return left - right
        if type(node.op) is ast.Mult:
            return left * right
        if type(node.op) is ast.Div:
            return left / right
        if type(node.op) is ast.FloorDiv:
            return left // right
        if type(node.op) is ast.Mod:
            return left % right
        return left ** right
    if isinstance(node, ast.UnaryOp) and type(node.op) in (ast.UAdd, ast.USub):
        value = _safe_eval_arithmetic(node.operand)
        return value if type(node.op) is ast.UAdd else -value
    raise ValueError("unsupported expression")

def value_for(key, rule):
    """A value that satisfies the zod rule beside the key."""
    if key in SECRET_KEYS:
        # Require the operator's value; do not embed a usable default.
        return "${" + key + ":?set " + key + " in .env (see .env.example)}"
    if key in LOCAL_SECRETS:
        return LOCAL_SECRETS[key]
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
    # TS numeric separators are legal source but not legal env values:
    # `.default(60_000)` must become "60000", not fall through to the numeric
    # fallback and emit "1" (a one-millisecond rate-limit window).
    # Defaults are also written as arithmetic (`15 * 60 * 1000`); evaluate that
    # restricted form too, or a TTL silently becomes one millisecond.
    dm = re.search(r"\.default\(\s*(true|false|-?[0-9][0-9_ +\-*/().]*)\s*\)", rule)
    if dm:
        if dm.group(1) in ("true", "false"):
            return dm.group(1)
        expr = dm.group(1).replace("_", "")
        if re.fullmatch(r"[0-9 +\-*/().]+", expr):
            try:
                # Evaluate only the validated arithmetic expression; never call
                # eval() on schema text, even though it is repository-controlled.
                tree = ast.parse(expr, mode="eval")
                value = _safe_eval_arithmetic(tree.body)
                if isinstance(value, (int, float)) and not isinstance(value, bool):
                    return str(int(value)) if float(value).is_integer() else str(value)
            except (SyntaxError, ValueError, ZeroDivisionError, OverflowError, TypeError):
                pass
        return expr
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
            floor = int(m.group(1).replace("_", "")) if m else lo
            v = max(lo, floor)
            if v <= hi:
                return str(v)
        return "1"
    if ".boolean" in rule or "z.coerce.boolean" in rule:
        return "true"
    # a string: satisfy its own minimum, generously
    m = re.search(r"\.min\((\d[\d_]*)\)", rule)
    return "L" * (int(m.group(1).replace("_", "")) * 2 if m else 32)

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
"      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}",
"      POSTGRES_DB: gp",
"    # Loopback only: the database is an internal dependency, never a public API.",
"    ports: [\"127.0.0.1:5432:5432\"]",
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
        env["DATABASE_URL"] = f"postgres://gp:${{POSTGRES_PASSWORD}}@postgres:5432/gp?options=-csearch_path%3D{schema}"
    env["REDIS_URL"] = "redis://redis:6379"
    # COMMON goes last: several services take the required secrets from
    # `baseEnvSchema` in @gp/config rather than declaring them locally, so a
    # service-scoped scan misses them entirely -- which is why auth and api-gateway
    # both crash-looped on `JWT_ACCESS_SECRET: Required`.
    env.update(COMMON)
    env.update(SERVICE_OVERRIDES.get(svc, {}))
    env = {k: v for k, v in env.items() if v is not None}
    body = [f"  {svc}:", f"    image: gp/{svc}:local", "    restart: unless-stopped",
            "    networks: [gp]"]
    if svc == "api-gateway":
        # Only the gateway is a public surface. Publishing every service port
        # exposed wallet debit/credit, admin and the internal bet routes directly
        # to the host, bypassing the gateway's auth, rate limits and proxy checks.
        body += [f"    ports: [\"{port}:{port}\"]"]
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

lines += ["volumes:", "  pgdata:", ""]
pathlib.Path("infra/docker-compose.stack.yml").write_text("\n".join(lines))
print(f"wrote infra/docker-compose.stack.yml with {len(port_of)} services")
PY

python3 -c "
import yaml
d = yaml.safe_load(open('infra/docker-compose.stack.yml'))
print('parses; services:', len(d['services']))
"
echo "regenerated infra/docker-compose.stack.yml"