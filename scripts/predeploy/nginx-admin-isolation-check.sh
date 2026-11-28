#!/usr/bin/env bash
# nginx-admin-isolation-check.sh — the admin API must never be reachable from
# a public nginx host. It belongs on admin.<domain>, behind the operator IP
# allowlist; the app/api/ws host must answer 403 for /v1/admin and /v1/admin/*.
#
# A JWT role check is not a network boundary. Without this block the public
# /v1/ prefix proxies admin routes to the gateway, so a stolen admin token can
# be replayed from anywhere instead of only from the VPN/office range.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

python3 - "$ROOT" <<'PY'
import pathlib
import sys

root = pathlib.Path(sys.argv[1])
needle = "location ~ ^/v1/admin(?:/|$) {"
problems = []

for rel in ("infra/nginx/default.conf", "infra/nginx/prod.conf"):
    path = root / rel
    if not path.is_file():
        problems.append(f"{rel}: missing nginx config")
        continue
    # Strip comments so a documented example cannot satisfy the gate.
    code = "\n".join(line.split("#", 1)[0] for line in path.read_text(encoding="utf-8").splitlines())

    idx = code.find(needle)
    if idx < 0:
        problems.append(f"{rel}: public host has no explicit /v1/admin deny block")
        continue
    opening = code.find("{", idx)
    depth = 0
    end = -1
    for pos in range(opening, len(code)):
        if code[pos] == "{":
            depth += 1
        elif code[pos] == "}":
            depth -= 1
            if depth == 0:
                end = pos
                break
    if end < 0:
        problems.append(f"{rel}: /v1/admin deny block is not closed")
        continue
    block = code[opening : end + 1]
    if "return 403" not in block:
        problems.append(f"{rel}: /v1/admin block does not return 403")
    if "proxy_pass" in block:
        problems.append(f"{rel}: /v1/admin block still proxies to an upstream")

    v1_idx = code.find("location /v1/ {")
    if v1_idx >= 0 and idx > v1_idx:
        problems.append(f"{rel}: /v1/admin deny block is shadowed by the general /v1/ proxy")

    if rel.endswith("prod.conf"):
        for required in (
            "server_name admin.${DOMAIN};",
            "include /etc/nginx/snippets/admin-allowlist.conf;",
            "proxy_pass http://$admin_upstream;",
        ):
            if required not in code:
                problems.append(f"{rel}: admin host lost {required!r}")

if problems:
    for problem in problems:
        print(f"FAIL: {problem}", file=sys.stderr)
    sys.exit(1)

print("PASS: admin API is denied on public hosts and served only from the allowlisted admin host")
PY
