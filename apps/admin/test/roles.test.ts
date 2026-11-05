// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { can } from "../src/api.js";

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
});
