#!/usr/bin/env bash
# ota-workflow-check.sh — an OTA release must use the build-time variables the
# web client actually reads, and the registered bundle version must agree with
# the release tag and the SPA manifest. A workflow that silently falls back to
# a stale package version publishes a zip whose filename, release notes and
# embedded client version disagree.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

python3 - "$ROOT" <<'PY'
import pathlib
import sys

root = pathlib.Path(sys.argv[1])
path = root / ".github/workflows/ota-publish.yml"
if not path.is_file():
    print(f"FAIL: {path} missing", file=sys.stderr)
    sys.exit(1)
text = path.read_text(encoding="utf-8")
problems = []

required = (
    "VITE_REALTIME_URL:",
    "VITE_REALTIME_PATH:",
    "Resolve OTA bundle version",
    'echo "OTA_VERSION=$version" >> "$GITHUB_ENV"',
    'require(\'./apps/web/package.json\').version',
)
for needle in required:
    if needle not in text:
        problems.append(f"ota-publish.yml is missing {needle!r}")

for forbidden in ("VITE_WS_URL", "OTA_VERSION: ${{ inputs.version }}"):
    if forbidden in text:
        problems.append(f"ota-publish.yml still uses {forbidden!r}")

if "VITE_REALTIME_URL" not in text[text.find("for name in OTA_INTERNAL_URL") :]:
    problems.append("release configuration does not require VITE_REALTIME_URL")

if problems:
    for problem in problems:
        print(f"FAIL: {problem}", file=sys.stderr)
    sys.exit(1)

print("PASS: OTA workflow builds with the live socket origin and validates its bundle version")
PY
