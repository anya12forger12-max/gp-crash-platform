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

# Global overrides: pnpm must read these exact keys from package.json, and no
# resolved copy of the package in the lockfile may fall below the floor.
global_minimums = {
    "fast-jwt": "6.2.4",
    "cross-spawn": "7.1.2",
    "websocket-driver": "0.8.3",
    "http-proxy-middleware": "2.0.12",
    "tar": "8.0.3",
    "terser": "5.51.4",
    "minimatch": "11.0.10",
    "shell-quote": "1.9.0",
    "fast-uri": "3.1.9",
    "ws": "8.23.1",
    "@remix-run/router": "1.23.2",
    "source-map-js": "1.2.4",
    "underscore": "1.13.8",
    "serialize-javascript": "7.1.4",
    "svgo": "2.8.4",
    "nth-check": "2.1.1",
    "webpack-dev-middleware": "7.4.6",
    "esbuild": "0.25.12",
    "@tootallnate/once": "2.0.1",
}
# Scoped overrides are needed where an older major is still required by a
# parent (glob@4, for example). Their key and floor are checked directly.
scoped_minimums = {
    "ruglify>uglify-js": "2.8.29",
    "umd>uglify-js": "2.8.29",
    "glob@4>minimatch": "3.1.5",
    "node-pg-migrate>glob": "11.1.0",
    "resolve-url-loader>postcss": "8.5.33",
}

for key, patched in {**global_minimums, **scoped_minimums}.items():
    if key not in overrides:
        fail.append(f"package.json pnpm.overrides is missing {key}")
    elif version_tuple(overrides[key]) < version_tuple(patched):
        fail.append(f"override {key}={overrides[key]} is below {patched}")

lock = pathlib.Path("pnpm-lock.yaml").read_text()
resolved = {}
for name, version in re.findall(r"^  ([^\s:][^\n]*?)@(\d+\.\d+\.\d+[^:\s]*):$", lock, re.MULTILINE):
    resolved.setdefault(name, set()).add(version)

# postcss has a scoped override, but every resolved copy is on a patched major.
lock_minimums = dict(global_minimums)
lock_minimums.update({
    "uglify-js": "2.8.29",
    "postcss": "8.5.12",
    "zod": "4.6.6",
    "vitest": "4.1.12",
})
for package, patched in lock_minimums.items():
    for version in sorted(resolved.get(package, set())):
        # `glob@4>minimatch` has its own scoped override pinned to 3.1.5, which
        # is not covered by the security floor for modern minimatch copies.
        if package == "minimatch" and version_tuple(version) < (4, 0, 0):
            continue
        if version_tuple(version) < version_tuple(patched):
            fail.append(f"lockfile resolves {package}@{version}, patched in {patched}")

# All workspace packages must agree on patched zod/vitest/vite; mixed majors
# were the original reason audit findings survived a lockfile regeneration.
manifests = [pathlib.Path("package.json")] + \
    list(pathlib.Path("packages").glob("*/package.json")) + \
    list(pathlib.Path("services").glob("*/package.json")) + \
    list(pathlib.Path("apps").glob("*/package.json"))
floors = {"zod": (4, 6, 6), "vitest": (4, 1, 12), "vite": (6, 4, 6)}
for manifest in manifests:
    data = json.loads(manifest.read_text())
    for section in ("dependencies", "devDependencies"):
        for package, floor in floors.items():
            spec = data.get(section, {}).get(package)
            if spec and version_tuple(spec) < floor:
                fail.append(f"{manifest} declares {package} {spec}, patched in {'.'.join(map(str, floor))}")

if fail:
    for message in fail:
        print(f"FAIL: {message}", file=sys.stderr)
    sys.exit(1)
print(f"dependency guard passed ({len(overrides)} overrides, {len(manifests)} manifests)")
PY
