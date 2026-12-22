#!/usr/bin/env bash
# Generate Kubernetes manifests from the production Compose graph.
#
# The Compose generator is already the single source of truth for service ports,
# health endpoints, environment contracts and resource limits. Hand-writing the
# Kubernetes equivalent would drift the moment a service is added, so this script
# derives it instead. Nothing here contains a real secret: every dynamic value
# becomes a reference to the externally managed `gp-runtime` Secret.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

python3 - <<'PY'
import pathlib, re
import yaml

compose = yaml.safe_load(pathlib.Path("infra/docker-compose.prod.yml").read_text())
services = compose["services"]
EXCLUDED = {"postgres", "redis", "mysql", "aviator-bot"}
app_services = [name for name in services if name not in EXCLUDED]

port_of = {}
for df in sorted(pathlib.Path("services").glob("*/Dockerfile")):
    m = re.search(r"ENV PORT=(\d+)", df.read_text())
    if m:
        port_of[df.parent.name] = int(m.group(1))
# The player/admin SPAs and imported Win2x frontend are served by nginx/apache on
# port 80. They have no service env schema, so they are not in the loop above.
for name in ("admin", "web", "win2x"):
    port_of[name] = 80

# Static apps only serve their root document; core services expose /ready.
STATIC_APPS = {"admin", "web", "win2x"}

health_path_of = {}
for name, svc in services.items():
    test = " ".join((svc.get("healthcheck") or {}).get("test") or [])
    m = re.search(r"http://127\.0\.0\.1(?::\d+)?(/[^ ]*)", test)
    health_path_of[name] = m.group(1) if m else "/"

REPLICAS = {
    "api-gateway": 2, "realtime": 2, "game": 2, "wallet": 2, "payment": 2,
}
HPA = {"api-gateway": (2, 8), "realtime": (2, 8)}
PDB = {"api-gateway": 1, "realtime": 1, "game": 1, "wallet": 1, "payment": 1}
REGISTRY = "__REGISTRY__"
TAG = "__IMAGE_TAG__"
DOMAIN = "__DOMAIN__"
ADMIN_CIDRS = "__ADMIN_CIDRS__"
REDIS_HOST = "__REDIS_HOST__"
MYSQL_HOST = "__MYSQL_HOST__"
CONFIG_MAP = "gp-config"
RUNTIME_SECRET = "gp-runtime"
IMAGE_PULL_SECRET = "ghcr-creds"


def key_name(*parts):
    return "_".join(part.upper().replace("-", "_") for part in parts)


def env_source(service, key, value):
    """Literal values live in a ConfigMap; anything templated needs a Secret."""
    text = str(value)
    if "${" not in text:
        return {"name": key, "valueFrom": {"configMapKeyRef": {"name": CONFIG_MAP, "key": key_name(service, key)}}}, None
    found = re.findall(r"\$\{([A-Z][A-Z0-9_]*)[:?]", text)
    exact = re.fullmatch(r"\$\{[A-Z][A-Z0-9_]*:(\?required|-[^{}]*)\}", text)
    secret_key = found[0] if exact and len(found) == 1 else key_name(service, key)
    return {"name": key, "valueFrom": {"secretKeyRef": {"name": RUNTIME_SECRET, "key": secret_key}}}, secret_key


def resources_of(svc):
    r = ((svc.get("deploy") or {}).get("resources") or {})
    limits = r.get("limits") or {}
    reservations = r.get("reservations") or {}
    cpu = str(limits.get("cpus", "0.5"))
    return {
        "requests": {"cpu": cpu, "memory": reservations.get("memory", "128M")},
        "limits": {"cpu": cpu, "memory": limits.get("memory", "512M")},
    }


def probe(path, initial_delay, period):
    return {
        "httpGet": {"path": path, "port": "http", "scheme": "HTTP"},
        "initialDelaySeconds": initial_delay,
        "periodSeconds": period,
        "timeoutSeconds": 3,
        "failureThreshold": 3,
    }


def service_rule(host, service):
    return {
        "host": host,
        "http": {"paths": [{
            "path": "/",
            "pathType": "Prefix",
            "backend": {"service": {"name": service, "port": {"number": port_of[service]}}},
        }]},
    }


config = {}
secret_keys = set()
deployments, k8s_services, hpas, pdbs = [], [], [], []

