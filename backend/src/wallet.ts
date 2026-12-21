import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { type CrashDatabase } from "./db.js";
import {
  type Money,
  type TxId,
  type BetId,
  type PlayerId,
  type OperatorId,
  AVIATOR_ERROR_CODES,
  type AviatorError,
} from "./types.js";

/* ========================================================================
   Wallet service.

   Based on the PDFs (Database Design §4.6, Feature Backend Design §8,
   API Design §6-7). The wallet is the source of truth for money movement.

   Rules:
   - Every wallet call has a unique txId (idempotency key) stored before the call.
   - Repeated txId returns the original result — never applied twice.
   - Ledger status: pending → confirmed/failed.
   - Credits retry until confirmed (a win must never silently disappear).
   - Debit timeouts: retry with same txId; if unresolved, void and rollback.
   - Rollback of unknown debit: record as success so a late debit cannot apply.
   - Balances and idempotency live in SQLite so they survive restarts.
   ======================================================================== */

export interface WalletResult {
  txId: TxId;
  balance: Money;
  status: "OK" | "PENDING" | "FAILED";
}

export class WalletService {
  private db: CrashDatabase;
  // Default opening balances, applied only when no persisted balance or
  // ledger history exists yet. Existing/restarted balances are never reset.
  private initialBalances: Map<string, Money>;
  // Small in-memory cache mirror; SQLite is authoritative.
  private txCache = new Map<TxId, WalletResult>();
  // The cache is a pure optimization; cap it so a long-running process does
  // not grow one entry per transaction forever.
  private static readonly TX_CACHE_MAX = 10_000;

  private rememberTx(result: WalletResult): void {
    this.txCache.delete(result.txId);
    this.txCache.set(result.txId, result);
    if (this.txCache.size > WalletService.TX_CACHE_MAX) {
      const oldest = this.txCache.keys().next();
      if (!oldest.done) this.txCache.delete(oldest.value);
    }
  }

  constructor(db: CrashDatabase, initialBalances?: Record<string, Money>) {
    this.db = db;
    this.initialBalances = new Map(Object.entries(initialBalances ?? {}));
  }

  private cacheKey(operatorId: OperatorId, playerId: PlayerId): string {
    return `${operatorId}:${playerId}`;
  }

  /** Read persisted balance, recovering from ledger or opening defaults. */
  private resolveBalance(
    operatorId: OperatorId,
    playerId: PlayerId,
    currency: string,
    seed: boolean,
  ): Money | null {
    const stored = this.db.getWalletBalance(operatorId, playerId, currency);
    if (stored !== null) return stored;

    const fromLedger = this.db.getLatestLedgerBalance(operatorId, playerId, currency);
    if (fromLedger !== null) {
      this.db.setWalletBalance(operatorId, playerId, currency, fromLedger);
      return fromLedger;
    }

    if (seed) {
      const key = this.cacheKey(operatorId, playerId);
      const opening = this.initialBalances.get(key);
      if (opening !== undefined && !this.db.hasAnyWalletBalance(operatorId, playerId)) {
        const amount = new Decimal(opening).toFixed(2);
        this.db.setWalletBalance(operatorId, playerId, currency, amount);
        return amount;
      }
    }
    return null;
  }

  getBalance(operatorId: OperatorId, playerId: PlayerId, currency: string): Money {
    return this.resolveBalance(operatorId, playerId, currency, true) ?? "0.00";
  }

  /** Seed a balance only when the player has none yet (demo play credits). */
  ensureBalance(
    operatorId: OperatorId,
    playerId: PlayerId,
    amount: Money,
    currency = "INR",
  ): void {
    const existing = this.resolveBalance(operatorId, playerId, currency, false);
    if (existing !== null) return;
    // Reuse the caller's opening default if one is configured for this player.
    const seeded = this.resolveBalance(operatorId, playerId, currency, true);
    if (seeded !== null) return;
    const normalized = new Decimal(amount).toFixed(2);
    this.db.setWalletBalance(operatorId, playerId, currency, normalized);
  }

  private setBalance(
    operatorId: OperatorId,
    playerId: PlayerId,
    currency: string,
    amount: Money,
  ): void {
    this.db.setWalletBalance(operatorId, playerId, currency, amount);
  }

  private decimalAdd(a: Money, b: Money): Money {
    return new Decimal(a).plus(new Decimal(b)).toFixed(2);
  }

  private validateAmount(amount: Money, allowZero = false): Decimal {
    let value: Decimal;
    try {
      value = new Decimal(amount);
    } catch {
      value = new Decimal(NaN);
    }
    if (
      !value.isFinite() ||
      value.isNegative() ||
      (allowZero ? false : value.isZero())
    ) {
      const err: AviatorError = {
        code: AVIATOR_ERROR_CODES.VALIDATION_FAILED,
        message: "invalid money amount",
      };
      throw { status: 422, error: err };
    }
    return value;
  }

