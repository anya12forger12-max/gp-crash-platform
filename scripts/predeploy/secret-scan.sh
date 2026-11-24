#!/usr/bin/env bash
# secret-scan.sh — checklist 0.6: no secrets in tracked files.
#
# The old version only looked for PEM keys and tracked .env files. It happily
# passed while the generated stack shipped service tokens, JWT keys, database
# passwords and a seeded superadmin password in tracked YAML. This version
# checks the advertised controls: known development constants, high-entropy
# assignments in non-example files, the generated stack's interpolation shape,
# and (in production) the current environment itself.
#
# Run: bash scripts/predeploy/secret-scan.sh
# Production gate: NODE_ENV=production <real secrets exported> bash scripts/predeploy/secret-scan.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

fail=0
pass() { echo "PASS: $*"; }
bad()  { echo "FAIL: $*"; fail=1; }

# No tracked file may contain a PEM private key. Documentation is deliberately
# NOT excluded here: a pasted key is a leak wherever it is pasted. The one
# exception is an explicitly marked placeholder in a `.example` template.
pem_hits="$(git grep -n -I -E -e "-----BEGIN (RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----" -- . || true)"
real_pem=0
while IFS= read -r hit; do
  [[ -n "$hit" ]] || continue
  path="${hit%%:*}"
  if [[ "$path" == *.example || "$path" == *.sample ]] && [[ "$hit" == *REPLACE_WITH* ]]; then
    continue
  fi
  real_pem=1
  echo "$hit"
done <<< "$pem_hits"
if [[ "$real_pem" -ne 0 ]]; then
  bad "no PEM private keys in tracked files"
else
  pass "no PEM private keys in tracked files"
fi

# No tracked .env with real values (only .env.example templates allowed).
if git ls-files | grep -E '(^|/)\.env$' ; then
  bad "tracked .env file present"
else
  pass "no tracked .env"
fi

# No key.properties tracked (Android signing).
if git ls-files | grep -E 'key\.properties$|secure-android/' ; then
  bad "signing properties or keystore tracked"
else
  pass "no signing properties tracked"
fi

# No google-services.json / GoogleService-Info.plist tracked with real values.
firebase="$(git ls-files | grep -E 'google-services\.json|GoogleService-Info\.plist' || true)"
if [[ -n "$firebase" ]]; then
  bad "real Firebase config tracked"
  printf '%s\n' "$firebase"
else
  pass "no real Firebase config tracked"
fi

python3 - <<'PY' || fail=1
import math, pathlib, re, subprocess, sys
import yaml

problems = []
files = [p for p in subprocess.check_output(["git", "ls-files", "-z"]).decode().split("\0") if p]

# Constants that have been used as "development" defaults in this repository.
# Finding one in a template is fine; finding one in code/config is not.
DEV_CONSTANTS = (
    "gp_dev_password", "win2xroot", "minioadmin",
    "local-internal-service-token-0123456789",
    "local-access-secret-0123456789abcdef",
    "local-refresh-secret-0123456789abcdef",
    "local-admin-secret-0123456789abcdefghi",
    "dev-internal-service-token-change-me", "dev-access-secret-change-me",
    "dev-refresh-secret-change-me", "dev-admin-secret-change-me",
    "dev-otp-hmac-secret-change-me", "ChangeMeAdmin123!",
    "change-me-to-a-32-character-or-longer-secret",
    "LLLLLLLLLLLLLLLL",
)
# * Example env files are templates, by definition.
# * docs/ and CHANGELOG.md quote historical bad values as prose.
# * tests/ contain fixed fixtures that are not used to secure anything.
# * lockfiles, this scanner and the compose generator contain the constants as
#   denylist data, not as credentials.
HISTORICAL = re.compile(r"^(docs/|CHANGELOG\.md$|tests?/|.*\.test\.[a-z]+$|.*\.spec\.[a-z]+$|.*\.lock$|pnpm-lock\.yaml$|scripts/predeploy/secret-scan\.sh$|scripts/compose-generate\.sh$)")
EXAMPLE = re.compile(r"(^|/)\.env\.(example|sample|template|defaults)$|\.example$")
CODE_EXT = {".sh", ".bash", ".yml", ".yaml", ".json", ".toml", ".ini", ".conf",
            ".env", ".js", ".cjs", ".mjs", ".ts", ".tsx", ".py", ".php"}

def entropy(value):
    counts = {c: value.count(c) for c in set(value)}
    n = len(value)
    return -sum((c / n) * math.log2(c / n) for c in counts.values())

ASSIGN = re.compile(
    r'^\s*(?:[-+]\s*)?(?:export\s+|const\s+|let\s+|var\s+)?'
    r'([A-Za-z0-9_.\-]*(?:SECRET|TOKEN|PASSWORD|PASSWD|PASS|API_KEY|APP_KEY|PRIVATE_KEY)[A-Za-z0-9_.\-]*)'
    r'\s*[:=]\s*(.*)$', re.I)
PLACEHOLDER = re.compile(
    r"^(?:$|['\"]?$|change|dev-|example|sample|test|dummy|placeholder|ci-|local-|"
    r"your|xxx|redacted|<|\$\(|\$\{|\{\{|null|none|false|true|base64:|sha256:|L{8,})", re.I)
SCRIPTY = re.compile(r"^(?:z\.|process\.env|import\.meta\.env|env\.|os\.environ|require\(|await |new |JSON\.|\{\{|bash |git )")

for path in files:
    if path.endswith((".png", ".jpg", ".gif", ".pdf", ".woff", ".woff2", ".tgz", ".zip")):
        continue
    try:
        text = pathlib.Path(path).read_text(errors="ignore")
    except (IsADirectoryError, OSError):
        continue
    for lineno, line in enumerate(text.splitlines(), 1):
        if not HISTORICAL.match(path) and not EXAMPLE.search(path):
            for constant in DEV_CONSTANTS:
                if constant in line:
                    problems.append(f"{path}:{lineno}: development credential constant {constant!r}")
                    break
        if pathlib.Path(path).suffix not in CODE_EXT:
            continue
        if HISTORICAL.match(path) or EXAMPLE.search(path):
            continue
        m = ASSIGN.match(line)
        if not m:
            continue
        raw = m.group(2).strip().rstrip(",").strip()
        value = raw.strip("\"'")
        if not value or PLACEHOLDER.match(value) or SCRIPTY.match(value):
            continue
        # Only literal values are interesting. Expressions such as
        # `() => store.getState().token` or `pgm.func("now()")` are code, not a
        # credential, even though the variable is named token/password.
        quoted = len(raw) >= 2 and raw[0] == raw[-1] and raw[0] in "\"'"
        # Member access such as `action.payload.accessToken` is not a literal
        # value: dots are deliberately excluded from the bare-token pattern.
        bare = re.fullmatch(r"[A-Za-z0-9_+/=\-]+", raw) is not None
        if not (quoted or bare):
            continue
        # A long randomly-looking value assigned to a credential-shaped name is
        # indistinguishable from a committed secret. The threshold is deliberately
        # high enough not to flag ordinary URLs, CIDRs and prose.
        if len(value) >= 16 and entropy(value) >= 3.7:
            problems.append(f"{path}:{lineno}: high-entropy value assigned to {m.group(1)}")

# The generated stack must be credentials-by-reference only.
stack_path = pathlib.Path("infra/docker-compose.stack.yml")
doc = yaml.safe_load(stack_path.read_text())
for name in ("SERVICE_TOKEN", "JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET",
             "ADMIN_JWT_SECRET", "OTP_HMAC_SECRET", "CRYPTO_WEBHOOK_SECRET",
             "FIAT_WEBHOOK_SECRET", "GP_DB_PASSWORD", "REDIS_PASSWORD",
             "WIN2X_DB_ROOT_PASSWORD", "WIN2X_DB_PASSWORD", "WIN2X_APP_KEY"):
    if "${%s:?" % name not in stack_path.read_text():
        problems.append(f"infra/docker-compose.stack.yml: {name} is not a required env interpolation")
if "SEED_ADMIN_" in stack_path.read_text():
    problems.append("infra/docker-compose.stack.yml: seeded superadmin variables are still present")
for svc_name, svc in (doc.get("services") or {}).items():
    for mapping in svc.get("ports") or []:
        if not str(mapping).startswith("127.0.0.1:"):
            problems.append(f"infra/docker-compose.stack.yml: {svc_name} publishes {mapping} outside loopback")
    for key in ("POSTGRES_PASSWORD", "MYSQL_ROOT_PASSWORD", "MYSQL_PASSWORD"):
        if key in (svc.get("environment") or {}):
            value = str(svc["environment"][key])
            if not value.startswith("${"):
                problems.append(f"infra/docker-compose.stack.yml: {svc_name}.{key} is hardcoded")

# .env.example documents names, never values, for credentials.
env_example = pathlib.Path(".env.example").read_text()
for name in ("SERVICE_TOKEN", "JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET",
             "ADMIN_JWT_SECRET", "OTP_HMAC_SECRET", "GP_DB_PASSWORD",
             "REDIS_PASSWORD", "WIN2X_DB_ROOT_PASSWORD", "WIN2X_DB_PASSWORD"):
    m = re.search(r"^%s=(.+)$" % re.escape(name), env_example, re.M)
    if m and m.group(1).strip():
        problems.append(f".env.example: {name} has a value instead of a blank template")

if problems:
    print("secret-scan: file/config problems:")
    for p in problems[:50]:
        print("  " + p)
    sys.exit(1)
print("PASS: no dev constants or high-entropy credential assignments in tracked config")
PY

# Runtime gate: a production deployment must supply real secrets. Values that
# are missing, short, or one of the known constants above fail the deploy.
python3 - <<'PY' || fail=1
import os, re, sys
if os.environ.get("NODE_ENV") != "production":
    print("PASS: production env gate skipped (NODE_ENV is not production)")
    sys.exit(0)
DEV = ("gp_dev_password", "win2xroot", "minioadmin", "local-internal-service-token",
       "local-access-secret", "local-refresh-secret", "local-admin-secret",
       "dev-internal-service-token-change-me", "dev-access-secret-change-me",
       "dev-refresh-secret-change-me", "dev-admin-secret-change-me",
       "ChangeMeAdmin123!", "LLLLLLLLLLLLLLLL")
REQUIRED = ("SERVICE_TOKEN", "JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET",
            "ADMIN_JWT_SECRET", "OTP_HMAC_SECRET", "GP_DB_PASSWORD", "REDIS_PASSWORD",
            "WIN2X_DB_ROOT_PASSWORD", "WIN2X_DB_PASSWORD", "WIN2X_APP_KEY")
problems = []
for name in REQUIRED:
    value = os.environ.get(name, "")
    if not value:
        problems.append(f"{name} is unset")
    elif any(const in value for const in DEV):
        problems.append(f"{name} uses a known development value")
    elif len(value) < 32:
        problems.append(f"{name} is shorter than 32 characters")
if problems:
    print("FAIL: production environment is not safe:")
    for p in problems:
        print("  " + p)
    sys.exit(1)
print("PASS: production environment has non-default credentials")
PY

echo "secret-scan: $([ "$fail" -eq 0 ] && echo PASS || echo FAIL)"
exit "$fail"
