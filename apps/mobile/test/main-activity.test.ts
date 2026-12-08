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
    // ApplicationInfo has no public `debuggable` field in the SDK stubs, so the
    // check must read FLAG_DEBUGGABLE out of `flags` — a source assertion here
    // is also a compile gate, since normal CI never builds the Java sources.
    expect(activity).toContain(
      "(getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) == 0",
    );
    expect(activity).toContain("import android.content.pm.ApplicationInfo;");
    expect(activity).toContain("WindowManager.LayoutParams.FLAG_SECURE");
    expect(activity).toContain("getWindow().setFlags(");
  });
});
