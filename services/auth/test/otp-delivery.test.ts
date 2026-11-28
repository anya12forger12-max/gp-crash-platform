import { describe, it, expect, vi } from "vitest";
import { authEnvSchema, type AuthEnv } from "../src/env.js";
import { buildOtpDelivery, otpSenderFromDelivery } from "../src/otp-delivery.js";

const base = {
  NODE_ENV: "test",
  SERVICE_TOKEN: "0123456789abcdef0123456789",
  JWT_ACCESS_SECRET: "0123456789abcdef1234567890",
  JWT_REFRESH_SECRET: "fedcba98765432101234567890",
  OTP_HMAC_SECRET: "0123456789abcdef0123456789",
};

describe("password-reset OTP delivery", () => {
  it("POSTs destination and code to the configured provider with a bearer token", async () => {
    const env: AuthEnv = authEnvSchema.parse({
      ...base,
      NODE_ENV: "production",
      DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
      OTP_HMAC_SECRET: "0123456789abcdef0123456789",
      OTP_DELIVERY_MODE: "webhook",
      OTP_DELIVERY_URL: "https://notifications.internal/v1/otp",
      OTP_DELIVERY_TOKEN: "0123456789abcdef0123456789",
    });
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(null, { status: 202 });
    }) as unknown as typeof fetch;

    await otpSenderFromDelivery(buildOtpDelivery(env, fetchImpl))("user-1", "123456", "player@example.com");

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://notifications.internal/v1/otp");
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.headers).toEqual({
      "content-type": "application/json",
      authorization: "Bearer 0123456789abcdef0123456789",
    });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ destination: "player@example.com", code: "123456" });
  });

  it("rejects a provider failure without retrying or leaking the code in the error", async () => {
    const env: AuthEnv = authEnvSchema.parse({
      ...base,
      NODE_ENV: "production",
      DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
      OTP_HMAC_SECRET: "0123456789abcdef0123456789",
      OTP_DELIVERY_MODE: "webhook",
      OTP_DELIVERY_URL: "https://notifications.internal/v1/otp",
    });
    const fetchImpl = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch;
    await expect(
      otpSenderFromDelivery(buildOtpDelivery(env, fetchImpl))("user-1", "123456", "player@example.com"),
    ).rejects.toThrow("otp delivery rejected (status 503)");
  });

  it("prints the code locally but refuses console delivery in production", () => {
    const dev: AuthEnv = authEnvSchema.parse(base);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    void otpSenderFromDelivery(buildOtpDelivery(dev))("user-1", "123456", "player@example.com");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("123456"));
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining("player@example.com"));
    log.mockRestore();

    expect(() => authEnvSchema.parse({
      ...base,
      NODE_ENV: "production",
      DATABASE_URL: "postgres://gp:gp@localhost:5432/gp",
      OTP_HMAC_SECRET: "0123456789abcdef0123456789",
      OTP_DELIVERY_MODE: "console",
    })).toThrow(/OTP_DELIVERY_URL/);
  });
});
