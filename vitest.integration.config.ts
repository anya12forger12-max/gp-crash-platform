import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

/**
 * Vitest config for the cross-service integration suite.
 *
 * It exists because the integration tests cannot live inside a service package:
 * the game service drives the wallet, but does not depend on it, and adding that
 * dependency just to reach its source would invert the architecture. So the tests
 * sit at the root and import service *sources* directly, and this config supplies
 * the `@gp/*` aliases that each service's own vitest config would otherwise give
 * it. Importing source rather than built dist is deliberate -- it means the tests
 * exercise the code as written, with no stale-build false negatives.
 */
const pkg = (name: string, entry: string) =>
  fileURLToPath(new URL(`./packages/${name}/src/${entry}`, import.meta.url));

export default defineConfig({
  test: {
    include: ["tests/integration/**/*.test.ts"],
    environment: "node",
    testTimeout: 60_000,
    hookTimeout: 90_000,
    // these share one Postgres and one Redis, so they must not run concurrently
    fileParallelism: false,
    pool: "forks",
  },
  resolve: {
    alias: {
      "@gp/config": pkg("config", "index.ts"),
      "@gp/event-bus": pkg("event-bus", "index.ts"),
      "@gp/event-bridge": pkg("event-bridge", "src/index.ts"),
      "@gp/shared-types": pkg("shared-types", "index.ts"),
    },
  },
});
