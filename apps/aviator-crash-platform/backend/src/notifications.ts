import { createHmac, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import Decimal from "decimal.js";
import { CrashDatabase } from "./db.js";
import { templateForNotification, type PushService } from "./push.js";

/* ========================================================================
   Notifications.

   One service fans a player notification out to every channel:
     - in-app: a `notification` frame is emitted for the WS layer to route
     - web push: VAPID subscription delivery (only when keys are configured)
     - Android: FCM through PushService, restricted to two categories
       (app_updates / account_security) and fixed, PII-free templates
     - operator alerts: persisted, logged and POSTed to a signed webhook

   Every delivery is best-effort: the game loop never waits on a push and a
   failing channel never breaks a round or a wallet movement.
   ======================================================================== */

export type AlertSeverity = "info" | "warn" | "critical";

export interface PlayerNotificationInput {
  operatorId: string;
  playerId: string;
  type: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

export interface PlayerNotification extends PlayerNotificationInput {
  id: string;
  createdAt: string;
}

export interface NotificationServiceOptions {
  vapidPublicKey?: string;
  vapidPrivateKey?: string;
  vapidSubject?: string;
  alertWebhookUrl?: string;
  alertWebhookSecret?: string;
  bigWinThreshold?: string;
  fetchImpl?: typeof fetch;
  /** Override the web-push module (tests, alternative transports). */
  webpushFactory?: () => Promise<any>;
  /** Native push (FCM) delivery for the two allowed categories. */
  push?: PushService;
}

/** In-app notification types that may also be delivered over web push. */
const WEB_PUSH_TYPES = new Set(["account_status", "limits", "app_updates", "account_security"]);

export class NotificationService extends EventEmitter {
  private readonly db: CrashDatabase;
  private readonly push?: PushService;
  private readonly vapidPublicKey?: string;
  private readonly vapidPrivateKey?: string;
  private readonly vapidSubject: string;
  private readonly alertWebhookUrl?: string;
  private readonly alertWebhookSecret?: string;
  private readonly bigWinThreshold: Decimal;
  private readonly fetchImpl: typeof fetch;
  private readonly webpushFactory?: () => Promise<any>;
  private webpush: any = null;
  private readonly inflight = new Set<Promise<unknown>>();

  constructor(db: CrashDatabase, options: NotificationServiceOptions = {}) {
    super();
    this.db = db;
    this.push = options.push;
    this.vapidPublicKey = options.vapidPublicKey || undefined;
    this.vapidPrivateKey = options.vapidPrivateKey || undefined;
    this.vapidSubject = options.vapidSubject || "mailto:ops@localhost";
    this.alertWebhookUrl = options.alertWebhookUrl || undefined;
    this.alertWebhookSecret = options.alertWebhookSecret || undefined;
    this.bigWinThreshold = new Decimal(options.bigWinThreshold || "10000");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.webpushFactory = options.webpushFactory;
  }

  static fromEnv(db: CrashDatabase, push?: PushService): NotificationService {
    return new NotificationService(db, {
      vapidPublicKey: process.env.VAPID_PUBLIC_KEY,
      vapidPrivateKey: process.env.VAPID_PRIVATE_KEY,
      vapidSubject: process.env.VAPID_SUBJECT,
      alertWebhookUrl: process.env.OPERATOR_ALERT_WEBHOOK_URL,
      alertWebhookSecret: process.env.OPERATOR_ALERT_WEBHOOK_SECRET || process.env.OPERATOR_WEBHOOK_SECRET,
      bigWinThreshold: process.env.BIG_WIN_ALERT_THRESHOLD,
      push,
    });
  }

  get vapidKey(): string | null {
    return this.vapidPublicKey ?? null;
  }

  /** Await pending push deliveries (tests / graceful shutdown). */
  async flush(): Promise<void> {
    while (this.inflight.size > 0) {
      await Promise.allSettled([...this.inflight]);
    }
  }

  private track(promise: Promise<unknown>): void {
    const guarded: Promise<unknown> = promise
      .catch((err) => console.error("notification delivery failed:", err))
      .finally(() => this.inflight.delete(guarded));
    this.inflight.add(guarded);
  }

  /* ---------- Player notifications ---------- */

  notifyPlayer(input: PlayerNotificationInput): PlayerNotification {
    const notification: PlayerNotification = {
      ...input,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.db.insertNotification({
      id: notification.id,
      operatorId: input.operatorId as any,
      playerId: input.playerId as any,
      type: input.type,
      title: input.title,
      body: input.body,
      data: input.data ? JSON.stringify(input.data) : undefined,
      createdAt: notification.createdAt,
    });
    this.emit("player", {
      operatorId: input.operatorId,
      playerId: input.playerId,
      frame: {
        t: "notification",
        id: notification.id,
        kind: input.type,
        title: input.title,
        body: input.body,
        data: input.data,
        time: Date.parse(notification.createdAt) || Date.now(),
      },
    });
    // Native push is restricted to the two allowed categories and fixed
    // server-side templates; everything else stays in-app only.
    const pushTemplate = this.push ? templateForNotification(input) : null;
    if (this.push && pushTemplate) {
      try {
        this.push.enqueueTemplate({
          operatorId: input.operatorId,
          playerId: input.playerId,
          template: pushTemplate,
          eventKey: notification.id,
        });
      } catch {
        console.warn("[push] enqueue failed");
      }
    }
    if (WEB_PUSH_TYPES.has(input.type)) {
      this.track(this.deliverWebPush(input));
    }
    return notification;
  }

  /** Recent notifications in WS frame shape (used by the snapshot). */
  listForPlayer(operatorId: string, playerId: string, limit = 20): any[] {
    return this.db
      .listNotifications(operatorId as any, playerId as any, limit)
      .map((row) => ({
        id: row.id,
        kind: row.type,
        title: row.title,
        body: row.body,
        data: row.data ? this.safeJson(row.data) : undefined,
        read: Boolean(row.read_at),
        time: Date.parse(row.created_at) || Date.now(),
      }));
  }

  unreadForPlayer(operatorId: string, playerId: string): number {
    return this.db.countUnreadNotifications(operatorId as any, playerId as any);
  }

  markRead(operatorId: string, playerId: string, ids?: string[]): number {
    return this.db.markNotificationsRead(operatorId as any, playerId as any, ids);
  }

  private safeJson(raw: string): unknown {
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  }

  /* ---------- Game event hooks ---------- */

  /**
   * Turn an engine frame into notifications. Only notable events are
   * mirrored; routine tick/feed traffic stays on the socket only.
   */
  handleEngineFrame(event: string, frame: any): void {
    const operatorId = frame?._operatorId as string | undefined;
    const playerId = frame?._playerId as string | undefined;
    if (!operatorId || !playerId) return;

    if (event === "cashout:accepted") {
      const payout = String(frame.payout ?? "0");
      const player = this.db.getPlayer(operatorId as any, playerId as any);
      const currency = player?.currency ?? "INR";
      this.notifyPlayer({
        operatorId,
        playerId,
        type: "win",
        title: `Cashed out at ${frame.mult}x`,
        body: `+${payout} ${currency}`,
        data: { betId: frame.betId, mult: frame.mult, payout },
      });
      let payoutDec: Decimal;
      try {
        payoutDec = new Decimal(payout);
      } catch {
        payoutDec = new Decimal(0);
      }
      if (payoutDec.gte(this.bigWinThreshold)) {
        this.alertOperator(
          "big_win",
          `Big win: ${payout} ${currency} at ${frame.mult}x`,
          { playerId, betId: frame.betId, mult: frame.mult, payout },
          "info",
        );
      }
    } else if (event === "auto:stopped") {
      this.notifyPlayer({
        operatorId,
        playerId,
        type: "auto_stopped",
        title: "Auto-bet stopped",
        body: `Reason: ${String(frame.reason ?? "unknown").replace(/_/g, " ")}`,
        data: { panel: frame.panel, reason: frame.reason },
      });
    }
  }

  /* ---------- Operator alerts ---------- */

  alertOperator(
    type: string,
    message: string,
    details?: Record<string, unknown>,
    severity: AlertSeverity = "warn",
  ): void {
    const id = randomUUID();
    this.db.insertAdminAlert({
      id,
      type,
      severity,
      message,
      details: details ? JSON.stringify(details) : undefined,
    });
    const log = severity === "info" ? console.info : console.warn;
    log(`[operator-alert:${severity}] ${type}: ${message}`);
    if (this.alertWebhookUrl) {
      this.track(
        this.postAlertWebhook({ id, type, severity, message, details: details ?? {}, at: new Date().toISOString() }),
      );
    }
  }

  private async postAlertWebhook(payload: Record<string, unknown>): Promise<void> {
    if (!this.alertWebhookUrl) return;
    const body = JSON.stringify(payload);
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.alertWebhookSecret) {
      const timestamp = Date.now();
      headers["x-timestamp"] = String(timestamp);
      headers["x-signature"] = createHmac("sha256", this.alertWebhookSecret)
        .update(`${timestamp}.${body}`)
        .digest("hex");
    }
    const res = await this.fetchImpl(this.alertWebhookUrl, { method: "POST", headers, body });
    if (!res.ok) console.warn(`operator alert webhook responded ${res.status}`);
  }

  /* ---------- Web Push ---------- */

  private async getWebPush(): Promise<any | null> {
    if (!this.vapidPublicKey || !this.vapidPrivateKey) return null;
    if (this.webpush) return this.webpush;
    const mod: any = this.webpushFactory ? await this.webpushFactory() : await import("web-push");
    const webpush = mod.default ?? mod;
    webpush.setVapidDetails(this.vapidSubject, this.vapidPublicKey, this.vapidPrivateKey);
    this.webpush = webpush;
    return webpush;
  }

  private async deliverWebPush(input: PlayerNotificationInput): Promise<void> {
    const subscriptions = this.db.listPushSubscriptions(input.operatorId as any, input.playerId as any);
    if (subscriptions.length === 0) return;
    const webpush = await this.getWebPush();
    if (!webpush) return; // web push simply disabled without VAPID keys

    const payload = JSON.stringify({
      title: input.title,
      body: input.body,
      type: input.type,
      data: input.data ?? {},
      url: "/",
    });
    for (const sub of subscriptions) {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          payload,
        );
      } catch (err: any) {
        const status = err?.statusCode;
        if (status === 404 || status === 410) {
          // Subscription is gone at the push service.
          this.db.deletePushSubscription(sub.endpoint);
        } else {
          console.warn(`web push failed (${status ?? "error"})`);
        }
      }
    }
  }
}
