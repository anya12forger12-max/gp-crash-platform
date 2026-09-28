import { describe, it, expect } from "vitest";
import { safeEqual, safeEqualHex, serviceTokenOk } from "../src/crypto.js";
import { checkMoney, isValidMoney, describeMoneyProblem, assertMoney } from "../src/money-validation.js";

describe("safeEqual", () => {
  it("matches identical strings", () => {
    expect(safeEqual("s3cret-service-token", "s3cret-service-token")).toBe(true);
  });

  it("rejects different strings of equal length", () => {
    expect(safeEqual("token-aaaaaaaaaa", "token-bbbbbbbbbb")).toBe(false);
  });

  it("rejects a string of different length without throwing", () => {
    expect(safeEqual("short", "much-longer-token")).toBe(false);
  });

  it("handles non-string input as a refusal, not a coercion", () => {
    expect(safeEqual(undefined as unknown as string, "x")).toBe(false);
    expect(safeEqual(1234 as unknown as string, "1234")).toBe(false);
  });

  it("handles unicode without length-mismatch errors", () => {
    expect(safeEqual("pässwörd-ünicode", "pässwörd-ünicode")).toBe(true);
    expect(safeEqual("pässwörd-ünicode", "password-ascii!")).toBe(false);
  });

  it("compares hex case-insensitively", () => {
    expect(safeEqualHex("AABBCC", "aabbcc")).toBe(true);
    expect(safeEqualHex("aabbcc", "aabbcd")).toBe(false);
  });
});

describe("serviceTokenOk", () => {
  const expected = "0123456789abcdef0123456789";

  it("accepts the correct token from a header bag", () => {
    expect(serviceTokenOk({ "x-service-token": expected }, expected)).toBe(true);
  });

  it("rejects a wrong token", () => {
    expect(serviceTokenOk({ "x-service-token": "wrong" + expected.slice(5) }, expected)).toBe(false);
  });

  it("rejects a missing token", () => {
    expect(serviceTokenOk({}, expected)).toBe(false);
  });

  it("rejects an empty token", () => {
    expect(serviceTokenOk({ "x-service-token": "" }, expected)).toBe(false);
  });

  it("rejects a non-string token rather than coercing it", () => {
    // a number or object must never compare equal to a secret
    expect(serviceTokenOk({ "x-service-token": 12345 }, "12345")).toBe(false);
    expect(serviceTokenOk({ "x-service-token": { toString: () => expected } }, expected)).toBe(false);
  });

  it("uses the first value of a repeated header", () => {
    expect(serviceTokenOk({ "x-service-token": [expected, "attacker"] }, expected)).toBe(true);
  });

  it("reads a Headers instance", () => {
    expect(serviceTokenOk(new Headers({ "x-service-token": expected }), expected)).toBe(true);
  });
});

describe("money validation", () => {
  it("accepts a canonical amount", () => {
    expect(isValidMoney("10.00000000")).toBe(true);
    expect(isValidMoney("0.01")).toBe(true);
    expect(isValidMoney("1000")).toBe(true);
  });

  it("rejects a negative amount", () => {
    // the primitive toMoney would happily pass through
    expect(isValidMoney("-5")).toBe(false);
    expect(checkMoney("-5").problem).toBe("not_positive");
  });

  it("rejects zero unless explicitly allowed", () => {
    expect(isValidMoney("0")).toBe(false);
    expect(isValidMoney("0", { allowZero: true })).toBe(true);
  });

  it("rejects a bare number, because money crosses services as a string", () => {
    // accepting a number here would quietly reintroduce float rounding
    expect(checkMoney(10).problem).toBe("not_a_string");
    expect(checkMoney(10.5).problem).toBe("not_a_string");
  });

  it("rejects Infinity and NaN", () => {
    expect(isValidMoney("Infinity")).toBe(false);
    expect(isValidMoney("NaN")).toBe(false);
    expect(isValidMoney("-Infinity")).toBe(false);
  });

  it("rejects more than 8 decimal places", () => {
    expect(isValidMoney("1.123456789")).toBe(false);
  });

  it("rejects absurdly long numbers, and says so distinctly", () => {
    expect(isValidMoney("9".repeat(30))).toBe(false);
    expect(checkMoney("9".repeat(30)).problem).toBe("too_large");
  });

  it("rejects scientific notation and hex", () => {
    expect(isValidMoney("1e3")).toBe(false);
    expect(isValidMoney("0x10")).toBe(false);
  });

  it("rejects empty and whitespace-only strings", () => {
    expect(isValidMoney("")).toBe(false);
    expect(isValidMoney("   ")).toBe(false);
  });

  it("rejects injection-shaped input", () => {
    expect(isValidMoney("10; DROP TABLE wallets")).toBe(false);
    expect(isValidMoney("10' OR '1'='1")).toBe(false);
  });

  it("trims surrounding whitespace, which is a legitimate formatting difference", () => {
    expect(isValidMoney(" 10.00 ")).toBe(true);
  });

  it("never echoes the offending input back in the reason", () => {
    // the reason goes into a 400 body, so it must not reflect attacker input
    const reason = describeMoneyProblem(checkMoney("10; DROP TABLE x").problem);
    expect(reason).not.toContain("DROP");
    expect(reason).not.toContain("10");
  });

  it("gives a distinct reason per problem", () => {
    const problems = [
      checkMoney(1).problem,
      checkMoney("-1").problem,
      checkMoney("Infinity").problem,
      checkMoney("abc").problem,
      checkMoney("9".repeat(30)).problem,
    ];
    expect(new Set(problems).size).toBe(problems.length);
  });

  it("assertMoney throws with context for internal misuse", () => {
    expect(() => assertMoney("10", "bet amount")).not.toThrow();
    expect(() => assertMoney("-1", "bet amount")).toThrow(/bet amount/);
    expect(() => assertMoney("-1", "bet amount")).toThrow(/greater than zero/);
  });

  it("returns a usable Decimal for a valid amount", () => {
    expect(assertMoney("10.5").toFixed(2)).toBe("10.50");
  });
});
