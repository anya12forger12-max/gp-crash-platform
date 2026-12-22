#!/usr/bin/env python3
import os, sys, glob, json, subprocess, argparse

ROOT = os.path.dirname(os.path.abspath(__file__))
os.chdir(ROOT)

parser = argparse.ArgumentParser()
parser.add_argument('--audit-snapshot-id', default=None)
args = parser.parse_args()

# Freeze to the current commit so results are reproducible.
try:
    rev = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
except Exception:
    rev = None
audit_snapshot = args.audit_snapshot_id or rev

# 1. Missing services = declared service dirs with no source files.
missing = []
for s in glob.glob('services/*/'):
    name = os.path.basename(s.rstrip('/'))
    src = 0
    for root, _, files in os.walk(s):
        if 'node_modules' in root:
            continue
        src += sum(1 for f in files if f.endswith(('.ts', '.tsx', '.js', '.jsx')))
    if src == 0:
        missing.append(name)

# 2. Declared dependencies (root package.json + every service package.json).
deps = set()
for pj in ['package.json'] + glob.glob('services/*/package.json') + glob.glob('apps/*/package.json'):
    if not os.path.exists(pj):
        continue
    try:
        d = json.load(open(pj))
    except Exception:
        continue
    for section in ('dependencies', 'devDependencies', 'peerDependencies'):
        deps.update(d.get(section, {}).keys())

npm = lambda name: f"https://www.npmjs.com/package/{name}"
dependencies_and_imports = [{"name": n, "url": npm(n)} for n in sorted(deps)]

out = {
    "audit_commit": audit_snapshot,
    "missing_services": missing,
    "dependencies_and_imports": dependencies_and_imports,
}
with open('updated_input.json', 'w') as f:
    json.dump(out, f, indent=2)
print(json.dumps(out, indent=2))
