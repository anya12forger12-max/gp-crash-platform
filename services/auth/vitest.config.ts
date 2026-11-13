import { defineConfig } from "vitest/config";

/**
 * The auth suite creates real password hashes (argon2/bcrypt) and waits on real
 * Redis round-trips. Under a parallel `pnpm -r test` run that pushes individual
 * cases past vitest's 5s default, which produced flaky timeouts that had
 * nothing to do with the code under test. 30s leaves generous headroom without
 * hiding a genuine hang.
 */
export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
