// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PAGES = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "pages", "pages.tsx");
const source = readFileSync(PAGES, "utf8");

describe("admin response keys", () => {
  it("reads collections from the keys admin-risk actually returns", () => {
    expect(source).toContain('adminApi<{ withdrawals:');
    expect(source).toContain('r.withdrawals');
    expect(source).toContain('adminApi<{ flags:');
    expect(source).toContain('r.flags');
    expect(source).toContain('adminApi<{ config: Record<string, unknown> }>');
    expect(source).toContain('Object.entries(r.config ?? {})');
    expect(source).toContain('adminApi<{ bundles:');
    expect(source).toContain('r.bundles');
    expect(source).toContain('adminApi<{ entries:');
    expect(source).toContain('r.entries');
  });

  it("does not read the old generic items key from named admin collections", () => {
    for (const path of [
      "/v1/admin/withdrawals",
      "/v1/admin/risk/flags",
      "/v1/admin/config",
      "/v1/admin/bundles",
      "/v1/admin/audit-log",
    ]) {
      const line = source.split("\n").find((l) => l.includes(path)) ?? "";
      expect(line).not.toContain("r.items");
    }
  });

  it("uses the exposure keys returned by the service", () => {
    expect(source).toContain("data.totalExposure");
    expect(source).toContain("data.liveExposure");
    expect(source).not.toContain("data.maxLiability");
  });
});
