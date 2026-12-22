import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/** Static checks on the tag-triggered release pipelines. No CI run is implied. */
const WORKFLOWS = join(process.cwd(), ".github", "workflows");

type Step = { name?: string; run?: string; env?: Record<string, string>; uses?: string };
type Workflow = {
  name: string;
  on: { push: { tags: string[] }; workflow_dispatch: unknown };
  permissions: Record<string, string>;
  concurrency: { group: string; "cancel-in-progress": boolean };
  jobs: Record<string, { steps: Step[] }>;
};

function load(name: string): Workflow {
  return parse(readFileSync(join(WORKFLOWS, name), "utf8")) as Workflow;
}

function scriptText(doc: Workflow): string {
  return Object.values(doc.jobs)
    .flatMap((job) => job.steps)
    .map((step) => step.run ?? "")
    .join("\n");
}

function envValues(doc: Workflow): Record<string, string> {
  return Object.assign(
    {},
    ...Object.values(doc.jobs)
      .flatMap((job) => job.steps)
      .map((step) => step.env ?? {}),
  );
}

describe("tag-triggered release workflows", () => {
  const apk = load("apk-release.yml");
  const ota = load("ota.yml");

  it("only release on their own tags, never on a branch push", () => {
    expect(apk.on.push.tags).toEqual(["apk-v*"]);
    expect(ota.on.push.tags).toEqual(["web-v*"]);
    expect(apk.on.workflow_dispatch).toBeDefined();
    expect(ota.on.workflow_dispatch).toBeDefined();
    expect(apk.concurrency["cancel-in-progress"]).toBe(false);
    expect(ota.concurrency["cancel-in-progress"]).toBe(false);
    expect(scriptText(apk)).toContain('if [ "$GITHUB_REF_TYPE" != "tag" ]');
    expect(scriptText(ota)).toContain('if [ "$GITHUB_REF_TYPE" != "tag" ]');
  });

  it("rejects non-semver OTA tags before building a bundle with a different version", () => {
    const script = scriptText(ota);
    expect(script).toContain('version="${GITHUB_REF_NAME#web-v}"');
    expect(script).toMatch(/OTA tag must be strict semver/);
    expect(script).toContain('node -p "require(\'./apps/web/package.json\').version"');
    expect(script).toMatch(/does not match apps\/web\/package\.json/);
  });

  it("refuses a manual image tag that does not identify the checked-out commit", () => {
    for (const name of ["deploy.yml", "deploy-k8s.yml"]) {
      const script = scriptText(load(name));
      expect(script, name).toContain('if [ -n "${INPUT_IMAGE_TAG:-}" ] && [ "$tag" != "$GITHUB_SHA" ]');
      expect(script, name).toMatch(/this workflow builds and pushes that commit/);
    }
  });

  it("runs the root release tests in the main CI job", () => {
    const ci = load("ci.yml");
    const testStep = Object.values(ci.jobs)
      .flatMap((job) => job.steps)
      .find((step) => step.name === "typescript tests");
    expect(testStep?.run?.trim()).toBe("pnpm test");
  });

  it("signs the APK from CI secrets outside the repository and verifies v2/v3", () => {
    const script = scriptText(apk);
    const env = envValues(apk);
    expect(apk.permissions.contents).toBe("write");
    expect(env.RELEASE_KEYSTORE_B64).toBe("${{ secrets.RELEASE_KEYSTORE_B64 }}");
    expect(env.RELEASE_STORE_PASSWORD).toBe("${{ secrets.RELEASE_STORE_PASSWORD }}");
    expect(env.RELEASE_KEY_ALIAS).toBe("${{ secrets.RELEASE_KEY_ALIAS }}");
    expect(env.RELEASE_KEY_PASSWORD).toBe("${{ secrets.RELEASE_KEY_PASSWORD }}");
    expect(script).toContain("$RUNNER_TEMP/android-release/release.jks");
    expect(script).toContain("base64 --decode");
    expect(script).toContain("chmod 600");
    expect(script).toContain("pnpm --filter @gp/mobile apk:release");
    expect(script).toContain("apksigner");
    expect(script).toContain("v2 scheme (APK Signature Scheme v2): true");
    expect(script).toContain("v3 scheme (APK Signature Scheme v3): true");
    expect(script).toContain("sha256sum");
    expect(script).toContain("gh release create");
    // No keystore material or risky OTA side effect in the APK pipeline.
    expect(script).not.toMatch(/storeFile=|storePassword=/);
    expect(script).not.toContain("pnpm ota:publish");
  });

  it("registers an inactive OTA bundle with human-provided storage config", () => {
    const script = scriptText(ota);
    const env = envValues(ota);
    expect(ota.permissions.contents).toBe("read");
    expect(script).toContain("pnpm ota:publish");
    expect(script).not.toContain("--dry-run");
    expect(script).not.toMatch(/PATCH|\/activate|activate\(/);
    expect(env.VITE_API_URL).toBe("${{ vars.RELEASE_API_URL }}");
    expect(env.S3_PREFIX).toBe("${{ vars.OTA_S3_PREFIX || 'bundles' }}");
    expect(env.S3_KEY).toBe("${{ secrets.OTA_S3_KEY }}");
    expect(env.S3_SECRET).toBe("${{ secrets.OTA_S3_SECRET }}");
    expect(env.CDN_BASE_URL).toBe("${{ vars.OTA_CDN_BASE_URL }}");
    expect(env.SERVICE_TOKEN).toBe("${{ secrets.SERVICE_TOKEN }}");
    expect(env.OTA_MANDATORY).toBe("false");
    expect(script).not.toContain("minioadmin");
  });
});
