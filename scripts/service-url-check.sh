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
for key, port in sorted(urls.items()):
    if key.endswith("_BASE_URL") or key.startswith("VITE_"):
        continue
    svc = key[:-4].lower().replace("_", "-")
    if svc not in port_of and port not in service_ports:
        problems.append(f"{key} points at {port}, which is not any service's port")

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