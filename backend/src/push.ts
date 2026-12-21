import { createHash, randomUUID } from "node:crypto";
import type { CrashDatabase } from "./db.js";
import { getFirebaseMessaging } from "./firebase.js";
import type { OperatorId, PlayerId } from "./types.js";

/* ========================================================================
   Push notifications (FCM) for the Android app.

   Two categories only:
     - app_updates       (new app versions)
     - account_security  (security / account status alerts)

   Every message body comes from a fixed server-side template. Callers pass a
   template key, never free text, so notifications can never leak passwords,
   codes, emails, player ids or other personal data.

   Delivery is durable: each eligible device gets an outbox row with a unique
   dedupe key, transient FCM failures retry with exponential backoff, and
   invalid tokens are removed from device_tokens. Error logs contain the
   outbox id, category, template, attempt and error code — never the token.
   ======================================================================== */

export const PUSH_CATEGORIES = ["app_updates", "account_security"] as const;
export type PushCategory = (typeof PUSH_CATEGORIES)[number];

export function isPushCategory(value: unknown): value is PushCategory {
  return value === "app_updates" || value === "account_security";
}

/** Android notification channel ids. Must match the app's channel setup. */
export const ANDROID_CHANNEL_IDS: Record<PushCategory, string> = {
  app_updates: "app_updates",
  account_security: "account_security",
};

export type PushRoute = "app_update" | "account_security";

export interface PushTemplateDefinition {
  key: string;
  category: PushCategory;
  title: string;
  body: string;
  route: PushRoute;
  priority: "normal" | "high";
}

/**
 * Fixed, PII-free templates. Do not add user-controlled strings here.
 * Add new templates only with generic text and a matching category.
 */
export const PUSH_TEMPLATES: Readonly<Record<string, PushTemplateDefinition>> = Object.freeze({
  app_update_available: Object.freeze({
    key: "app_update_available",
    category: "app_updates",
    title: "App update available",
    body: "A new version of the app is available.",
    route: "app_update",
    priority: "normal",
  }),
  security_account_blocked: Object.freeze({
    key: "security_account_blocked",
    category: "account_security",
    title: "Account blocked",
    body: "Your account was blocked by the operator.",
    route: "account_security",
    priority: "high",
  }),
  security_account_unblocked: Object.freeze({
    key: "security_account_unblocked",
    category: "account_security",
    title: "Account unblocked",
    body: "Your account is active again.",
    route: "account_security",
    priority: "high",
  }),
  security_self_excluded: Object.freeze({
    key: "security_self_excluded",
    category: "account_security",
    title: "Self-exclusion active",
    body: "Self-exclusion is active on your account. Betting is disabled.",
    route: "account_security",
    priority: "high",
  }),
  security_limits_changed: Object.freeze({
    key: "security_limits_changed",
    category: "account_security",
    title: "Account settings updated",
    body: "Your responsible-gaming limits were updated.",
    route: "account_security",
    priority: "high",
  }),
  security_new_signin: Object.freeze({
    key: "security_new_signin",
    category: "account_security",
    title: "New sign-in",
    body: "A new sign-in to your account was detected.",
    route: "account_security",
    priority: "high",
  }),
});

export function getPushTemplate(key: string): PushTemplateDefinition | undefined {
  return PUSH_TEMPLATES[key];
}

/**
 * Map an existing in-app notification to a push template. Anything not in
 * the two allowed categories returns null and stays in-app only.
 */
export function templateForNotification(input: {
  type: string;
  data?: Record<string, unknown>;
}): string | null {
  if (input.type === "limits") return "security_limits_changed";
  if (input.type === "app_updates") return "app_update_available";
  if (input.type === "account_security") {
    const explicit = input.data?.template;
    if (typeof explicit === "string") {
      const tpl = PUSH_TEMPLATES[explicit];
      if (tpl && tpl.category === "account_security") return tpl.key;
    }
    return null;
  }
  if (input.type === "account_status") {
    const status = String(input.data?.status ?? "");
    if (status === "blocked") return "security_account_blocked";
    if (status === "self_excluded") return "security_self_excluded";
    if (status === "active") return "security_account_unblocked";
  }
  return null;
}

/* ---------- FCM message shape / sender ---------- */

export interface FcmPushMessage {
  token: string;
  notification: { title: string; body: string };
  data: Record<string, string>;
  android: {
    priority: "normal" | "high";
    notification: {
      channelId: string;
      tag: string;
      sound?: string;
    };
  };
}

export interface PushSender {
  send(message: FcmPushMessage): Promise<string>;
}

const defaultSender: PushSender = {
  async send(message: FcmPushMessage): Promise<string> {
    const messaging = await getFirebaseMessaging();
    return messaging.send(message);
  },
};

/* ---------- Failure classification ---------- */

const INVALID_TOKEN_CODES = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
  "messaging/invalid-recipient",
]);

const RETRYABLE_CODES = new Set([
  "messaging/server-unavailable",
  "messaging/internal-error",
  "messaging/unknown-error",
  "messaging/quota-exceeded",
  "messaging/message-rate-exceeded",
  "messaging/device-message-rate-exceeded",
  "messaging/topics-message-rate-exceeded",
]);

