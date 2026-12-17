import { describe, it, expect } from "vitest";
import { rewardsEnvSchema } from "../src/env.js";

const base = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
  REDIS_URL: "redis://localhost:6379",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  LOG_LEVEL: "silent",
} as const;

describe("rewards env", () => {
  it("defaults monetary rewards to disabled", () => {
    expect(rewardsEnvSchema.parse(base).MONETARY_REWARDS_ENABLED).toBe(false);
  });

  it("parses string booleans without treating \"false\" as true", () => {
    expect(
      rewardsEnvSchema.parse({ ...base, MONETARY_REWARDS_ENABLED: "false" }).MONETARY_REWARDS_ENABLED,
    ).toBe(false);
    expect(
      rewardsEnvSchema.parse({ ...base, MONETARY_REWARDS_ENABLED: "0" }).MONETARY_REWARDS_ENABLED,
    ).toBe(false);
    expect(
      rewardsEnvSchema.parse({ ...base, MONETARY_REWARDS_ENABLED: "true" }).MONETARY_REWARDS_ENABLED,
    ).toBe(true);
    expect(
      rewardsEnvSchema.parse({ ...base, MONETARY_REWARDS_ENABLED: " TRUE " }).MONETARY_REWARDS_ENABLED,
    ).toBe(true);
  });

  it("still accepts real booleans from in-process config", () => {
    expect(
      rewardsEnvSchema.parse({ ...base, MONETARY_REWARDS_ENABLED: true }).MONETARY_REWARDS_ENABLED,
    ).toBe(true);
    expect(
      rewardsEnvSchema.parse({ ...base, MONETARY_REWARDS_ENABLED: false }).MONETARY_REWARDS_ENABLED,
    ).toBe(false);
  });

  it("rejects an unrecognised boolean string instead of silently enabling it", () => {
    expect(
      rewardsEnvSchema.safeParse({ ...base, MONETARY_REWARDS_ENABLED: "maybe" }).success,
    ).toBe(false);
  });
});
