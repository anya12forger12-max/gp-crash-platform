import type { Money } from "@gp/shared-types";
import { walletDebitSchema, walletCreditSchema } from "@gp/shared-types";

export interface WalletMoveResult {
  ok: boolean;
  balance: Money | null;
  code?: string;
  message?: string;
  /** Wallet says this response replays an already committed movement. */
  replayed?: boolean;
  /** Wallet says this call created a new movement. */
  created?: boolean;
}

export interface WalletClient {
  debit(input: { userId: string; amount: Money; type: "bet" | "withdrawal"; idempotencyKey: string }): Promise<WalletMoveResult>;
  credit(input: {
    userId: string;
    amount: Money;
    type: "payout" | "bet_refund";
    idempotencyKey: string;
  }): Promise<WalletMoveResult>;
  /** Read-only balance for reference API snapshots; never mutates the ledger. */
  balance(userId: string): Promise<{ amount: Money; currency: string } | null>;
}

export class HttpWalletClient implements WalletClient {
  private readonly baseUrl: string;
  private readonly serviceToken: string;

  constructor(baseUrl: string, serviceToken: string) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.serviceToken = serviceToken;
  }

  private async post(path: string, body: unknown): Promise<{ status: number; data: unknown }> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-service-token": this.serviceToken },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as unknown;
    return { status: res.status, data };
  }

  async debit(input: { userId: string; amount: Money; type: "bet" | "withdrawal"; idempotencyKey: string }): Promise<WalletMoveResult> {
    const parsed = walletDebitSchema.safeParse({
      userId: input.userId,
      amount: input.amount,
      type: input.type,
      referenceType: "bet",
      referenceId: input.idempotencyKey.split(":")[1] ?? null,
      idempotencyKey: input.idempotencyKey,
    });
    if (!parsed.success) return { ok: false, balance: null, code: "VALIDATION_ERROR", message: "invalid wallet debit input" };

    const { status, data } = await this.post("/internal/wallet/debit", parsed.data);
    const body = (data ?? {}) as {
      success?: boolean;
      data?: { balance?: string; entry?: { id: string } };
      error?: { code?: string; message?: string };
    };
    if (status === 200 && body.success && body.data) {
      return { ok: true, balance: body.data.balance ?? null };
    }
    return { ok: false, balance: null, code: body.error?.code, message: body.error?.message };
  }

  async credit(input: {
    userId: string;
    amount: Money;
    type: "payout" | "bet_refund";
    idempotencyKey: string;
  }): Promise<WalletMoveResult> {
    const parsed = walletCreditSchema.safeParse({
      userId: input.userId,
      amount: input.amount,
      type: input.type,
      referenceType: "bet",
      referenceId: input.idempotencyKey.split(":")[1] ?? null,
      idempotencyKey: input.idempotencyKey,
    });
    if (!parsed.success) return { ok: false, balance: null, code: "VALIDATION_ERROR", message: "invalid wallet credit input" };

    const { status, data } = await this.post("/internal/wallet/credit", parsed.data);
    const body = (data ?? {}) as {
      success?: boolean;
      data?: { balance?: string; replayed?: boolean; created?: boolean };
      error?: { code?: string; message?: string };
    };
    if (status === 200 && body.success && body.data) {
      return {
        ok: true,
        balance: body.data.balance ?? null,
        replayed: body.data.replayed === true,
        created: body.data.created === true,
      };
    }
    return { ok: false, balance: null, code: body.error?.code, message: body.error?.message };
  }

  async balance(userId: string): Promise<{ amount: Money; currency: string } | null> {
    const res = await fetch(`${this.baseUrl}/internal/wallet/balances/${encodeURIComponent(userId)}`, {
      headers: { "x-service-token": this.serviceToken },
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      data?: { balance?: string; currency?: string };
    };
    if (!body.success || !body.data?.balance || !body.data.currency) return null;
    return { amount: body.data.balance, currency: body.data.currency };
  }
}