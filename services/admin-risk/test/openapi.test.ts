import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";

/**
 * Every service must publish a parseable openapi.yaml (AGENTS.md: "Every service:
 * src/, migrations/, test/, Dockerfile, openapi.yaml, .env.example").
 *
 * This exists because an unquoted YAML scalar containing ": " parses as a nested
 * mapping, which made admin-risk/openapi.yaml invalid YAML — silently, since
 * nothing in the test suite ever read it. Any client generator, docs site or
 * contract linter consuming these files would have failed.
 */
const SERVICES_DIR = join(import.meta.dirname, "..", "..");
const services = readdirSync(SERVICES_DIR, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .filter((name) => existsSync(join(SERVICES_DIR, name, "package.json")));

interface OpenApiDoc {
  openapi?: string;
  info?: { title?: string; version?: string };
  paths?: Record<string, Record<string, unknown>>;
  components?: Record<string, Record<string, unknown>>;
}

function loadSpec(service: string): { src: string; doc: OpenApiDoc } {
  const file = join(SERVICES_DIR, service, "openapi.yaml");
  const src = readFileSync(file, "utf8");
  return { src, doc: load(src) as OpenApiDoc };
}

describe("openapi contracts", () => {
  it("finds the workspace services", () => {
    expect(services).toContain("admin-risk");
    expect(services).toContain("api-gateway");
  });

  describe.each(services)("%s", (service) => {
    const specPath = join(SERVICES_DIR, service, "openapi.yaml");

    it("publishes an openapi.yaml", () => {
      expect(existsSync(specPath), `${service} is missing openapi.yaml`).toBe(true);
    });

    it("is valid YAML (regression: unquoted ': ' scalars)", () => {
      const { doc } = loadSpec(service);
      expect(doc).toBeTruthy();
    });

    it("declares openapi 3.x with info and at least one path", () => {
      const { doc } = loadSpec(service);
      expect(doc.openapi).toMatch(/^3\./);
      expect(doc.info?.title).toBeTruthy();
      expect(doc.info?.version).toBeTruthy();
      expect(Object.keys(doc.paths ?? {}).length).toBeGreaterThan(0);
    });

    it("has no dangling internal $ref", () => {
      const { src, doc } = loadSpec(service);
      const refs = [...src.matchAll(/\$ref:\s*["']#\/components\/(\w+)\/([\w-]+)["']/g)];
      for (const match of refs) {
        const group = match[1]!;
        const name = match[2]!;
        expect(
          (doc.components?.[group] as Record<string, unknown> | undefined)?.[name],
          `${service}: $ref #/components/${group}/${name} does not resolve`,
        ).toBeDefined();
      }
    });
  });
});
