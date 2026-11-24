// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ADMIN_PAGES, can } from "../src/api.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

describe("admin role matrix", () => {
  it("hides exposure from support", () => {
    expect(can(["risk", "superadmin"], "support")).toBe(false);
  });
  it("lets finance approve withdrawals but not config", () => {
    expect(can(["finance", "superadmin"], "finance")).toBe(true);
    expect(can(["superadmin"], "finance")).toBe(false);
  });
  it("denies when signed out", () => {
    expect(can(["superadmin"], null)).toBe(false);
  });

  it("lists every routed page in the shared role matrix", () => {
    const main = readFileSync(join(SRC, "main.tsx"), "utf8");
    const routes = [...main.matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1]!).filter((p) => p !== "/login");
    expect(routes.length).toBeGreaterThan(0);
    for (const path of routes) {
      expect(main).toContain(`<Gate path="${path}">`);
      expect(ADMIN_PAGES.map((p) => p.path)).toContain(path);
    }
  });

  it("does not let support reach privileged screens by direct URL", () => {
    for (const path of ["/config", "/bundles", "/audit", "/exposure", "/withdrawals"]) {
      const page = ADMIN_PAGES.find((p) => p.path === path)!;
      expect(can(page.roles, "support")).toBe(false);
    }
  });
});
