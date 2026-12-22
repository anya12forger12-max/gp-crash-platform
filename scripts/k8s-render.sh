#!/usr/bin/env bash
# Render the generated Kubernetes manifests for one deployment.
#
# The checked-in files deliberately contain placeholders, never a real domain,
# image tag, admin allowlist or datastore host. This script fills them so CI can
# pipe one deterministic YAML stream to `kubectl apply` without storing cluster
# state in the repository.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

python3 - "$@" <<'PY'
import argparse, os, pathlib, re, sys
import yaml

parser = argparse.ArgumentParser(description="Render infra/k8s for one deployment")
parser.add_argument("--domain", default=os.environ.get("K8S_DOMAIN", ""))
parser.add_argument("--tag", default=os.environ.get("IMAGE_TAG", ""))
parser.add_argument("--registry", default=os.environ.get("REGISTRY", "ghcr.io/anya12forger12-max/gp-crash-platform"))
parser.add_argument("--admin-cidrs", default=os.environ.get("K8S_ADMIN_CIDRS", ""))
parser.add_argument("--redis-host", default=os.environ.get("K8S_REDIS_HOST", ""))
parser.add_argument("--mysql-host", default=os.environ.get("K8S_MYSQL_HOST", ""))
args = parser.parse_args()

missing = [
    name for name, value in (
        ("domain", args.domain), ("tag", args.tag), ("admin-cidrs", args.admin_cidrs),
        ("redis-host", args.redis_host), ("mysql-host", args.mysql_host),
    ) if not value
]
if missing:
    parser.error("missing required value(s): " + ", ".join(missing))

replacements = {
    "__REGISTRY__": args.registry.rstrip("/"),
    "__IMAGE_TAG__": args.tag,
    "__DOMAIN__": args.domain,
    "__ADMIN_CIDRS__": args.admin_cidrs,
    "__REDIS_HOST__": args.redis_host,
    "__MYSQL_HOST__": args.mysql_host,
}

files = [
    "namespace.yaml", "configmap.yaml", "external-services.yaml", "services.yaml",
    "deployments.yaml", "ingress.yaml", "hpa.yaml", "pdb.yaml",
]
parts = []
for name in files:
    text = pathlib.Path("infra/k8s", name).read_text()
    for placeholder, value in replacements.items():
        text = text.replace(placeholder, value)
    leftovers = sorted(set(re.findall(r"__[A-Z][A-Z0-9_]*__", text)))
    if leftovers:
        raise SystemExit(f"{name}: unrendered placeholder(s): {', '.join(leftovers)}")
    parts.append(text.rstrip())

rendered = "\n---\n".join(parts) + "\n"
docs = [doc for doc in yaml.safe_load_all(rendered) if doc]
if not docs:
    raise SystemExit("render produced no Kubernetes objects")
sys.stdout.write(rendered)
PY