  private sameMoney(a: string | null | undefined, b: string): boolean {
    try {
      return new Decimal(a ?? "0").eq(new Decimal(b));
    } catch {
      return false;
    }
  }

  private replayResult(entry: any): WalletResult {
    const balance =
      entry.balance_after ??
      this.resolveBalance(
        entry.operator_id as OperatorId,
        entry.player_id as PlayerId,
        entry.currency,
        false,
      ) ??
      "0.00";
    const result: WalletResult = {
      txId: entry.tx_id,
      balance,
      status: entry.status === "confirmed" ? "OK" : entry.status === "pending" ? "PENDING" : "FAILED",
    };
    if (result.status === "OK") this.txCache.set(result.txId, result);
    return result;
  }

  private assertReplayCompatible(
    entry: any,
    expected: {
      kind: "debit" | "credit" | "rollback";
      operatorId: OperatorId;
      playerId: PlayerId;
      currency: string;
      amount: Money;
      relatedTxId?: TxId;
    },
  ): void {
    const mismatch =
      entry.kind !== expected.kind ||
      entry.operator_id !== expected.operatorId ||
      entry.player_id !== expected.playerId ||
      entry.currency !== expected.currency ||
      !this.sameMoney(entry.amount, expected.amount) ||
      (expected.kind === "rollback" &&
        expected.relatedTxId !== undefined &&
        entry.related_tx_id !== expected.relatedTxId);
    if (mismatch) {
      const err: AviatorError = {
        code: AVIATOR_ERROR_CODES.DUPLICATE_REQUEST,
        message: "txId already used for a different transaction",
      };
      throw { status: 409, error: err };
    }
  }

  private insufficientFundsError(): { status: number; error: AviatorError } {
    const err: AviatorError = {
      code: AVIATOR_ERROR_CODES.INSUFFICIENT_FUNDS,
      message: "Insufficient funds",
    };
    return { status: 422, error: err };
  }

  private rejectedAfterRollbackError(): { status: number; error: AviatorError } {
    const err: AviatorError = {
      code: AVIATOR_ERROR_CODES.DUPLICATE_REQUEST,
      message: "Transaction was rolled back",
    };
    return { status: 409, error: err };
  }

  /* ---------- Debit (stake) ---------- */

  debit(input: {
    txId: TxId;
    betId?: BetId;
    operatorId: OperatorId;
    playerId: PlayerId;
    amount: Money;
    currency: string;
    roundId?: string;
  }): WalletResult {
    const { txId, amount, operatorId, playerId, currency } = input;
    this.validateAmount(amount);

    const existing = this.db.getLedgerByTx(txId);
    if (existing) {
      this.assertReplayCompatible(existing, {
        kind: "debit",
        operatorId,
        playerId,
        currency,
        amount,
      });
      if (existing.status === "confirmed") return this.replayResult(existing);
      if (existing.status === "failed") throw this.insufficientFundsError();
      // pending: fall through and attempt to complete the same entry idempotently.
    }

    // A rollback recorded before its debit arrived blocks the late debit.
    if (!existing) {
      const tombstone = this.db.getRollbackForOriginal(txId);
      if (tombstone) {
        const tx = this.db.db.transaction(() => {
          this.db.insertLedgerEntry({
            id: randomUUID(),
            tx_id: txId,
            bet_id: input.betId,
            operator_id: operatorId,
            player_id: playerId,
            kind: "debit",
            amount,
            currency,
            status: "failed",
          });
        });
        tx();
        throw this.rejectedAfterRollbackError();
      }
    }

    const tx = this.db.db.transaction((): { result?: WalletResult; insufficient?: boolean } => {
      if (!existing) {
        this.db.insertLedgerEntry({
          id: randomUUID(),
          tx_id: txId,
          bet_id: input.betId,
          operator_id: operatorId,
          player_id: playerId,
          kind: "debit",
          amount,
          currency,
          status: "pending",
        });
      }

      const current = this.resolveBalance(operatorId, playerId, currency, true) ?? "0.00";
      const amountDec = new Decimal(amount);
      if (new Decimal(current).lt(amountDec)) {
        this.db.updateLedgerStatus(txId, "failed");
        return { insufficient: true };
      }

      const newBalance = new Decimal(current).minus(amountDec).toFixed(2);
      this.setBalance(operatorId, playerId, currency, newBalance);
      this.db.updateLedgerStatus(txId, "confirmed", undefined, newBalance);
      return { result: { txId, balance: newBalance, status: "OK" } };
    });

    const outcome = tx();
    if (outcome.insufficient || !outcome.result) {
      const cached = this.txCache.get(txId);
      if (cached) this.txCache.delete(txId);
      throw this.insufficientFundsError();
    }
    this.rememberTx(outcome.result);
    return outcome.result;
  }