const NETWORK_CODES = new Set([
  "econnreset",
  "etimedout",
  "enotfound",
  "eai_again",
  "econnrefused",
  "econnaborted",
  "epipe",
  "ehostunreach",
  "enetunreach",
]);

/** Extract a log-safe error code; never returns messages that might carry tokens. */
export function classifyFcmError(err: unknown): string {
  const e = err as any;
  const candidates = [e?.code, e?.errorInfo?.code, e?.error?.code];
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    if (raw.startsWith("messaging/") && /^[A-Za-z0-9_./:-]{1,80}$/.test(raw)) return raw;
    const lower = raw.toLowerCase();
    if (NETWORK_CODES.has(lower)) return `network/${lower}`;
    if (lower.startsWith("network")) return "network";
    if (raw === "app/network-error" || raw === "app/network-timeout") return "network";
    if (/^(auth|app)\/[a-z0-9-]+$/.test(raw)) return raw.slice(0, 80);
  }
  if (typeof e?.message === "string" && /network|timeout|socket hang up|econn/i.test(e.message)) {
    return "network";
  }
  return "unknown";
}

function isInvalidTokenError(err: unknown, code: string): boolean {
  if (INVALID_TOKEN_CODES.has(code)) return true;
  // firebase-admin occasionally reports a malformed/deleted token as
  // messaging/invalid-argument; only treat it as a dead token when the
  // underlying message says so (never logged).
  if (code === "messaging/invalid-argument") {
    const message = String((err as any)?.message ?? "").toLowerCase();
    if (message.includes("registration token") || message.includes("registration-token")) return true;
  }
  return false;
}

function isRetryable(code: string): boolean {
  return (
    RETRYABLE_CODES.has(code) ||
    code === "network" ||
    code.startsWith("network/") ||
    code === "unknown"
  );
}

/* ---------- Push service ---------- */

export interface EnqueuePushInput {
  /** Required for account_security; optional for app_updates broadcasts. */
  operatorId?: string;
  /** Target player. Required for security alerts; optional for update broadcasts. */
  playerId?: string;
  template: string;
  /**
   * Idempotency key for the event (e.g. a notification id, audit id, or app
   * version). The same eventKey never enqueues a second message for a token.
   */
  eventKey: string;
}

export interface EnqueuePushResult {
  template: string;
  category: PushCategory;
  enqueued: number;
  skipped: number;
}

export interface PushServiceOptions {
  sender?: PushSender;
  now?: () => number;
  random?: () => number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  maxAttempts?: number;
  intervalMs?: number;
  logger?: Pick<Console, "error" | "warn">;
  enabled?: boolean;
}

function envPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export class PushService {
  private readonly db: CrashDatabase;
  private readonly sender: PushSender;
  private readonly now: () => number;
  private readonly random: () => number;
  readonly retryBaseMs: number;
  readonly retryMaxMs: number;
  readonly maxAttempts: number;
  readonly intervalMs: number;
  private readonly logger: Pick<Console, "error" | "warn">;
  readonly enabled: boolean;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;

  constructor(db: CrashDatabase, options: PushServiceOptions = {}) {
    this.db = db;
    this.sender = options.sender ?? defaultSender;
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? Math.random;
    this.retryBaseMs = options.retryBaseMs ?? envPositiveInt("PUSH_RETRY_BASE_MS", 30_000);
    this.retryMaxMs = options.retryMaxMs ?? envPositiveInt("PUSH_RETRY_MAX_MS", 60 * 60_000);
    this.maxAttempts = options.maxAttempts ?? envPositiveInt("PUSH_MAX_ATTEMPTS", 6);
    this.intervalMs = options.intervalMs ?? envPositiveInt("PUSH_WORKER_INTERVAL_MS", 5_000);
    this.logger = options.logger ?? console;
    this.enabled =
      options.enabled ??
      (options.sender ? true : Boolean(process.env.FIREBASE_PROJECT_ID));
  }

  /** Whether a Firebase project is configured for delivery. */
  get configured(): boolean {
    return this.enabled;
  }

  static fromEnv(db: CrashDatabase): PushService {
    return new PushService(db);
  }

  start(): void {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => {
      void this.flush().catch(() => undefined);
    }, this.intervalMs);
    this.timer.unref?.();
    void this.flush().catch(() => undefined);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  outboxCounts(): Record<string, number> {
    return this.db.countPushOutboxByStatus();
  }

  /**
   * Enqueue a fixed-template push for every eligible device of the target
   * player (or all devices for app_updates broadcasts).
   */
  enqueueTemplate(input: EnqueuePushInput): EnqueuePushResult {
    const template = PUSH_TEMPLATES[input.template];
    if (!template) throw new Error("unknown push template");
    if (!input.eventKey || typeof input.eventKey !== "string") {
      throw new Error("eventKey is required");
    }

    if (!this.enabled) {
      return { template: template.key, category: template.category, enqueued: 0, skipped: 0 };
    }

    let tokens: any[];
    if (input.playerId) {
      const operatorId = input.operatorId ?? "op_default";
      tokens = this.db.listDeviceTokens(operatorId as OperatorId, input.playerId as PlayerId);
    } else if (template.category === "app_updates") {
      tokens = this.db.listAllDeviceTokens();
    } else {
      throw new Error("playerId is required for account security alerts");
    }

    const now = this.now();
    const iso = new Date(now).toISOString();
    let enqueued = 0;
    let skipped = 0;

    for (const row of tokens) {
      const enabledForCategory =
        template.category === "app_updates"
          ? Boolean(row.app_updates)
          : Boolean(row.account_security);
      if (!enabledForCategory) {
        skipped++;
        continue;
      }
      const dedupeKey = createHash("sha256")
        .update(
          [
            template.category,
            template.key,
            row.operator_id,
            row.player_id,
            row.token,
            input.eventKey,
          ].join("\n"),
        )
        .digest("hex");
      const inserted = this.db.enqueuePushOutbox({
        id: randomUUID(),
        dedupeKey,
        operatorId: row.operator_id as OperatorId,
        playerId: row.player_id as PlayerId,
        token: row.token,
        category: template.category,
        template: template.key,
        route: template.route,
        eventKey: input.eventKey.slice(0, 128),
        nextAttemptAt: now,
        now: iso,
      });
      if (inserted) enqueued++;
      else skipped++;
    }

    return { template: template.key, category: template.category, enqueued, skipped };
  }

  /** Deliver all due outbox rows. Safe to call concurrently; runs are shared. */
  flush(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.drain().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async drain(): Promise<void> {
    if (!this.enabled) return;
    // Bounded loop: each pass processes the currently due batch.
    for (let pass = 0; pass < 50; pass++) {
      const rows = this.db.listDuePushOutbox(this.now(), 50);
      if (rows.length === 0) return;
      for (const row of rows) {
        await this.deliverRow(row);
      }
    }
  }

  private buildMessage(row: any, template: PushTemplateDefinition): FcmPushMessage {
    return {
      token: row.token,
      notification: { title: template.title, body: template.body },
      data: {
        category: template.category,
        template: template.key,
        route: template.route,
        notificationId: row.dedupe_key,
        sourceId: String(row.event_key ?? "").slice(0, 128),
      },
      android: {
        priority: template.priority,
        notification: {
          channelId: ANDROID_CHANNEL_IDS[template.category],
          tag: row.dedupe_key,
          ...(template.category === "account_security" ? { sound: "default" } : {}),
        },
      },
    };
  }

  private async deliverRow(row: any): Promise<void> {
    const template = PUSH_TEMPLATES[row.template];
    if (!template || template.category !== row.category) {
      this.db.markPushOutboxDead(row.id, "invalid-template", row.attempts, this.now());
      this.log("error", "push dropped: invalid template", {
        outboxId: row.id,
        category: row.category,
        template: row.template,
        attempt: row.attempts,
        errorCode: "invalid-template",
      });
      return;
    }

    try {
      await this.sender.send(this.buildMessage(row, template));
      this.db.markPushOutboxSent(row.id, this.now());
    } catch (err) {
      this.handleFailure(row, template, err);
    }
  }

  private handleFailure(row: any, template: PushTemplateDefinition, err: unknown): void {
    const code = classifyFcmError(err);
    const now = this.now();
    const attempts = Number(row.attempts ?? 0) + 1;

    if (isInvalidTokenError(err, code)) {
      // Deleting the token also cancels its remaining pending outbox rows.
      this.db.deleteDeviceToken(row.token);
      this.log("warn", "push token invalid; removed device", {
        outboxId: row.id,
        category: template.category,
        template: template.key,
        attempt: attempts,
        errorCode: code,
      });
      return;
    }

    if (isRetryable(code) && attempts < this.maxAttempts) {
      const delay = this.computeBackoffMs(attempts);
      const nextAttemptAt = now + delay;
      this.db.markPushOutboxRetry(row.id, attempts, nextAttemptAt, code, now);
      this.log("warn", "push retry scheduled", {
        outboxId: row.id,
        category: template.category,
        template: template.key,
        attempt: attempts,
        nextAttemptAt,
        errorCode: code,
      });
      return;
    }

    this.db.markPushOutboxDead(row.id, code, attempts, now);
    this.log("error", "push delivery failed permanently", {
      outboxId: row.id,
      category: template.category,
      template: template.key,
      attempt: attempts,
      errorCode: code,
    });
  }

  /** Exponential backoff with bounded jitter. */
  computeBackoffMs(attempt: number): number {
    const exponent = Math.max(0, attempt - 1);
    const base = Math.min(this.retryMaxMs, this.retryBaseMs * 2 ** exponent);
    const jitter = base * 0.1 * (this.random() * 2 - 1);
    return Math.max(1_000, Math.round(base + jitter));
  }

  private log(
    level: "warn" | "error",
    message: string,
    fields: Record<string, string | number | null>,
  ): void {
    try {
      this.logger[level](`[push] ${message}`, fields);
    } catch {
      /* logging must never break delivery */
    }
  }
}
