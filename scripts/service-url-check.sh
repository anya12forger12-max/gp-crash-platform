#!/usr/bin/env bash
# The advertised URL for every service must point at that service's real port.
#
# Ports drift silently. A service gets a new port, or one is inserted into the
# middle of the range, and every doc and env template that names the old number is
# now wrong -- with no test, no type error and no build failure anywhere.
#
# This is not theoretical. The root `.env.example` advertised:
#
#   REALTIME_URL=...:3004   3004 was not any service's port, so a caller got
#                           connection-refused
#   ADMIN_RISK_URL=...:3010 3010 is *realtime's* port, so an admin action was
#                           routed to a different service entirely -- which is worse
#                           than a 404, because the call appeared to succeed
#   (no entries at all)      responsible-gaming, rewards and tournaments could not
#                           be addressed by name at all
#
# Only keys that name a known service are checked. External endpoints such as
# CDN_BASE_URL or FIAT_PROVIDER_BASE_URL legitimately point outside the platform and
# must not be forced to match a service port.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

set +e
python3 - <<'PY'
import pathlib, re, sys

port_of = {}
for df in sorted(pathlib.Path("services").glob("*/Dockerfile")):
    m = re.search(r"ENV PORT=(\d+)", df.read_text())
    if m:
        port_of[df.parent.name] = m.group(1)

if not port_of:
    print("  no service ports found in Dockerfiles", file=sys.stderr)
    sys.exit(1)

service_ports = set(port_of.values())
urls = dict(re.findall(r"^([A-Z][A-Z0-9_]*_URL)=http://localhost:(\d+)\s*$",
                       pathlib.Path(".env.example").read_text(), re.M))

problems = []
for svc, port in sorted(port_of.items()):
    key = f"{svc.upper().replace('-', '_')}_URL"
    got = urls.get(key)
    if got is None:
        problems.append(f"{svc}: .env.example has no {key} (port {port})")
    elif got != port:
        clash = [s for s, p in port_of.items() if p == got and s != svc]
        note = f" -- {got} is {clash[0]}'s port" if clash else ""
        problems.append(f"{svc}: {key} points at {got}, service runs on {port}{note}")

# a service URL pointing at a port no service owns is the same bug in reverse
# Imported/optional endpoints are not core services and have their own ports.
EXTERNAL_URL_KEYS = {"WIN2X_APP_URL", "SUPPORT_URL"}
for key, port in sorted(urls.items()):
    if key.endswith("_BASE_URL") or key in EXTERNAL_URL_KEYS:
        continue
    svc = key[:-4].lower().replace("_", "-")
    if svc.startswith("vite"):
        svc = svc[4:]
    if svc not in port_of and port not in service_ports:
        problems.append(f"{key} points at {port}, which is not any service's port")

# Every build-time variable the web client actually reads must be documented.
#
# `.env.example` carried `VITE_WS_URL` while the code reads `VITE_REALTIME_URL`, so
# following the documented example configured nothing at all -- the socket silently
# fell back to its compiled-in default. A build-time variable cannot be caught by a
# type error or a failing test, because a missing one is exactly what `?? "..."` is
# written to handle.
read_vars = set()
for f in pathlib.Path("apps/web/src").rglob("*.ts"):
    read_vars |= set(re.findall(r"import\.meta\.env\??\.?(VITE_[A-Z0-9_]+)", f.read_text()))
documented = set(re.findall(r"^(VITE_[A-Z0-9_]+)=", pathlib.Path(".env.example").read_text(), re.M))
for v in sorted(read_vars - documented):
    problems.append(f"apps/web reads {v} but .env.example does not document it")
for v in sorted(documented - read_vars):
    problems.append(f".env.example documents {v} but apps/web never reads it")

for p in problems:
    print(f"  {p}")
sys.exit(1 if problems else 0)
PY
status=$?

if [ "$status" -ne 0 ]; then
  echo "service-url check FAILED: advertised service URLs must match real ports"
  exit 1
fi
echo "service-url check passed ($(grep -l 'ENV PORT=' services/*/Dockerfile | wc -l | tr -d ' ') services advertise the right port)"