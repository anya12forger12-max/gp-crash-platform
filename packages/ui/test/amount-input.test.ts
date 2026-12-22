import { describe, expect, it } from "vitest";
import { clampAmount, sanitizeAmountInput, scaleAmount } from "../src/input.js";

describe("AmountInput decimal safety", () => {
  it("keeps one decimal point and at most eight fractional digits", () => {
    expect(sanitizeAmountInput("1.2.3")).toBe("1.23");
    expect(sanitizeAmountInput("12.123456789")).toBe("12.12345678");
    expect(sanitizeAmountInput(".5x")).toBe("0.5");
    expect(sanitizeAmountInput("1a2b")).toBe("12");
  });

  it("halves and doubles without floating-point drift", () => {
    expect(scaleAmount("0.3", 0.5)).toBe("0.15");
    expect(scaleAmount("0.00000001", 0.5)).toBe("0.00000001");
    expect(scaleAmount("0.00000003", 2)).toBe("0.00000006");
    expect(scaleAmount("1.23456789", 2)).toBe("2.46913578");
  });

  it("clamps against bounds in the same decimal space", () => {
    expect(clampAmount("2.5", "10", "max")).toBeNull();
    expect(clampAmount("12.50000001", "12.5", "max")).toBe("12.5");
    expect(clampAmount("0.1", "0.5", "min")).toBe("0.5");
    expect(clampAmount("0.5", "0.5", "min")).toBeNull();
    expect(clampAmount("1", undefined, "max")).toBeNull();
  });

  it("rejects malformed values instead of coercing them", () => {
    expect(scaleAmount("1e3", 2)).toBeNull();
    expect(scaleAmount("Infinity", 2)).toBeNull();
    expect(clampAmount("1", "NaN", "max")).toBeNull();
  });
});
