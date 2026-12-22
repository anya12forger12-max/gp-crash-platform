import type { Money } from "@gp/shared-types";
import { toMoney, toDecimal } from "@gp/shared-types";
import type { WalletClient, WalletMoveResult } from "../src/wallet.js";

export interface FakeLedgerEntry {
  userId: string;
  type: string;
  amount: Money;
  idempotencyKey: string;
}

/** In-memory wallet with exact decimal math and idempotency replay, mirroring the wallet service contract. */
export class FakeWalletClient implements WalletClient {
  balances: Map<string, Money> = new Map();
  /** How many credit calls have been made, so a retry can be observed. */
  creditAttempts?: number;
  ledger: FakeLedgerEntry[] = [];

  constructor(
    initial: Record<string, string> = {},
    /** Mutable so a test can model a wallet that recovers before a payout retry. */
    readonly opts: { failCredit?: boolean; failCreditTimes?: number; failCreditCode?: string } = {},
  ) {
    for (const [userId, balance] of Object.entries(initial)) {
      this.balances.set(userId, toMoney(balance));
    }
  }

  async debit(input: { userId: string; amount: Money; type: "bet" | "withdrawal"; idempotencyKey: string }): Promise<WalletMoveResult> {
    return this.move(input.userId, input.amount, input.type, input.idempotencyKey, -1);
  }

  async credit(input: {
    userId: string;
    amount: Money;
    type: "payout" | "bet_refund";
    idempotencyKey: string;
  }): Promise<WalletMoveResult> {
    if (this.opts.failCredit) {
      return { ok: false, balance: null, code: this.opts.failCreditCode ?? "WALLET_UNAVAILABLE", message: "credit temporarily unavailable" };
    }
    // a wallet that is briefly unavailable and then recovers, which is the case a
    // single attempt turns into a ranked win that was never paid
    if (this.opts.failCreditTimes !== undefined) {
      this.creditAttempts = (this.creditAttempts ?? 0) + 1;
      if (this.creditAttempts <= this.opts.failCreditTimes) {
        return { ok: false, balance: null, code: this.opts.failCreditCode ?? "WALLET_UNAVAILABLE", message: "credit temporarily unavailable" };
      }
    }
    return this.move(input.userId, input.amount, input.type, input.idempotencyKey, 1);
  }

  async balance(userId: string): Promise<{ amount: Money; currency: string } | null> {
    return { amount: this.balances.get(userId) ?? toMoney(0), currency: "INR" };
  }

  private async move(
    userId: string,
    amount: Money,
    type: string,
    idempotencyKey: string,
    sign: 1 | -1,
  ): Promise<WalletMoveResult> {
    const existing = this.ledger.find((e) => e.idempotencyKey === idempotencyKey);
    if (existing) {
      if (existing.userId !== userId) {
        return { ok: false, balance: null, code: "IDEMPOTENCY_CONFLICT", message: "idempotency key already used" };
      }
      return { ok: true, balance: this.balances.get(userId) ?? toMoney(0) };
    }
    const current = toDecimal(this.balances.get(userId) ?? 0);
    const delta = toDecimal(amount).times(sign);
    const next = current.plus(delta);
    if (next.lt(0)) {
      return { ok: false, balance: null, code: "INSUFFICIENT_FUNDS", message: "balance too low" };
    }
    this.balances.set(userId, toMoney(next));
    this.ledger.push({ userId, type, amount: toMoney(amount), idempotencyKey });
    return { ok: true, balance: toMoney(next) };
  }
}