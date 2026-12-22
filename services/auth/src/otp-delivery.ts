import type { AuthEnv } from "./env.js";

export interface OtpDeliveryInput {
  /** Internal user id: usable in operational metrics without exposing PII. */
  userId: string;
  /** Where the code is sent (canonical email or phone). Never logged. */
  destination: string;
  code: string;
}

export type OtpDeliveryAdapter = (input: OtpDeliveryInput) => Promise<void>;

/**
 * The service boundary the spec calls `sendOtp(destination, code)`. The userId
 * is carried only so the local console adapter can identify which test user a
 * code belongs to; the transport receives destination + code, nothing else.
 */
export type OtpSender = (userId: string, code: string, destination: string) => Promise<void>;

export function otpSenderFromDelivery(delivery: OtpDeliveryAdapter): OtpSender {
  return (userId, code, destination) => delivery({ userId, code, destination });
}

/**
 * Production delivery is an HTTP hand-off to the notification provider named
 * by OTP_DELIVERY_URL. No mail/SMS credentials belong in this service: the
 * provider owns the transport, and the bearer token here authenticates only
 * this hand-off. `console` is a local-development adapter that prints the code
 * to stdout; it is rejected by the env schema outside development/test/staging.
 */
export function buildOtpDelivery(env: AuthEnv, fetchImpl: typeof fetch = fetch): OtpDeliveryAdapter {
  if (env.NODE_ENV === "production" && env.OTP_DELIVERY_MODE !== "webhook") {
    throw new Error("production requires OTP_DELIVERY_MODE=webhook");
  }
  if (env.OTP_DELIVERY_MODE === "webhook" && !env.OTP_DELIVERY_URL) {
    throw new Error("OTP_DELIVERY_URL is required when OTP_DELIVERY_MODE=webhook");
  }

  if (env.OTP_DELIVERY_MODE === "webhook") {
    const url = env.OTP_DELIVERY_URL!;
    return async ({ destination, code }) => {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (env.OTP_DELIVERY_TOKEN) headers.authorization = `Bearer ${env.OTP_DELIVERY_TOKEN}`;
      const res = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ destination, code }),
        signal: AbortSignal.timeout(5000),
      });
      // Do not include the URL, token, destination or code in an error: it
      // would leak both the secret and PII through the service logs.
      if (!res.ok) throw new Error(`otp delivery rejected (status ${res.status})`);
    };
  }

  return async ({ userId, code }) => {
    // Deliberately console, not the structured logger: production must never
    // have a path that writes an OTP into a log sink.
    console.log(`[auth][dev] password-reset OTP for ${userId}: ${code}`);
  };
}