for name in app_services:
    svc = services[name]
    port = port_of[name]
    labels = {"app.kubernetes.io/name": "gp", "app.kubernetes.io/component": name}
    env = []
    for key, value in sorted((svc.get("environment") or {}).items()):
        # 09_DEPLOYMENT: DATABASE_URL is one base DSN in the gp-runtime Secret;
        # each service appends its own search_path. Kubernetes expands $(VAR)
        # only when the referenced var is defined earlier in the same list.
        if key == "DATABASE_URL":
            schema = re.search(r"search_path(?:%3D|=)([A-Za-z0-9_]+)", str(value))
            if schema:
                env.append({"name": "DATABASE_URL_BASE", "valueFrom": {"secretKeyRef": {"name": RUNTIME_SECRET, "key": "DATABASE_URL"}}})
                env.append({"name": "DATABASE_URL", "value": f"$(DATABASE_URL_BASE)?options=-csearch_path%3D{schema.group(1)}"})
                secret_keys.add("DATABASE_URL")
                continue
        source, secret_key = env_source(name, key, value)
        env.append(source)
        if secret_key:
            secret_keys.add(secret_key)
        else:
            config[key_name(name, key)] = str(value)

    deployments.append({
        "apiVersion": "apps/v1",
        "kind": "Deployment",
        "metadata": {"name": name, "labels": dict(labels)},
        "spec": {
            "replicas": REPLICAS.get(name, 1),
            "revisionHistoryLimit": 5,
            "minReadySeconds": 5,
            "progressDeadlineSeconds": 600,
            "strategy": {"type": "RollingUpdate", "rollingUpdate": {"maxUnavailable": 0, "maxSurge": 1}},
            "selector": {"matchLabels": dict(labels)},
            "template": {
                "metadata": {"labels": dict(labels)},
                "spec": {
                    "terminationGracePeriodSeconds": 30,
                    "imagePullSecrets": [{"name": IMAGE_PULL_SECRET}],
                    "containers": [{
                        "name": name,
                        "image": f"{REGISTRY}/{name}:{TAG}",
                        "imagePullPolicy": "IfNotPresent",
                        "ports": [{"name": "http", "containerPort": port, "protocol": "TCP"}],
                        "env": env,
                        "resources": resources_of(svc),
                        "livenessProbe": probe(health_path_of[name], 15, 15),
                        # Static frontends only serve a root document. Every
                        # core service now exposes a dependency-aware /ready.
                        "readinessProbe": probe("/" if name in STATIC_APPS else "/ready", 5, 5),
                    }],
                },
            },
        },
    })
    k8s_services.append({
        "apiVersion": "v1",
        "kind": "Service",
        "metadata": {"name": name, "labels": dict(labels)},
        "spec": {
            "type": "ClusterIP",
            "selector": dict(labels),
            "ports": [{"name": "http", "port": port, "targetPort": "http", "protocol": "TCP"}],
        },
    })

for name, (minimum, maximum) in HPA.items():
    hpas.append({
        "apiVersion": "autoscaling/v2",
        "kind": "HorizontalPodAutoscaler",
        "metadata": {"name": name},
        "spec": {
            "scaleTargetRef": {"apiVersion": "apps/v1", "kind": "Deployment", "name": name},
            "minReplicas": minimum,
            "maxReplicas": maximum,
            "metrics": [{
                "type": "Resource",
                "resource": {"name": "cpu", "target": {"type": "Utilization", "averageUtilization": 70}},
            }],
        },
    })

for name, minimum in PDB.items():
    pdbs.append({
        "apiVersion": "policy/v1",
        "kind": "PodDisruptionBudget",
        "metadata": {"name": name},
        "spec": {
            "minAvailable": minimum,
            "selector": {"matchLabels": {"app.kubernetes.io/name": "gp", "app.kubernetes.io/component": name}},
        },
    })

# Managed datastores keep the Compose-derived DNS names without running a
# database in the cluster; the operator supplies the real host at render time.
external_services = [
    {"apiVersion": "v1", "kind": "Service", "metadata": {"name": "redis"}, "spec": {"type": "ExternalName", "externalName": REDIS_HOST}},
    {"apiVersion": "v1", "kind": "Service", "metadata": {"name": "mysql"}, "spec": {"type": "ExternalName", "externalName": MYSQL_HOST}},
]

