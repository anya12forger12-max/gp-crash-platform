import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MOBILE = join(dirname(fileURLToPath(import.meta.url)), "..");
const activity = readFileSync(
  join(MOBILE, "android/app/src/main/java/com/gp/crash/MainActivity.java"),
  "utf8",
);

/**
 * Release builds carry balances and admin TOTP codes. Screenshot suppression is
 * enforceable with platform APIs, so it must not be left to a comment promising
 * hardening that the APK does not actually apply.
 */
describe("MainActivity screenshot policy", () => {
  it("sets FLAG_SECURE only for non-debuggable builds", () => {
    expect(activity).toContain("if (!getApplicationInfo().debuggable)");
    expect(activity).toContain("WindowManager.LayoutParams.FLAG_SECURE");
    expect(activity).toContain("getWindow().setFlags(");
  });
});
