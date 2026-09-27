import { describe, it, expect } from "vitest";
// the formatting helpers are pure, so they can be asserted without a DOM
import { formatAmount, multiplierColor, movementToneFor } from "../src/money.js";

describe("formatAmount", () => {
  it("groups thousands and keeps the backend's decimals", () => {
    expect(formatAmount("1234567.89123456")).toBe("1,234,567.89123456");
    expect(formatAmount("0")).toBe("0");
    expect(formatAmount("100.50000000")).toBe("100.50000000");
  });

  it("preserves the sign and the unpadded canonical form", () => {
    expect(formatAmount("-42.5")).toBe("-42.5");
    expect(formatAmount("100.5")).toBe("100.5");
  });

  it("never drops or invents precision", () => {
    // 8dp is the storage precision (NUMERIC(20,8)); anything longer is truncated
    expect(formatAmount("1.123456789")).toBe("1.12345678");
    // a bare trailing dot is malformed input and normalises away rather than
    // rendering a lone "."
    expect(formatAmount("1.")).toBe("1");
  });

  it("is exact where a float would drift", () => {
    // 0.1 + 0.2 !== 0.3 in binary floating point; string maths must not drift
    expect(formatAmount("0.30000000")).toBe("0.30000000");
    expect(formatAmount("1000000.00000001")).toBe("1,000,000.00000001");
  });
});

describe("multiplierColor", () => {
  it("uses the spec ranges: <2x blue, 2-10x purple, >=10x pink", () => {
    expect(multiplierColor(1)).toBe("var(--mult-low)");
    expect(multiplierColor(1.99)).toBe("var(--mult-low)");
    expect(multiplierColor(2)).toBe("var(--mult-mid)");
    expect(multiplierColor(9.99)).toBe("var(--mult-mid)");
    expect(multiplierColor(10)).toBe("var(--mult-high)");
    expect(multiplierColor(1234.5)).toBe("var(--mult-high)");
  });
});

describe("movementToneFor", () => {
  it("codes incoming movements as credits and outgoing as debits", () => {
    expect(movementToneFor("deposit")).toBe("in");
    expect(movementToneFor("payout")).toBe("in");
    expect(movementToneFor("win")).toBe("in");
    expect(movementToneFor("rakeback")).toBe("in");
    expect(movementToneFor("bet")).toBe("out");
    expect(movementToneFor("withdraw")).toBe("out");
    expect(movementToneFor("stake")).toBe("out");
  });

  it("lets an explicit status override the type (pending / rejected)", () => {
    expect(movementToneFor("withdraw", "PENDING_APPROVAL")).toBe("pending");
    expect(movementToneFor("withdraw", "rejected")).toBe("rejected");
    expect(movementToneFor("deposit", "COMPLETED")).toBe("in");
  });

  it("defaults unknown types to outgoing rather than crediting by accident", () => {
    expect(movementToneFor("something_new")).toBe("out");
  });
});