  /* ---------- Credit (win payout) ---------- */

  credit(input: {
    txId: TxId;
    betId?: BetId;
    operatorId: OperatorId;
    playerId: PlayerId;
    amount: Money;
    currency: string;
  }): WalletResult {
    const { txId, operatorId, playerId, amount, currency } = input;
    this.validateAmount(amount, true);

    const existing = this.db.getLedgerByTx(txId);
    if (existing) {
      this.assertReplayCompatible(existing, {
        kind: "credit",
        operatorId,
        playerId,
        currency,
        amount,
      });
      if (existing.status === "confirmed") return this.replayResult(existing);
      if (existing.status === "failed") {
        const err: AviatorError = {
          code: AVIATOR_ERROR_CODES.WALLET_UNAVAILABLE,
          message: "Credit previously failed",
        };
        throw { status: 503, error: err };
      }
    }

    if (!existing) {
      const tombstone = this.db.getRollbackForOriginal(txId);
      if (tombstone) {
        const tx = this.db.db.transaction(() => {
          this.db.insertLedgerEntry({
            id: randomUUID(),
            tx_id: txId,
            bet_id: input.betId,
            operator_id: operatorId,
            player_id: playerId,
            kind: "credit",
            amount,
            currency,
            status: "failed",
          });
        });
        tx();
        throw this.rejectedAfterRollbackError();
      }
    }

    const tx = this.db.db.transaction((): WalletResult => {
      if (!existing) {
        this.db.insertLedgerEntry({
          id: randomUUID(),
          tx_id: txId,
          bet_id: input.betId,
          operator_id: operatorId,
          player_id: playerId,
          kind: "credit",
          amount,
          currency,
          status: "pending",
        });
      }
      const current = this.resolveBalance(operatorId, playerId, currency, true) ?? "0.00";
      const newBalance = this.decimalAdd(current, amount);
      this.setBalance(operatorId, playerId, currency, newBalance);
      this.db.updateLedgerStatus(txId, "confirmed", undefined, newBalance);
      return { txId, balance: newBalance, status: "OK" };
    });

    const result = tx();
    this.rememberTx(result);
    return result;
  }

  /* ---------- Rollback (voided round) ---------- */

  rollback(input: {
    txId: TxId;
    originalTxId: TxId;
    operatorId: OperatorId;
    playerId: PlayerId;
    amount: Money;
    currency: string;
    reason: string;
  }): WalletResult {
    const { txId, originalTxId, operatorId, playerId, currency } = input;
    this.validateAmount(input.amount, true);
    if (txId === originalTxId) {
      const err: AviatorError = {
        code: AVIATOR_ERROR_CODES.VALIDATION_FAILED,
        message: "Rollback txId must differ from the original txId",
      };
      throw { status: 422, error: err };
    }

    const existingTx = this.db.getLedgerByTx(txId);
    if (existingTx) {
      this.assertReplayCompatible(existingTx, {
        kind: "rollback",
        operatorId,
        playerId,
        currency,
        amount: input.amount,
        relatedTxId: originalTxId,
      });
      if (existingTx.status === "confirmed") return this.replayResult(existingTx);
      if (existingTx.status === "failed") {
        const err: AviatorError = {
          code: AVIATOR_ERROR_CODES.WALLET_UNAVAILABLE,
          message: "Rollback previously failed",
        };
        throw { status: 503, error: err };
      }
    }

    const original = this.db.getLedgerByTx(originalTxId);
    if (!original) {
      // Unknown original: record a tombstone without moving money so a late
      // debit with that txId cannot apply afterwards.
      return this.recordUnknownRollback({
        txId,
        originalTxId,
        operatorId,
        playerId,
        amount: input.amount,
        currency,
        reason: input.reason,
      });
    }

    if (original.kind !== "debit") {
      const err: AviatorError = {
        code: AVIATOR_ERROR_CODES.VALIDATION_FAILED,
        message: "Only debit transactions can be rolled back",
      };
      throw { status: 422, error: err };
    }
    if (
      original.operator_id !== operatorId ||
      original.player_id !== playerId ||
      original.currency !== currency
    ) {
      const err: AviatorError = {
        code: AVIATOR_ERROR_CODES.FORBIDDEN,
        message: "Rollback does not match the original debit",
      };
      throw { status: 403, error: err };
    }
    if (original.status !== "confirmed") {
      const err: AviatorError = {
        code: AVIATOR_ERROR_CODES.VALIDATION_FAILED,
        message: "Only confirmed debits can be rolled back",
      };
      throw { status: 422, error: err };
    }

    // Only one rollback may refund a given original debit, even if the
    // caller retries with a fresh txId.
    const priorRollback = this.db.getRollbackForOriginal(originalTxId);
    if (priorRollback && priorRollback.tx_id !== txId) {
      const current = this.resolveBalance(operatorId, playerId, currency, true) ?? "0.00";
      // Record this txId as a zero-value replay so the idempotency trail is
      // complete too (no money moves; the original refund stays the only one).
      if (!this.db.getLedgerByTx(txId)) {
        this.db.insertLedgerEntry({
          id: randomUUID(),
          tx_id: txId,
          bet_id: original.bet_id ?? undefined,
          operator_id: operatorId,
          player_id: playerId,
          kind: "rollback",
          amount: "0.00",
          currency,
          status: "confirmed",
          related_tx_id: originalTxId,
          balance_after: current,
        });
      }
      return { txId, balance: current, status: "OK" };
    }

    const refundAmount = new Decimal(original.amount).toFixed(2);
    const tx = this.db.db.transaction((): WalletResult => {
      if (!existingTx) {
        this.db.insertLedgerEntry({
          id: randomUUID(),
          tx_id: txId,
          bet_id: original.bet_id ?? undefined,
          operator_id: operatorId,
          player_id: playerId,
          kind: "rollback",
          amount: refundAmount,
          currency,
          status: "pending",
          related_tx_id: originalTxId,
        });
      }
      const current = this.resolveBalance(operatorId, playerId, currency, true) ?? "0.00";
      const newBalance = this.decimalAdd(current, refundAmount);
      this.setBalance(operatorId, playerId, currency, newBalance);
      this.db.updateLedgerStatus(txId, "confirmed", input.reason, newBalance);
      return { txId, balance: newBalance, status: "OK" };
    });

    const result = tx();
    this.rememberTx(result);
    return result;
  }

