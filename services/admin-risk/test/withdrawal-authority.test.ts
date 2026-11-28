import { describe, it, expect } from "vitest";
import { FINANCE_WITHDRAWAL_LIMIT, withdrawalApprovalAuthority } from "../src/withdrawal-authority.js";

describe("withdrawal approval authority", () => {
  it("matches the prompt's finance ceiling", () => {
    expect(FINANCE_WITHDRAWAL_LIMIT).toBe("5000.00000000");
  });

  it("lets finance approve up to and including 5,000", () => {
    expect(withdrawalApprovalAuthority("finance", "4999.99999999").allowed).toBe(true);
    expect(withdrawalApprovalAuthority("finance", "5000").allowed).toBe(true);
  });

  it("requires a superadmin above 5,000", () => {
    const denied = withdrawalApprovalAuthority("finance", "5000.00000001");
    expect(denied.allowed).toBe(false);
    expect(denied.allowed === false && denied.reason).toContain("superadmin");
    expect(withdrawalApprovalAuthority("superadmin", "5000.00000001").allowed).toBe(true);
  });

  it("fails closed when the amount is missing or malformed", () => {
    for (const amount of [undefined, null, "abc", "1e4", "0", -1, 100]) {
      expect(withdrawalApprovalAuthority("finance", amount).allowed).toBe(false);
      expect(withdrawalApprovalAuthority("superadmin", amount).allowed).toBe(false);
    }
  });

  it("keeps non-finance roles out even when an amount is present", () => {
    expect(withdrawalApprovalAuthority("support", "10").allowed).toBe(false);
    expect(withdrawalApprovalAuthority("risk", "10").allowed).toBe(false);
  });
});
