// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { authReturnPath } from "../src/features/auth/auth-screens.js";

describe("authReturnPath", () => {
  it("keeps ordinary in-app destinations, including query and hash", () => {
    expect(authReturnPath({ from: "/wallet?tab=history#recent" })).toBe("/wallet?tab=history#recent");
    expect(authReturnPath({ from: "/" })).toBe("/");
  });

  it("rejects protocol-relative and browser-normalized external destinations", () => {
    for (const from of [
      "//evil.example/phish",
      "/\\evil.example/phish",
      "/\tevil.example",
      "https://evil.example",
      "evil.example",
    ]) {
      expect(authReturnPath({ from })).toBeNull();
    }
  });

  it("rejects auth screens that would create a redirect loop", () => {
    expect(authReturnPath({ from: "/login" })).toBeNull();
    expect(authReturnPath({ from: "/register" })).toBeNull();
    expect(authReturnPath({ from: "/forgot" })).toBeNull();
  });

  it("rejects malformed state", () => {
    expect(authReturnPath(null)).toBeNull();
    expect(authReturnPath({})).toBeNull();
    expect(authReturnPath({ from: 42 })).toBeNull();
  });
});
