import { describe, expect, it } from "vitest";
import { loadEnv, operatorBridgeEnabled, operatorEnvSchema } from "../src/index";

const base = {
  SERVICE_TOKEN: "x".repeat(16),
  JWT_ACCESS_SECRET: "a".repeat(20),
  JWT_REFRESH_SECRET: "b".repeat(20),
};

const full = {
  ...base,
  OPERATOR_INTEGRATION_ENABLED: "true",
  OPERATOR_ID: "operator-1",
  OPERATOR_CALLBACK_BASE_URL: "https://operator.example.com/settlement",
  OPERATOR_LAUNCH_SECRET: "s".repeat(32),
  OPERATOR_CALLBACK_SECRET: "c".repeat(32),
  OPERATOR_LAUNCH_RETURN_URL: "https://player.example.com/return",
  OPERATOR_LAUNCH_URL: "https://operator.example.com/launch",
  OPERATOR_AUDIT_ADMIN_ID: "3f776887-af78-4c41-841a-95f1304e248d",
};

describe("operator bridge environment", () => {
  it("is disabled and unconfigured by default", () => {
    const env = loadEnv(operatorEnvSchema, base);
    expect(operatorBridgeEnabled(env)).toBe(false);
    expect(env.OPERATOR_LAUNCH_TTL_SECONDS).toBe(60);
    expect(env.OPERATOR_CALLBACK_MAX_ATTEMPTS).toBe(5);
    expect(env.OPERATOR_CALLBACK_BACKOFF_MS).toBe(1000);
  });

  it("accepts a complete configuration", () => {
    const env = loadEnv(operatorEnvSchema, full);
    expect(operatorBridgeEnabled(env)).toBe(true);
    expect(env.OPERATOR_CALLBACK_MAX_ATTEMPTS).toBe(5);
  });

  it("fails closed on partial configuration", () => {
    const { OPERATOR_CALLBACK_SECRET: _omitted, ...partial } = full;
    void _omitted;
    expect(() => loadEnv(operatorEnvSchema, partial)).toThrow(/OPERATOR_CALLBACK_SECRET is required/);
  });

  it("rejects weak secrets and invalid URLs", () => {
    expect(() => loadEnv(operatorEnvSchema, { ...full, OPERATOR_LAUNCH_SECRET: "short" })).toThrow(/OPERATOR_LAUNCH_SECRET/);
    expect(() => loadEnv(operatorEnvSchema, { ...full, OPERATOR_CALLBACK_BASE_URL: "not a url" })).toThrow(/OPERATOR_CALLBACK_BASE_URL/);
  });

  it("requires a launch URL when enabled", () => {
    const { OPERATOR_LAUNCH_URL: _omitted, ...missing } = full;
    void _omitted;
    expect(() => loadEnv(operatorEnvSchema, missing)).toThrow(/OPERATOR_LAUNCH_URL is required/);
  });

  it("requires an audit admin id when enabled", () => {
    const { OPERATOR_AUDIT_ADMIN_ID: _omitted, ...missing } = full;
    void _omitted;
    expect(() => loadEnv(operatorEnvSchema, missing)).toThrow(/OPERATOR_AUDIT_ADMIN_ID is required/);
  });

  it("requires HTTPS callbacks in production", () => {
    expect(() => loadEnv(operatorEnvSchema, {
      ...full,
      NODE_ENV: "production",
      OPERATOR_CALLBACK_BASE_URL: "http://operator.example.com/settlement",
    })).toThrow(/HTTPS/);
    expect(() => loadEnv(operatorEnvSchema, {
      ...full,
      NODE_ENV: "production",
      OPERATOR_LAUNCH_URL: "http://operator.example.com/launch",
    })).toThrow(/HTTPS/);
  });

  it("bounds retry policy", () => {
    expect(() => loadEnv(operatorEnvSchema, { ...base, OPERATOR_CALLBACK_MAX_ATTEMPTS: "0" })).toThrow(/OPERATOR_CALLBACK_MAX_ATTEMPTS/);
    expect(() => loadEnv(operatorEnvSchema, { ...base, OPERATOR_LAUNCH_TTL_SECONDS: "0" })).toThrow(/OPERATOR_LAUNCH_TTL_SECONDS/);
  });
});