public_hosts = [f"api.{DOMAIN}", f"play.{DOMAIN}", f"win2x.{DOMAIN}"]
ingresses = [
    {
        "apiVersion": "networking.k8s.io/v1",
        "kind": "Ingress",
        "metadata": {
            "name": "gp-public",
            "annotations": {
                "cert-manager.io/cluster-issuer": "letsencrypt-prod",
                "nginx.ingress.kubernetes.io/force-ssl-redirect": "true",
                "nginx.ingress.kubernetes.io/ssl-redirect": "true",
            },
        },
        "spec": {
            "ingressClassName": "nginx",
            "tls": [{"hosts": public_hosts, "secretName": "gp-public-tls"}],
            "rules": [
                service_rule(f"api.{DOMAIN}", "api-gateway"),
                {
                    "host": f"play.{DOMAIN}",
                    "http": {"paths": [
                        {
                            "path": "/v1",
                            "pathType": "Prefix",
                            "backend": {"service": {"name": "api-gateway", "port": {"number": port_of["api-gateway"]}}},
                        },
                        {
                            "path": "/ws",
                            "pathType": "Prefix",
                            "backend": {"service": {"name": "api-gateway", "port": {"number": port_of["api-gateway"]}}},
                        },
                        {
                            "path": "/",
                            "pathType": "Prefix",
                            "backend": {"service": {"name": "web", "port": {"number": port_of["web"]}}},
                        },
                    ]},
                },
                service_rule(f"win2x.{DOMAIN}", "win2x"),
            ],
        },
    },
    {
        "apiVersion": "networking.k8s.io/v1",
        "kind": "Ingress",
        "metadata": {
            "name": "gp-admin",
            "annotations": {
                "cert-manager.io/cluster-issuer": "letsencrypt-prod",
                "nginx.ingress.kubernetes.io/force-ssl-redirect": "true",
                # A separate host on a VPN/IP allowlist; not a path behind the
                # public host where a routing mistake could expose the admin UI.
                "nginx.ingress.kubernetes.io/whitelist-source-range": ADMIN_CIDRS,
            },
        },
        "spec": {
            "ingressClassName": "nginx",
            "tls": [{"hosts": [f"admin.{DOMAIN}"], "secretName": "gp-admin-tls"}],
            # The host is the dashboard SPA; /v1/admin/* is proxied to the
            # gateway by apps/admin/nginx.conf. admin-risk is JSON-only and
            # would answer the dashboard root with a 404.
            "rules": [service_rule(f"admin.{DOMAIN}", "admin")],
        },
    },
    {
        "apiVersion": "networking.k8s.io/v1",
        "kind": "Ingress",
        "metadata": {
            "name": "gp-ws",
            "annotations": {
                "cert-manager.io/cluster-issuer": "letsencrypt-prod",
                "nginx.ingress.kubernetes.io/force-ssl-redirect": "true",
                "nginx.ingress.kubernetes.io/proxy-read-timeout": "3600",
                "nginx.ingress.kubernetes.io/proxy-send-timeout": "3600",
                "nginx.ingress.kubernetes.io/upgrade-types": "WebSocket",
            },
        },
        "spec": {
            "ingressClassName": "nginx",
            "tls": [{"hosts": [f"ws.{DOMAIN}"], "secretName": "gp-ws-tls"}],
            # The client dials /ws. The gateway owns the /ws -> /socket.io/
            # translation; raw realtime only serves Socket.IO's own path.
            "rules": [service_rule(f"ws.{DOMAIN}", "api-gateway")],
        },
    },
]

namespace = {"apiVersion": "v1", "kind": "Namespace", "metadata": {"name": "gp", "labels": {"app.kubernetes.io/name": "gp"}}}
configmap = {"apiVersion": "v1", "kind": "ConfigMap", "metadata": {"name": CONFIG_MAP}, "data": config}

out = pathlib.Path("infra/k8s")
out.mkdir(parents=True, exist_ok=True)


def write(name, docs):
    body = "---\n" + "\n---\n".join(yaml.safe_dump(doc, sort_keys=False, default_flow_style=False) for doc in docs)
    (out / name).write_text(body)


write("namespace.yaml", [namespace])
write("configmap.yaml", [configmap])
write("external-services.yaml", external_services)
write("services.yaml", k8s_services)
write("deployments.yaml", deployments)
write("ingress.yaml", ingresses)
write("hpa.yaml", hpas)
write("pdb.yaml", pdbs)

(out / "secret-keys.txt").write_text("\n".join(sorted(secret_keys)) + "\n")
(out / "kustomization.yaml").write_text("""# The generated resources are rendered by scripts/k8s-render.sh before apply:
# placeholders for registry, image tag, domain, admin CIDRs and managed datastore
# hosts must be filled. `gp-runtime` and `ghcr-creds` are created outside git.
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - namespace.yaml
  - configmap.yaml
  - external-services.yaml
  - services.yaml
  - deployments.yaml
  - ingress.yaml
  - hpa.yaml
  - pdb.yaml
""")
print(f"wrote infra/k8s with {len(deployments)} deployments and {len(secret_keys)} runtime secret keys")
PY
