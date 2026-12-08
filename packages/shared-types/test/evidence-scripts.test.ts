import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));

function runEvidenceScript(
  script: string,
  args: string[],
  env: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [join(root, "tests", "performance", script), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("offline fairness evidence scripts", () => {
  it("refuses to pass an RTP run whose formula was never cross-checked", () => {
    // 10k rounds land inside the documented 0.03 tolerance, so the only
    // possible failure is the missing source cross-check.
    const result = runEvidenceScript("rtp-simulation.mjs", ["--rounds", "10000"], {
      FAIRNESS_MODE: "local",
    });
    const report = JSON.parse(result.stdout) as {
      pass: boolean;
      formulaCrossCheck: null;
      formulaCrossCheckPassed: boolean;
      stages: Array<{ withinTolerance: boolean }>;
    };

    expect(result.status).toBe(1);
    expect(report.formulaCrossCheck).toBeNull();
    expect(report.formulaCrossCheckPassed).toBe(false);
    expect(report.stages.every((stage) => stage.withinTolerance)).toBe(true);
    expect(report.pass).toBe(false);
  });

  it("accepts a replay fixture with commitment <= crash <= reveal", () => {
    const result = runEvidenceScript("replay-verifier.mjs", [
      "--fixture",
      join(root, "tests", "performance", "fixtures", "replay.example.json"),
    ]);
    const report = JSON.parse(result.stdout) as {
      pass: boolean;
      rounds: Array<{ capturedTimeOrder: { valid: boolean | null } }>;
    };

    expect(result.status).toBe(0);
    expect(report.pass).toBe(true);
    expect(report.rounds[0]?.capturedTimeOrder.valid).toBe(true);
  });

  it("rejects a commitment captured after the crash but before the reveal", () => {
    const temp = mkdtempSync(join(tmpdir(), "gp-replay-"));
    try {
      const example = JSON.parse(
        readFileSync(join(root, "tests", "performance", "fixtures", "replay.example.json"), "utf8"),
      ) as Record<string, unknown>;
      // The old ordering check only compared committedAt to revealedAt, so this
      // fixture used to pass despite the hash being captured after the crash.
      example.committedAt = "2026-11-28T00:00:05.000Z";
      const fixturePath = join(temp, "late-commitment.json");
      writeFileSync(fixturePath, JSON.stringify(example));

      const result = runEvidenceScript("replay-verifier.mjs", ["--fixture", fixturePath]);
      const report = JSON.parse(result.stdout) as {
        pass: boolean;
        rounds: Array<{ capturedTimeOrder: { valid: boolean | null } }>;
      };

      expect(result.status).toBe(1);
      expect(report.pass).toBe(false);
      expect(report.rounds[0]?.capturedTimeOrder.valid).toBe(false);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
