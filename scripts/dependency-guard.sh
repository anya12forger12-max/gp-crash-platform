#!/usr/bin/env bash
# dependency-guard.sh — keep security overrides real.
#
# pnpm 10 ignores `overrides` placed in pnpm-workspace.yaml. That mistake left
# six services on a critically vulnerable fast-jwt even though the override
# looked correct in review. This guard asserts that the overrides live where
# pnpm reads them and that the committed lockfile actually resolves patched
# versions, so a future lockfile regeneration cannot quietly reintroduce them.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

python3 - <<'PY'
import json
import pathlib
import re
import sys

fail = []


def version_tuple(value):
    match = re.search(r"(\d+)\.(\d+)\.(\d+)", value)
    return tuple(int(part) for part in match.groups()) if match else (0, 0, 0)


root = json.loads(pathlib.Path("package.json").read_text())
overrides = root.get("pnpm", {}).get("overrides", {})
workspace = pathlib.Path("pnpm-workspace.yaml").read_text()
if re.search(r"^overrides:", workspace, re.MULTILINE):
    fail.append("pnpm-workspace.yaml declares overrides; pnpm 10 ignores them there")

minimums = {
    "fast-jwt": "6.2.4",
    "tar": "7.5.21",
    "shell-quote": "1.9.0",
    "fast-uri": "2.4.8",
    "ws": "8.21.0",
    "@remix-run/router": "1.23.2",
}
for package, patched in minimums.items():
    if package not in overrides:
        fail.append(f"package.json pnpm.overrides is missing {package}")
    elif version_tuple(overrides[package]) < version_tuple(patched):
        fail.append(f"override {package}={overrides[package]} is below {patched}")

lock = pathlib.Path("pnpm-lock.yaml").read_text()
resolved = {}
for name, version in re.findall(r"^  ([^\s:][^\n]*?)@(\d+\.\d+\.\d+[^:\s]*):$", lock, re.MULTILINE):
    resolved.setdefault(name, set()).add(version)

for package, patched in minimums.items():
    for version in sorted(resolved.get(package, set())):
        if version_tuple(version) < version_tuple(patched):
            fail.append(f"lockfile resolves {package}@{version}, patched in {patched}")

# All workspace packages must agree on a single patched zod; mixed major
# versions were the original reason the audit finding survived a lockfile regen.
manifests = list(pathlib.Path("packages").glob("*/package.json")) + \
    list(pathlib.Path("services").glob("*/package.json")) + \
    list(pathlib.Path("apps").glob("*/package.json"))
for manifest in manifests:
    data = json.loads(manifest.read_text())
    for section in ("dependencies", "devDependencies"):
        spec = data.get(section, {}).get("zod")
        if spec and version_tuple(spec) < (4, 6, 6):
            fail.append(f"{manifest} declares zod {spec}, patched in 4.6.6")
for version in sorted(resolved.get("zod", set())):
    if version_tuple(version) < (4, 6, 6):
        fail.append(f"lockfile resolves zod@{version}, patched in 4.6.6")

if fail:
    for message in fail:
        print(f"FAIL: {message}", file=sys.stderr)
    sys.exit(1)
print(f"dependency guard passed ({len(minimums)} overrides, {len(manifests)} manifests)")
PY
