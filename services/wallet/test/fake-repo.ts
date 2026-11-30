import type { WalletRepository, WalletRow, WalletTxRow } from "../src/repo.js";
import { encodeTransactionCursor, parseTransactionCursor } from "../src/repo.js";
import { toMoney } from "@gp/shared-types";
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
      erasedAt: null,
      createdAt: now(),
      updatedAt: now(),
    };
    this.wallets.push(row);
    return row;
  }

  async findWalletByUser(userId: string): Promise<WalletRow | null> {
    return this.wallets.find((w) => w.userId === userId) ?? null;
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
      referenceType: "bet",
      referenceId: null,
      idempotencyKey,
      createdAt: new Date().toISOString(),
    });
  }

  async getTransactionByIdempotencyKey(key: string): Promise<WalletTxRow | null> {
    return this.txs.find((t) => t.idempotencyKey === key) ?? null;
  }

  async listTransactions(
    userId: string,
    opts: { cursor?: string; limit: number; type?: string },
  ): Promise<{ items: WalletTxRow[]; nextCursor: string | null }> {
    const wallet = this.wallets.find((w) => w.userId === userId);
    if (!wallet) return { items: [], nextCursor: null };
    const cursor = opts.cursor ? parseTransactionCursor(opts.cursor) : null;
    let txs = this.txs.filter((t) => t.walletId === wallet.id && (opts.type ? t.type === opts.type : true));
    // Mirrors ORDER BY created_at DESC, id DESC and its row-value comparison.
    txs.sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
    );
    if (cursor) {
      let createdAt = cursor.createdAt;
      if (!createdAt) {
        createdAt = this.txs.find((t) => t.id === cursor.id && t.walletId === wallet.id)?.createdAt;
        if (!createdAt) return { items: [], nextCursor: null };
      }
      const key = `${createdAt}|${cursor.id}`;
      txs = txs.filter((t) => `${t.createdAt}|${t.id}` < key);
    }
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

  async eraseWallet(userId: string): Promise<{ erased: boolean; alreadyErased: boolean }> {
    const wallet = this.wallets.find((w) => w.userId === userId);
    if (!wallet) return { erased: false, alreadyErased: false };
    if (wallet.erasedAt) return { erased: true, alreadyErased: true };
    wallet.erasedAt = now();
    wallet.updatedAt = wallet.erasedAt;
    return { erased: true, alreadyErased: false };
  }
}