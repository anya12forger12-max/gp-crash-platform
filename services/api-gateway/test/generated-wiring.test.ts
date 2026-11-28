import { describe, it, expect } from "vitest";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

/**
 * The route map is only as real as the generated deployment wiring behind it.
 * These upstreams were added to the gateway schema but the compose/Kubernetes
 * generators had never emitted a matching variable, so a route could look
 * correct in a unit test and still 404 in every deployed environment.
 */
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const FORKED_UPSTREAMS: Array<[key: string, service: string, port: number]> = [
  ["CHAT_URL", "chat", 3016],
  ["CODENAMES_URL", "codenames", 3017],
  ["GAME_ENGINE_URL", "game-engine", 3018],
  ["GIN_RUMMY_URL", "gin-rummy", 3019],
  ["LEADERBOARD_URL", "leaderboard", 3020],
  ["PICTIONARY_URL", "pictionary", 3021],
];

interface ComposeDoc {
  services: Record<string, { environment?: Record<string, string> }>;
}

describe("generated manifests wire every gateway upstream", () => {
  it("sets each forked URL on the gateway in both generated Compose files", async () => {
    for (const file of ["infra/docker-compose.stack.yml", "infra/docker-compose.prod.yml"]) {
      const doc = parseYaml(await readFile(`${ROOT}/${file}`, "utf-8")) as ComposeDoc;
      const gateway = doc.services["api-gateway"];
      if (!gateway) throw new Error(`${file}: no api-gateway service`);
      for (const [key, service, port] of FORKED_UPSTREAMS) {
        expect(doc.services[service], `${file}: ${service} is not deployed`).toBeDefined();
        expect(gateway.environment?.[key], `${file}: ${key}`).toBe(`http://${service}:${port}`);
      }
    }
  });

  it("emits the same URLs into the generated Kubernetes ConfigMap", async () => {
    const doc = parseYaml(await readFile(`${ROOT}/infra/k8s/configmap.yaml`, "utf-8")) as {
      data: Record<string, string>;
    };
    for (const [key, service, port] of FORKED_UPSTREAMS) {
      expect(doc.data[`API_GATEWAY_${key}`]).toBe(`http://${service}:${port}`);
    }
  });

  it("no longer proxies the edge root to a nonexistent landing container", async () => {
    const conf = await readFile(`${ROOT}/infra/nginx/default.conf`, "utf-8");
    expect(conf).not.toContain("upstream landing");
    expect(conf).not.toContain("proxy_pass http://landing");
    expect(conf).toContain("proxy_pass http://web");
  });
});
