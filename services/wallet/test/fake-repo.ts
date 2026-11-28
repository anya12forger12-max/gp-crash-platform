import {
  decodeTransactionCursor,
  encodeTransactionCursor,
  type WalletRepository,
  type WalletRow,
  type WalletTxRow,
  type WalletMovementInput,
  type WalletMovementResult,
} from "../src/repo.js";
import type { Money } from "@gp/shared-types";
import { toMoney, toDecimal } from "@gp/shared-types";
import type Decimal from "decimal.js";

const now = () => new Date().toISOString();
let seq = 0;
const nextId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

export class FakeWalletRepository implements WalletRepository {
  wallets: WalletRow[] = [];
  txs: WalletTxRow[] = [];

  async createWallet(userId: string): Promise<WalletRow> {
    const existing = this.wallets.find((w) => w.userId === userId);
    if (existing) return existing;
    const row: WalletRow = {
      id: nextId(),
      userId,
      balance: toMoney(0),
      currency: "INR",
      version: 0,
      createdAt: now(),
      updatedAt: now(),
    };
    this.wallets.push(row);
    return row;
  }

  async findWalletByUser(userId: string): Promise<WalletRow | null> {
    return this.wallets.find((w) => w.userId === userId) ?? null;
  }

  closedUserIds = new Set<string>();

  async closeWallet(userId: string): Promise<boolean> {
    const wallet = await this.findWalletByUser(userId);
    if (!wallet) return false;
    this.closedUserIds.add(userId);
    return true;
  }

  async isWalletClosed(userId: string): Promise<boolean> {
    return this.closedUserIds.has(userId);
  }

  /**
   * Written by the ledger stand-in, because the real `postMovement` writes the
   * transaction row inside the same transaction as the journal. A stand-in that
   * tracked only its own balance would be unfaithful in the exact place it
   * matters: the service reads the transaction row back to answer with, and
   * refuses if it is missing.
   */
  async recordMovementRow(
    userId: string, type: string, signed: Decimal, balanceAfter: Decimal, idempotencyKey: string,
    referenceType = "bet", referenceId: string | null = null,
  ): Promise<void> {
    const wallet = this.wallets.find((w) => w.userId === userId);
    if (!wallet) throw new Error(`no wallet for ${userId}`);
    wallet.balance = toMoney(balanceAfter);
    this.txs.push({
      id: `tx-${this.txs.length + 1}`,
      walletId: wallet.id,
      type: type as WalletTxRow["type"],
      amount: toMoney(signed),
      balanceAfter: toMoney(balanceAfter),
      referenceType,
      referenceId,
      idempotencyKey,
      createdAt: new Date().toISOString(),
    });
  }

  async getTransactionByIdempotencyKey(key: string): Promise<WalletTxRow | null> {
    return this.txs.find((t) => t.idempotencyKey === key) ?? null;
  }

  async findUserByWalletId(walletId: string): Promise<string | null> {
    return this.wallets.find((w) => w.id === walletId)?.userId ?? null;
  }

  async applyMovement(input: WalletMovementInput, signed: Money): Promise<WalletMovementResult> {
    const dup = this.txs.find((t) => t.idempotencyKey === input.idempotencyKey);
    if (dup) {
      const wallet = this.wallets.find((w) => w.userId === input.userId);
      if (!wallet) return { ok: false, code: "NO_WALLET", message: "wallet not found" };
      if (dup.walletId !== wallet.id) {
        return { ok: false, code: "IDEMPOTENCY_CONFLICT", message: "idempotency key already used for a different user" };
      }
      return { ok: true, entry: dup, wallet };
    }
    const wallet = this.wallets.find((w) => w.userId === input.userId);
    if (!wallet) return { ok: false, code: "NO_WALLET", message: "wallet not found" };
    const balance = toDecimal(wallet.balance);
    const next = balance.plus(toDecimal(signed));
    if (next.lt(0)) return { ok: false, code: "INSUFFICIENT_FUNDS", message: "balance too low" };
    wallet.balance = toMoney(next);
    wallet.version += 1;
    wallet.updatedAt = now();
    const entry: WalletTxRow = {
      id: nextId(),
      walletId: wallet.id,
      type: input.type,
      amount: toMoney(signed),
      balanceAfter: wallet.balance,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      idempotencyKey: input.idempotencyKey,
      createdAt: now(),
    };
    this.txs.push(entry);
    return { ok: true, entry, wallet };
  }

  async listTransactions(
    userId: string,
    opts: { cursor?: string; limit: number; type?: string },
  ): Promise<{ items: WalletTxRow[]; nextCursor: string | null }> {
    const wallet = this.wallets.find((w) => w.userId === userId);
    if (!wallet) return { items: [], nextCursor: null };
    const decoded = opts.cursor ? decodeTransactionCursor(opts.cursor) : null;
    if (opts.cursor && !decoded) return { items: [], nextCursor: null };
    const txs = this.txs
      .filter((t) => t.walletId === wallet.id && (!opts.type || t.type === opts.type))
      .filter((t) =>
        !decoded ||
        t.createdAt < decoded.createdAt ||
        (t.createdAt === decoded.createdAt && t.id < decoded.id),
      )
      // matches the SQL `ORDER BY created_at DESC, id DESC`
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const items = txs.slice(0, opts.limit);
    const last = items[items.length - 1];
    return {
      items,
      nextCursor: txs.length > opts.limit && last ? encodeTransactionCursor(last) : null,
    };
  }

  async findEntryByKey(idempotencyKey: string): Promise<WalletTxRow | null> {
    return this.txs.find((t) => t.idempotencyKey === idempotencyKey) ?? null;
  }
}