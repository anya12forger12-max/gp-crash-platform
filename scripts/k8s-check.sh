#!/usr/bin/env bash
# Fail when the Kubernetes deployment surface drifts from the Compose source or
# quietly becomes unsafe. This is the K8s equivalent of stack-check.sh.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
tmp="$(mktemp -d)"
cp -a infra/k8s "$tmp/committed"
# Generate in a temporary worktree of HEAD: a check must never overwrite the
# files it is comparing. Otherwise a hand-edited manifest is silently replaced
# before the diff runs and the gate reports success on the generator's output.
scratch="$tmp/repo"
git worktree add --detach -q "$scratch" HEAD
trap 'git -C "$ROOT" worktree remove --force "$scratch" >/dev/null 2>&1 || true; rm -rf "$tmp" /tmp/gp-k8s-check.yaml' EXIT
mkdir -p "$scratch/scripts"
cp scripts/k8s-generate.sh "$scratch/scripts/"
(
  cd "$scratch"
  bash scripts/k8s-generate.sh >/dev/null
)

drift=0
for generated in "$scratch"/infra/k8s/*; do
  name="$(basename "$generated")"
  if ! diff -u "$tmp/committed/$name" "$generated"; then
    drift=1
  fi
done
for committed in "$tmp"/committed/*; do
  name="$(basename "$committed")"
  if [ ! -e "$scratch/infra/k8s/$name" ]; then
    echo "stale generated file is still committed: infra/k8s/$name" >&2
    drift=1
  fi
done
if [ "$drift" -ne 0 ]; then
  echo "k8s check FAILED: generated manifests are stale; commit scripts/k8s-generate.sh output" >&2
  exit 1
fi

python3 - <<'PY'
import pathlib, re, sys
import yaml

compose = yaml.safe_load(pathlib.Path("infra/docker-compose.prod.yml").read_text())
excluded = {"postgres", "redis", "mysql", "aviator-bot"}
expected = sorted(name for name in compose["services"] if name not in excluded)
problems = []

def docs(path):
    return [d for d in yaml.safe_load_all(pathlib.Path(path).read_text()) if d]

deployments = {d["metadata"]["name"]: d for d in docs("infra/k8s/deployments.yaml")}
services = {d["metadata"]["name"]: d for d in docs("infra/k8s/services.yaml")}
configmap = docs("infra/k8s/configmap.yaml")[0]
ingresses = {d["metadata"]["name"]: d for d in docs("infra/k8s/ingress.yaml")}
# These apps serve only static assets; core services expose dependency-aware /ready.
STATIC_APPS = {"admin", "web", "win2x"}

if sorted(deployments) != expected:
    problems.append(f"deployments {sorted(deployments)} do not cover app services {expected}")
if sorted(services) != expected:
    problems.append(f"services {sorted(services)} do not cover app services {expected}")

secret_refs = set()
for name, dep in deployments.items():
    spec = dep["spec"]["template"]["spec"]
    container = spec["containers"][0]
    if not str(container["image"]).startswith("__REGISTRY__/") or ":__IMAGE_TAG__" not in container["image"]:
        problems.append(f"{name}: image is not rendered from registry/tag placeholders")
    if "resources" not in container or not container["resources"].get("limits"):
        problems.append(f"{name}: missing resource limits")
    if "readinessProbe" not in container or "livenessProbe" not in container:
        problems.append(f"{name}: missing health probes")
    if spec.get("imagePullSecrets") != [{"name": "ghcr-creds"}]:
        problems.append(f"{name}: no private-registry pull secret")
    for item in container.get("env", []):
        ref = item.get("valueFrom", {})
        if "configMapKeyRef" in ref:
            continue
        secret = ref.get("secretKeyRef")
        if not secret:
            # DATABASE_URL is derived from the single base DSN in gp-runtime
            # plus the service's own search_path. Kubernetes expands $(VAR)
            # only from vars defined earlier in the same container, so this
            # literal value is safe and deterministic; the base key is still a
            # tracked Secret reference.
            if item.get("name") == "DATABASE_URL" and item.get("value", "").startswith("$(DATABASE_URL_BASE)?options=-csearch_path%3D"):
                continue
            problems.append(f"{name}: {item['name']} is neither a ConfigMap nor a Secret reference")
            continue
        if secret["name"] != "gp-runtime":
            problems.append(f"{name}: {item['name']} reads an unexpected Secret")
        secret_refs.add(secret["key"])
    raw = yaml.safe_dump(container).lower()
    for bad in ("gp_dev_password", "dev-internal-service-token", "changemeadmin", "win2xroot"):
        if bad in raw:
            problems.append(f"{name}: development credential leaked into the manifest")

listed = set(pathlib.Path("infra/k8s/secret-keys.txt").read_text().split())
if listed != secret_refs:
    problems.append("secret-keys.txt is out of sync with the referenced Secret keys")
for value in configmap.get("data", {}).values():
    if "${" in str(value):
        problems.append(f"ConfigMap contains an unresolved environment placeholder: {value}")

# Nothing in the generated files may look like a usable credential. Real values
# belong in the external `gp-runtime` Secret, never in git.
manifest_text = "\n".join(p.read_text() for p in pathlib.Path("infra/k8s").glob("*.yaml")).lower()
for bad in ("gp_dev_password", "dev-internal-service-token", "changemeadmin", "win2xroot"):
    if bad in manifest_text:
        problems.append(f"development credential leaked into infra/k8s: {bad}")

# A readiness endpoint that only returns 200 while the database is down is not
# readiness. The generated probe uses /ready for every core service.
for name in expected:
    if name in STATIC_APPS:
        continue
    src = "\n".join(p.read_text() for p in pathlib.Path("services", name, "src").rglob("*.ts"))
    # A bare `"/ready"` can be only a rate-limit bypass: tournaments had exactly
    # that string while Fastify answered 404, so the probe could never pass.
    if 'app.get("/ready"' not in src:
        problems.append(f"{name}: no registered /ready route for the generated readiness probe")

admin = ingresses["gp-admin"]
if admin["metadata"]["annotations"].get("nginx.ingress.kubernetes.io/whitelist-source-range") != "__ADMIN_CIDRS__":
    problems.append("admin Ingress has no source-range placeholder")
public = ingresses["gp-public"]
if "whitelist-source-range" in public["metadata"]["annotations"]:
    problems.append("public Ingress would restrict the player API to the admin CIDRs")
play_rule = next((r for r in public["spec"]["rules"] if r["host"] == "play.__DOMAIN__"), None)
if play_rule:
    play_paths = {
        path["path"]: path["backend"]["service"]["name"]
        for path in play_rule["http"]["paths"]
    }
    if play_paths.get("/") != "web":
        problems.append(f"play host routes to {play_paths.get('/')}, not the unified web app")
    if play_paths.get("/v1") != "api-gateway" or play_paths.get("/ws") != "api-gateway":
        problems.append("play host REST and realtime paths do not route directly to api-gateway")
else:
    problems.append("play host is missing from the public Ingress")
if admin["spec"]["rules"][0]["host"] != "admin.__DOMAIN__":
    problems.append("admin Ingress host drifted")
admin_backend = admin["spec"]["rules"][0]["http"]["paths"][0]["backend"]["service"]
if admin_backend != {"name": "admin", "port": {"number": 80}}:
    problems.append(f"admin Ingress routes to {admin_backend}, not the admin SPA")
if any(r["host"] == "admin.__DOMAIN__" for r in public["spec"]["rules"]):
    problems.append("admin host is exposed on the public Ingress")
ws = ingresses["gp-ws"]
if ws["spec"]["rules"][0]["host"] != "ws.__DOMAIN__":
    problems.append("ws Ingress host drifted")
ws_backend = ws["spec"]["rules"][0]["http"]["paths"][0]["backend"]["service"]
# The web client dials /ws; the gateway rewrites it to Socket.IO's /socket.io/.
# Pointing this host at raw realtime makes every documented wss://ws.<domain>
# deployment fail its handshake.
if ws_backend != {"name": "api-gateway", "port": {"number": 8080}}:
    problems.append(f"ws Ingress routes to {ws_backend}, not the /ws gateway proxy")
for name, dep in deployments.items():
    container = dep["spec"]["template"]["spec"]["containers"][0]
    expected_path = "/" if name in STATIC_APPS else "/ready"
    actual_path = container.get("readinessProbe", {}).get("httpGet", {}).get("path")
    if actual_path != expected_path:
        problems.append(f"{name}: readiness probe path is {actual_path}, expected {expected_path}")

for p in problems:
    print(f"  {p}")
sys.exit(1 if problems else 0)
PY
status=$?
if [ "$status" -ne 0 ]; then
  echo "k8s check FAILED: manifests are not deployment-safe" >&2
  exit 1
fi

# Render with harmless sample values; no real cluster detail belongs in git.
bash scripts/k8s-render.sh \
  --domain example.invalid \
  --tag check-only \
  --admin-cidrs 203.0.113.0/24 \
  --redis-host redis.example.invalid \
  --mysql-host mysql.example.invalid > /tmp/gp-k8s-check.yaml
python3 - <<'PY'
import pathlib, re, sys
import yaml
text = pathlib.Path("/tmp/gp-k8s-check.yaml").read_text()
leftovers = sorted(set(re.findall(r"__[A-Z][A-Z0-9_]*__", text)))
if leftovers:
    print("  unrendered placeholders:", ", ".join(leftovers), file=sys.stderr)
    sys.exit(1)
docs = [d for d in yaml.safe_load_all(text) if d]
for doc in docs:
    if not isinstance(doc, dict) or not {"apiVersion", "kind", "metadata"}.issubset(doc):
        print("  rendered object is missing Kubernetes metadata", file=sys.stderr)
        sys.exit(1)
if len(docs) < 50:
    print(f"  rendered only {len(docs)} objects", file=sys.stderr)
    sys.exit(1)
PY
echo "k8s check passed: generated manifests cover every service and render cleanly"
