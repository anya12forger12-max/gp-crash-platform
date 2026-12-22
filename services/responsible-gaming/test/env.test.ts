import { describe, it, expect } from "vitest";
import { responsibleGamingEnvSchema } from "../src/env.js";

const base = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  LOG_LEVEL: "silent",
} as const;

describe("responsible-gaming env", () => {
  it("uses conservative defaults", () => {
    const env = responsibleGamingEnvSchema.parse(base);
    expect(env.REQUIRE_AGE_ATTESTATION).toBe(true);
    expect(env.ALLOW_OPERATOR_LIMIT_RAISE).toBe(false);
  });

  it("parses \"false\" as false for both control flags", () => {
    const env = responsibleGamingEnvSchema.parse({
      ...base,
      REQUIRE_AGE_ATTESTATION: "false",
      ALLOW_OPERATOR_LIMIT_RAISE: "false",
    });
    expect(env.REQUIRE_AGE_ATTESTATION).toBe(false);
    expect(env.ALLOW_OPERATOR_LIMIT_RAISE).toBe(false);
  });

  it("parses \"true\" as true", () => {
    const env = responsibleGamingEnvSchema.parse({
      ...base,
      REQUIRE_AGE_ATTESTATION: "TRUE",
      ALLOW_OPERATOR_LIMIT_RAISE: "1",
    });
    expect(env.REQUIRE_AGE_ATTESTATION).toBe(true);
    expect(env.ALLOW_OPERATOR_LIMIT_RAISE).toBe(true);
  });

  it("still accepts real booleans from in-process config", () => {
    const env = responsibleGamingEnvSchema.parse({
      ...base,
      REQUIRE_AGE_ATTESTATION: false,
      ALLOW_OPERATOR_LIMIT_RAISE: true,
    });
    expect(env.REQUIRE_AGE_ATTESTATION).toBe(false);
    expect(env.ALLOW_OPERATOR_LIMIT_RAISE).toBe(true);
  });

  it("rejects an unrecognised boolean string", () => {
    expect(
      responsibleGamingEnvSchema.safeParse({ ...base, REQUIRE_AGE_ATTESTATION: "nope" }).success,
    ).toBe(false);
  });
});