  /** Record a rollback for a debit that never reached the provider. */
  rollbackUnknown(input: {
    txId: TxId;
    originalTxId: TxId;
    reason: string;
  }): WalletResult {
    const existing = this.db.getLedgerByTx(input.txId);
    if (existing) {
      if (existing.kind !== "rollback" || existing.related_tx_id !== input.originalTxId) {
        const err: AviatorError = {
          code: AVIATOR_ERROR_CODES.DUPLICATE_REQUEST,
          message: "txId already used for a different transaction",
        };
        throw { status: 409, error: err };
      }
      return this.replayResult(existing);
    }
    const prior = this.db.getRollbackForOriginal(input.originalTxId);
    if (prior) {
      return {
        txId: input.txId,
        balance: prior.balance_after ?? "0.00",
        status: "OK",
      };
    }
    const tx = this.db.db.transaction((): WalletResult => {
      this.db.insertLedgerEntry({
        id: randomUUID(),
        tx_id: input.txId,
        operator_id: "",
        player_id: "",
        kind: "rollback",
        amount: "0.00",
        currency: "",
        status: "confirmed",
        related_tx_id: input.originalTxId,
        balance_after: "0.00",
      });
      this.db.db
        .prepare("UPDATE ledger_entries SET operator_ref = ? WHERE tx_id = ?")
        .run(input.reason, input.txId);
      return { txId: input.txId, balance: "0.00", status: "OK" };
    });
    const result = tx();
    this.rememberTx(result);
    return result;
  }

  private recordUnknownRollback(input: {
    txId: TxId;
    originalTxId: TxId;
    operatorId: OperatorId;
    playerId: PlayerId;
    amount: Money;
    currency: string;
    reason: string;
  }): WalletResult {
    const tx = this.db.db.transaction((): WalletResult => {
      if (!this.db.getLedgerByTx(input.txId)) {
        this.db.insertLedgerEntry({
          id: randomUUID(),
          tx_id: input.txId,
          operator_id: input.operatorId,
          player_id: input.playerId,
          kind: "rollback",
          amount: input.amount,
          currency: input.currency,
          status: "pending",
          related_tx_id: input.originalTxId,
        });
      }
      const current =
        this.resolveBalance(input.operatorId, input.playerId, input.currency, true) ?? "0.00";
      this.db.updateLedgerStatus(input.txId, "confirmed", input.reason, current);
      return { txId: input.txId, balance: current, status: "OK" };
    });
    const result = tx();
    this.rememberTx(result);
    return result;
  }

  /* ---------- Reconciliation ---------- */

  getPendingEntries() {
    return this.db.getPendingLedger();
  }

  getTxCacheSize(): number {
    return this.txCache.size;
  }
}
