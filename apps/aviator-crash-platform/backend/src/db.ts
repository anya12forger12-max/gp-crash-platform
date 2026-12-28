import Database from "better-sqlite3";
import Decimal from "decimal.js";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  DEFAULT_CONFIG,
  type RoundRow,
  type NewRoundInput,
  type RoundId,
  type Money,
  type AviatorState,
  type NewBetInput,
  type BetId,
  type BetStatus,
  type TxId,
  type OperatorId,
  type PlayerId,
  type LedgerKind,
  type LedgerStatus,
  type AutoSessionRow,
  type BetRow,
} from "./types.js";

/* ========================================================================
   SQLite database layer.

   Schema mirrors the reference PDF (Database Design §4):
   operators, operator_currencies, players, sessions, player_limits,
   rounds, round_seeds (columns on rounds), bets, ledger_entries,
   auto_sessions, chat_messages, audit_log, plus a provider-side
   wallet_balances table for the sandbox play wallet so balances survive
   restarts.

   Money stored as TEXT decimal strings — never floats.
   Ledger is append-only.
   ======================================================================== */

class CrashDatabase {
  public db: Database.Database;

  constructor(dbPath = ":memory:") {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.initSchema();
  }

  private hasColumn(table: string, column: string): boolean {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some((c) => c.name === column);
  }

  private ensureColumn(table: string, column: string, ddl: string): void {
    if (!this.hasColumn(table, column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    }
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS operators (
        id           TEXT PRIMARY KEY,
        name         TEXT NOT NULL,
        status       TEXT NOT NULL DEFAULT 'active',
        wallet_url   TEXT NOT NULL,
        created_at   TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS operator_currencies (
        operator_id  TEXT REFERENCES operators(id),
        currency     CHAR(3) NOT NULL,
        min_bet      TEXT NOT NULL,
        max_bet      TEXT NOT NULL,
        max_win      TEXT NOT NULL,
        PRIMARY KEY (operator_id, currency)
      );

      CREATE TABLE IF NOT EXISTS players (
        id            TEXT NOT NULL,
        operator_id   TEXT REFERENCES operators(id),
        currency      CHAR(3) NOT NULL,
        display_name  TEXT,
        status        TEXT NOT NULL DEFAULT 'active',
        created_at    TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (operator_id, id)
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id           TEXT PRIMARY KEY,
        operator_id  TEXT NOT NULL,
        player_id    TEXT NOT NULL,
        mode         TEXT NOT NULL,
        started_at   TEXT NOT NULL DEFAULT (datetime('now')),
        ended_at     TEXT,
        FOREIGN KEY (operator_id, player_id) REFERENCES players(operator_id, id)
      );

      CREATE TABLE IF NOT EXISTS player_limits (
        operator_id   TEXT NOT NULL,
        player_id     TEXT NOT NULL,
        max_stake     TEXT,
        daily_loss    TEXT,
        session_minutes INT,
        updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (operator_id, player_id)
      );

      CREATE TABLE IF NOT EXISTS rounds (
        id             TEXT PRIMARY KEY,
        operator_id    TEXT,
        room_id        TEXT NOT NULL,
        state          TEXT NOT NULL,
        seed_hash      TEXT NOT NULL,
        next_seed_hash TEXT,
        server_seed    TEXT,
        client_seed    TEXT,
        nonce          INT NOT NULL DEFAULT 0,
        crash_mult     TEXT,
        house_edge     TEXT NOT NULL,
        betting_ends_at TEXT,
        flight_start   TEXT,
        crashed_at     TEXT,
        settled_at     TEXT,
        created_at     TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS bets (
        id            TEXT PRIMARY KEY,
        round_id      TEXT NOT NULL REFERENCES rounds(id),
        operator_id   TEXT NOT NULL,
        player_id     TEXT NOT NULL,
        panel         INT NOT NULL CHECK (panel IN (1, 2)),
        req_id        TEXT NOT NULL,
        stake         TEXT NOT NULL CHECK (stake > 0),
        currency      CHAR(3) NOT NULL,
        auto_cashout  TEXT,
        cashed_mult   TEXT,
        payout        TEXT NOT NULL DEFAULT '0',
        status        TEXT NOT NULL,
        is_demo       INT NOT NULL DEFAULT 0,
        placed_at     TEXT NOT NULL DEFAULT (datetime('now')),
        settled_at    TEXT,
        UNIQUE (operator_id, player_id, req_id),
        FOREIGN KEY (operator_id, player_id) REFERENCES players(operator_id, id)
      );

      CREATE TABLE IF NOT EXISTS ledger_entries (
        id            TEXT PRIMARY KEY,
        tx_id         TEXT UNIQUE NOT NULL,
        bet_id        TEXT REFERENCES bets(id),
        operator_id   TEXT NOT NULL,
        player_id     TEXT NOT NULL,
        kind          TEXT NOT NULL,
        amount        TEXT NOT NULL CHECK (amount >= 0),
        currency      CHAR(3) NOT NULL,
        status        TEXT NOT NULL,
        attempts      INT NOT NULL DEFAULT 0,
        operator_ref  TEXT,
        related_tx_id TEXT,
        balance_after TEXT,
        created_at    TEXT NOT NULL DEFAULT (datetime('now')),
        confirmed_at  TEXT
      );

      CREATE TABLE IF NOT EXISTS wallet_balances (
        operator_id   TEXT NOT NULL,
        player_id     TEXT NOT NULL,
        currency      TEXT NOT NULL,
        amount        TEXT NOT NULL,
        updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (operator_id, player_id, currency)
      );

      CREATE TABLE IF NOT EXISTS auto_sessions (
        id           TEXT PRIMARY KEY,
        operator_id  TEXT NOT NULL,
        player_id    TEXT NOT NULL,
        room_id      TEXT,
        panel        INT NOT NULL,
        stake        TEXT NOT NULL,
        auto_cashout TEXT,
        rounds_left  INT NOT NULL,
        stop_rules   TEXT NOT NULL DEFAULT '{}',
        status       TEXT NOT NULL DEFAULT 'active',
        started_at   TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS chat_messages (
        id          TEXT PRIMARY KEY,
        room_id     TEXT NOT NULL,
        operator_id TEXT NOT NULL,
        player_id   TEXT NOT NULL,
        username    TEXT,
        body        TEXT NOT NULL,
        status      TEXT NOT NULL DEFAULT 'visible',
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS audit_log (
        id          TEXT PRIMARY KEY,
        at          TEXT NOT NULL DEFAULT (datetime('now')),
        actor_type  TEXT NOT NULL,
        actor_id    TEXT,
        action      TEXT NOT NULL,
        entity_type TEXT,
        entity_id   TEXT,
        details     TEXT,
        prev_hash   TEXT,
        row_hash    TEXT
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id          TEXT PRIMARY KEY,
        operator_id TEXT NOT NULL,
        player_id   TEXT NOT NULL,
        type        TEXT NOT NULL,
        title       TEXT NOT NULL,
        body        TEXT NOT NULL,
        data        TEXT,
        read_at     TEXT,
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_notifications_player
        ON notifications (operator_id, player_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id          TEXT PRIMARY KEY,
        operator_id TEXT NOT NULL,
        player_id   TEXT NOT NULL,
        endpoint    TEXT NOT NULL UNIQUE,
        p256dh      TEXT NOT NULL,
        auth        TEXT NOT NULL,
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_push_subscriptions_player
        ON push_subscriptions (operator_id, player_id);

      CREATE TABLE IF NOT EXISTS device_tokens (
        id               TEXT PRIMARY KEY,
        operator_id      TEXT NOT NULL,
        player_id        TEXT NOT NULL,
        token            TEXT NOT NULL UNIQUE,
        platform         TEXT NOT NULL DEFAULT 'android',
        app_updates      INTEGER NOT NULL DEFAULT 1,
        account_security INTEGER NOT NULL DEFAULT 1,
        app_version      TEXT,
        created_at       TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at       TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_device_tokens_player
        ON device_tokens (operator_id, player_id);

      CREATE TABLE IF NOT EXISTS push_outbox (
        id              TEXT PRIMARY KEY,
        dedupe_key      TEXT NOT NULL UNIQUE,
        operator_id     TEXT NOT NULL,
        player_id       TEXT NOT NULL,
        token           TEXT NOT NULL,
        category        TEXT NOT NULL CHECK (category IN ('app_updates', 'account_security')),
        template        TEXT NOT NULL,
        route           TEXT NOT NULL,
        event_key       TEXT,
        status          TEXT NOT NULL DEFAULT 'pending',
        attempts        INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL,
        last_error_code TEXT,
        created_at      TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at      TEXT,
        sent_at         TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_push_outbox_due
        ON push_outbox (status, next_attempt_at);
      CREATE INDEX IF NOT EXISTS idx_push_outbox_token
        ON push_outbox (token);
      CREATE INDEX IF NOT EXISTS idx_push_outbox_player
        ON push_outbox (operator_id, player_id);

      CREATE TABLE IF NOT EXISTS admin_alerts (
        id          TEXT PRIMARY KEY,
        type        TEXT NOT NULL,
        severity    TEXT NOT NULL DEFAULT 'info',
        message     TEXT NOT NULL,
        details     TEXT,
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_admin_alerts_time ON admin_alerts (created_at DESC);

      CREATE TABLE IF NOT EXISTS engine_meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // Lightweight migrations for databases created by earlier versions.
    this.ensureColumn("ledger_entries", "balance_after", "TEXT");
    this.ensureColumn("auto_sessions", "room_id", "TEXT");
    this.ensureColumn("chat_messages", "operator_id", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("chat_messages", "username", "TEXT");
    this.ensureColumn("rounds", "next_seed_hash", "TEXT");
    this.ensureColumn("device_tokens", "app_updates", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("device_tokens", "account_security", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("device_tokens", "app_version", "TEXT");
    this.ensureColumn("device_tokens", "updated_at", "TEXT");

    // The original schema had UNIQUE(round_id, player_id, panel), which made
    // a voided/cancelled bet impossible to replace during the same round.
    // Rebuild that legacy table with a partial unique index that only
    // applies to live/settled bets (void rows may be retried).
    const betsSql = (this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bets'")
      .get() as { sql?: string } | undefined)?.sql ?? "";
    if (/UNIQUE\s*\(\s*round_id\s*,\s*player_id\s*,\s*panel\s*\)/i.test(betsSql)) {
      this.db.pragma("foreign_keys = OFF");
      try {
        this.db.transaction(() => {
          this.db.exec(`
            CREATE TABLE bets_new (
              id            TEXT PRIMARY KEY,
              round_id      TEXT NOT NULL REFERENCES rounds(id),
              operator_id   TEXT NOT NULL,
              player_id     TEXT NOT NULL,
              panel         INT NOT NULL CHECK (panel IN (1, 2)),
              req_id        TEXT NOT NULL,
              stake         TEXT NOT NULL CHECK (stake > 0),
              currency      CHAR(3) NOT NULL,
              auto_cashout  TEXT,
              cashed_mult   TEXT,
              payout        TEXT NOT NULL DEFAULT '0',
              status        TEXT NOT NULL,
              is_demo       INT NOT NULL DEFAULT 0,
              placed_at     TEXT NOT NULL DEFAULT (datetime('now')),
              settled_at    TEXT,
              UNIQUE (operator_id, player_id, req_id),
              FOREIGN KEY (operator_id, player_id) REFERENCES players(operator_id, id)
            );
            INSERT INTO bets_new
              (id, round_id, operator_id, player_id, panel, req_id, stake, currency,
               auto_cashout, cashed_mult, payout, status, is_demo, placed_at, settled_at)
            SELECT id, round_id, operator_id, player_id, panel, req_id, stake, currency,
               auto_cashout, cashed_mult, payout, status, is_demo, placed_at, settled_at
            FROM bets;
            DROP TABLE bets;
            ALTER TABLE bets_new RENAME TO bets;
          `);
        })();
      } finally {
        this.db.pragma("foreign_keys = ON");
      }
    }

    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_bets_active_panel
        ON bets (round_id, player_id, panel)
        WHERE status IN ('pending', 'placed', 'won', 'lost');
      CREATE INDEX IF NOT EXISTS idx_bets_player_time
        ON bets (operator_id, player_id, placed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_bets_round ON bets (round_id);
      CREATE INDEX IF NOT EXISTS idx_bets_open
        ON bets (status) WHERE status IN ('placed', 'pending');
      CREATE INDEX IF NOT EXISTS idx_bets_status ON bets (status, is_demo, placed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_ledger_pending
        ON ledger_entries (status, created_at) WHERE status = 'pending';
      CREATE INDEX IF NOT EXISTS idx_ledger_related
        ON ledger_entries (related_tx_id) WHERE related_tx_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_rounds_operator_time
        ON rounds (operator_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_chat_room_time
        ON chat_messages (room_id, created_at DESC);
    `);
  }

  /* ---------- Operators ---------- */

  upsertOperator(op: { id: string; name: string; wallet_url: string }): void {
    this.db
      .prepare(
        `INSERT INTO operators (id, name, wallet_url, status, created_at)
         VALUES (@id, @name, @wallet_url, 'active', datetime('now'))
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           wallet_url = excluded.wallet_url`,
      )
      .run(op);
  }

  upsertOperatorCurrency(op: {
    operator_id: string;
    currency: string;
    min_bet: string;
    max_bet: string;
    max_win: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO operator_currencies
         (operator_id, currency, min_bet, max_bet, max_win)
         VALUES (@operator_id, @currency, @min_bet, @max_bet, @max_win)
         ON CONFLICT(operator_id, currency) DO UPDATE SET
           min_bet = excluded.min_bet,
           max_bet = excluded.max_bet,
           max_win = excluded.max_win`,
      )
      .run(op);
  }

  getOperator(id: string) {
    return this.db.prepare("SELECT * FROM operators WHERE id = ?").get(id) as any;
  }

  getOperatorCurrency(operatorId: string, currency: string) {
    return this.db
      .prepare(
        "SELECT * FROM operator_currencies WHERE operator_id = ? AND currency = ?",
      )
      .get(operatorId, currency);
  }

  /* ---------- Players ---------- */

  upsertPlayer(p: {
    id: string;
    operator_id: string;
    currency: string;
    display_name?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO players (id, operator_id, currency, display_name, status, created_at)
         VALUES (@id, @operator_id, @currency, @display_name, 'active', datetime('now'))
         ON CONFLICT(operator_id, id) DO UPDATE SET
           currency = excluded.currency,
           display_name = COALESCE(excluded.display_name, players.display_name)`,
      )
      .run({ ...p, display_name: p.display_name ?? null });
  }

  getPlayer(operatorId: string, playerId: string) {
    return this.db
      .prepare(
        "SELECT * FROM players WHERE operator_id = ? AND id = ?",
      )
      .get(operatorId, playerId) as any;
  }

  setPlayerStatus(operatorId: string, playerId: string, status: string): void {
    this.db
      .prepare("UPDATE players SET status = ? WHERE operator_id = ? AND id = ?")
      .run(status, operatorId, playerId);
  }

  /* ---------- Player limits (responsible gaming) ---------- */

  getPlayerLimits(operatorId: string, playerId: string): any {
    return this.db
      .prepare("SELECT * FROM player_limits WHERE operator_id = ? AND player_id = ?")
      .get(operatorId, playerId) as any;
  }

  setPlayerLimits(limits: {
    operator_id: string;
    player_id: string;
    max_stake?: string | null;
    daily_loss?: string | null;
    session_minutes?: number | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO player_limits
         (operator_id, player_id, max_stake, daily_loss, session_minutes, updated_at)
         VALUES (@operator_id, @player_id, @max_stake, @daily_loss, @session_minutes, datetime('now'))
         ON CONFLICT(operator_id, player_id) DO UPDATE SET
           max_stake = excluded.max_stake,
           daily_loss = excluded.daily_loss,
           session_minutes = excluded.session_minutes,
           updated_at = excluded.updated_at`,
      )
      .run({
        operator_id: limits.operator_id,
        player_id: limits.player_id,
        max_stake: limits.max_stake ?? null,
        daily_loss: limits.daily_loss ?? null,
        session_minutes: limits.session_minutes ?? null,
      });
  }

  /** Settled real-money bets for a player today (net-loss calculation). */
  getTodaySettledBets(operatorId: string, playerId: string): Array<{ stake: string; payout: string }> {
    return this.db
      .prepare(
        `SELECT stake, payout FROM bets
         WHERE operator_id = ? AND player_id = ? AND is_demo = 0
           AND status IN ('won', 'lost') AND date(placed_at) = date('now')`,
      )
      .all(operatorId, playerId) as Array<{ stake: string; payout: string }>;
  }

  /** Open (placed/pending) real-money stakes for a player today. */
  getTodayOpenStake(operatorId: string, playerId: string): string {
    const rows = this.db
      .prepare(
        `SELECT stake FROM bets
         WHERE operator_id = ? AND player_id = ? AND is_demo = 0
           AND status IN ('placed', 'pending') AND date(placed_at) = date('now')`,
      )
      .all(operatorId, playerId) as Array<{ stake: string }>;
    let total = new Decimal(0);
    for (const r of rows) total = total.plus(new Decimal(r.stake || "0"));
    return total.toFixed(2);
  }

  /* ---------- Reporting (admin back office) ---------- */

  /** Aggregate settled real-money bets in a time window; demo is excluded.
      Totals are summed with Decimal so no floating point drift occurs. */
  getReportTotals(from: string, to: string): {
    bets: number;
    stake: string;
    payout: string;
    turnover: string;
    ggr: string;
    observedRtp: string;
    declaredRtp: string;
  } {
    const rows = this.db
      .prepare(
        `SELECT stake, payout
         FROM bets
         WHERE is_demo = 0 AND status IN ('won', 'lost')
           AND placed_at >= ? AND placed_at <= ?`,
      )
      .all(from, to) as Array<{ stake: string; payout: string }>;
    let stake = new Decimal(0);
    let payout = new Decimal(0);
    for (const row of rows) {
      stake = stake.plus(new Decimal(row.stake || "0"));
      payout = payout.plus(new Decimal(row.payout || "0"));
    }
    const turnover = stake.toFixed(2);
    const ggr = stake.minus(payout).toFixed(2);
    const observedRtp = new Decimal(stake).gt(0) ? (payout.div(stake) .toFixed(4)) : "0.0000";
    const declaredRtp = new Decimal(1).minus(new Decimal("0.01")).toFixed(4);
    return {
      bets: rows.length,
      stake: stake.toFixed(2),
      payout: payout.toFixed(2),
      turnover,
      ggr,
      observedRtp,
      declaredRtp,
    };
  }
  getRecentRoundsWithCrash(limit = 20, roomId?: string, operatorId?: string): any[] {
    const where = ["state IN ('SETTLING','WAITING','CRASHED')"];
    const params: unknown[] = [];
    if (roomId) {
      where.push("room_id = ?");
      params.push(roomId);
    }
    if (operatorId) {
      where.push("operator_id = ?");
      params.push(operatorId);
    }
    params.push(limit);
    return this.db
      .prepare(
        `SELECT id, operator_id, room_id, state, seed_hash, server_seed, client_seed,
                nonce, crash_mult, created_at
         FROM rounds WHERE ${where.join(" AND ")}
         ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params) as any[];
  }

  /** Recent revealed crash multipliers for the history strip / snapshot. */
  getRecentCrashMultipliers(limit = 20, roomId?: string, operatorId?: string): string[] {
    const where = ["crash_mult IS NOT NULL", "state IN ('CRASHED','SETTLING','WAITING')"];
    const params: unknown[] = [];
    if (roomId) {
      where.push("room_id = ?");
      params.push(roomId);
    }
    if (operatorId) {
      where.push("operator_id = ?");
      params.push(operatorId);
    }
    params.push(limit);
    const rows = this.db
      .prepare(
        `SELECT crash_mult FROM rounds WHERE ${where.join(" AND ")}
         ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params) as Array<{ crash_mult: string }>;
    return rows.map((r) => new Decimal(r.crash_mult).toFixed(2));
  }

  /** Player-facing recent rounds, cursor paginated newest first. */
  getRecentRounds(opts: {
    limit: number;
    operatorId?: string;
    beforeCreatedAt?: string;
    beforeId?: string;
  }): RoundRow[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.operatorId) {
      where.push("operator_id = ?");
      params.push(opts.operatorId);
    }
    if (opts.beforeCreatedAt !== undefined && opts.beforeId !== undefined) {
      where.push("(created_at < ? OR (created_at = ? AND id < ?))");
      params.push(opts.beforeCreatedAt, opts.beforeCreatedAt, opts.beforeId);
    }
    params.push(opts.limit);
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    return this.db
      .prepare(
        `SELECT * FROM rounds ${clause}
         ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(...params) as RoundRow[];
  }

  /* ---------- Rounds ---------- */

  insertRound(r: NewRoundInput & {
    id: RoundId;
    seedHash: string;
    nextSeedHash?: string;
    crashPoint?: Money;
    bettingEndsAt?: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO rounds
         (id, operator_id, room_id, state, seed_hash, next_seed_hash, server_seed, client_seed,
          nonce, crash_mult, house_edge, betting_ends_at, created_at)
         VALUES (@id, @operatorId, @roomId, 'BETTING', @seedHash, @nextSeedHash, @serverSeed,
          @clientSeed, @nonce, @crashMult, @houseEdge, @bettingEndsAt, @createdAt)`,
      )
      .run({
        id: r.id,
        operatorId: r.operatorId,
        roomId: r.roomId,
        seedHash: r.seedHash,
        nextSeedHash: r.nextSeedHash ?? null,
        serverSeed: r.serverSeed,
        clientSeed: r.clientSeed,
        nonce: r.nonce,
        crashMult: r.crashPoint ?? null,
        houseEdge: r.houseEdge,
        bettingEndsAt: r.bettingEndsAt
          ? new Date(r.bettingEndsAt).toISOString()
          : null,
        createdAt: new Date().toISOString(),
      });
  }

  getRound(id: RoundId): RoundRow | null {
    return (this.db.prepare("SELECT * FROM rounds WHERE id = ?").get(id) as RoundRow | undefined) ?? null;
  }

  getCurrentRound(roomId: string): RoundRow | null {
    return (this.db
      .prepare(
        "SELECT * FROM rounds WHERE room_id = ? AND state IN ('BETTING','FLYING','CRASHED','SETTLING') ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(roomId) as RoundRow | undefined) ?? null;
  }

  getLatestRound(roomId: string): RoundRow | null {
    return (this.db
      .prepare(
        "SELECT * FROM rounds WHERE room_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(roomId) as RoundRow | undefined) ?? null;
  }

  /** Most recent round for one operator/room (used by the seed chain). */
  getLatestRoundForOperator(roomId: string, operatorId: string): RoundRow | null {
    return (this.db
      .prepare(
        "SELECT * FROM rounds WHERE room_id = ? AND operator_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(roomId, operatorId) as RoundRow | undefined) ?? null;
  }

  /* ---------- Engine metadata (pre-committed seeds survive restarts) ---------- */

  getMeta(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM engine_meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO engine_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  /** Open rounds left behind by a previous engine process (crash recovery). */
  getOpenRounds(): RoundRow[] {
    return this.db
      .prepare(
        "SELECT * FROM rounds WHERE state IN ('BETTING','FLYING','CRASHED','SETTLING') ORDER BY created_at ASC",
      )
      .all() as RoundRow[];
  }

  updateRoundState(
    id: RoundId,
    state: AviatorState,
    updates: { crashMult?: string; crashedAt?: string; settledAt?: string; flightStart?: string } = {},
  ): void {
    const sets: string[] = ["state = ?"];
    const params: unknown[] = [state];
    if (updates.crashMult !== undefined) {
      sets.push("crash_mult = ?");
      params.push(updates.crashMult);
    }
    if (updates.crashedAt !== undefined) {
      sets.push("crashed_at = ?");
      params.push(updates.crashedAt);
    }
    if (updates.settledAt !== undefined) {
      sets.push("settled_at = ?");
      params.push(updates.settledAt);
    }
    if (updates.flightStart !== undefined) {
      sets.push("flight_start = ?");
      params.push(updates.flightStart);
    }
    params.push(id);
    this.db
      .prepare(`UPDATE rounds SET ${sets.join(", ")} WHERE id = ?`)
      .run(...params);
  }

  /* ---------- Bets ---------- */

  insertBet(bet: NewBetInput & {
    id: BetId;
    payout: Money;
    placedAt?: string;
    status?: BetStatus;
  }): void {
    this.db
      .prepare(
        `INSERT INTO bets
         (id, round_id, operator_id, player_id, panel, req_id, stake, currency,
          auto_cashout, payout, status, is_demo, placed_at)
         VALUES (@id, @roundId, @operatorId, @playerId, @panel, @reqId, @stake,
          @currency, @autoCashout, @payout, @status, @isDemo, @placedAt)`,
      )
      .run({
        id: bet.id,
        roundId: bet.roundId,
        operatorId: bet.operatorId,
        playerId: bet.playerId,
        panel: bet.panel,
        reqId: bet.reqId,
        stake: bet.stake,
        currency: bet.currency,
        autoCashout: bet.autoCashout ?? null,
        payout: bet.payout,
        status: bet.status ?? "placed",
        isDemo: bet.isDemo ? 1 : 0,
        placedAt: bet.placedAt ?? new Date().toISOString(),
      });
  }

  getBet(id: BetId): BetRow | null {
    return (this.db.prepare("SELECT * FROM bets WHERE id = ?").get(id) as BetRow | undefined) ?? null;
  }

  getBetByReq(operatorId: string, playerId: string, reqId: string): BetRow | null {
    return (this.db
      .prepare(
        "SELECT * FROM bets WHERE operator_id = ? AND player_id = ? AND req_id = ?",
      )
      .get(operatorId, playerId, reqId) as BetRow | undefined) ?? null;
  }

  getBetsForRound(roundId: RoundId): BetRow[] {
    return this.db
      .prepare("SELECT * FROM bets WHERE round_id = ? ORDER BY placed_at ASC, rowid ASC")
      .all(roundId) as BetRow[];
  }

  getBetsForPlayer(operatorId: string, playerId: string, limit = 50): BetRow[] {
    return this.db
      .prepare(
        `SELECT * FROM bets WHERE operator_id = ? AND player_id = ?
         ORDER BY placed_at DESC, rowid DESC LIMIT ?`,
      )
      .all(operatorId, playerId, limit) as BetRow[];
  }

  getBetsForPlayerPage(opts: {
    operatorId: string;
    playerId: string;
    limit: number;
    beforePlacedAt?: string;
    beforeId?: string;
  }): BetRow[] {
    const where = ["operator_id = ?", "player_id = ?"];
    const params: unknown[] = [opts.operatorId, opts.playerId];
    if (opts.beforePlacedAt !== undefined && opts.beforeId !== undefined) {
      where.push("(placed_at < ? OR (placed_at = ? AND id < ?))");
      params.push(opts.beforePlacedAt, opts.beforePlacedAt, opts.beforeId);
    }
    params.push(opts.limit);
    return this.db
      .prepare(
        `SELECT * FROM bets WHERE ${where.join(" AND ")}
         ORDER BY placed_at DESC, id DESC LIMIT ?`,
      )
      .all(...params) as BetRow[];
  }

  getOpenBets(): BetRow[] {
    return this.db
      .prepare("SELECT * FROM bets WHERE status IN ('pending','placed') ORDER BY placed_at ASC")
      .all() as BetRow[];
  }

  /** Settled winning real-money bets for leaderboards/top wins. */
  getTopWins(opts: {
    limit: number;
    operatorId?: string;
    since?: string;
    until?: string;
  }): BetRow[] {
    const where = ["status = 'won'", "is_demo = 0", "cashed_mult IS NOT NULL"];
    const params: unknown[] = [];
    if (opts.operatorId) {
      where.push("operator_id = ?");
      params.push(opts.operatorId);
    }
    if (opts.since) {
      where.push("placed_at >= ?");
      params.push(opts.since);
    }
    if (opts.until) {
      where.push("placed_at <= ?");
      params.push(opts.until);
    }
    params.push(opts.limit);
    return this.db
      .prepare(
        `SELECT * FROM bets WHERE ${where.join(" AND ")}
         ORDER BY CAST(payout AS NUMERIC) DESC, placed_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params) as BetRow[];
  }

  updateBetStatus(
    id: BetId,
    status: BetStatus,
    updates: { cashedMult?: string; payout?: string; settledAt?: string } = {},
  ): void {
    const sets: string[] = ["status = ?"];
    const params: unknown[] = [status];
    if (updates.cashedMult !== undefined) {
      sets.push("cashed_mult = ?");
      params.push(updates.cashedMult);
    }
    if (updates.payout !== undefined) {
      sets.push("payout = ?");
      params.push(updates.payout);
    }
    if (updates.settledAt !== undefined) {
      sets.push("settled_at = ?");
      params.push(updates.settledAt);
    }
    params.push(id);
    this.db
      .prepare(`UPDATE bets SET ${sets.join(", ")} WHERE id = ?`)
      .run(...params);
  }

  /* ---------- Wallets (sandbox provider balances) ---------- */

  getWalletBalance(operatorId: string, playerId: string, currency: string): string | null {
    const row = this.db
      .prepare(
        "SELECT amount FROM wallet_balances WHERE operator_id = ? AND player_id = ? AND currency = ?",
      )
      .get(operatorId, playerId, currency) as { amount: string } | undefined;
    return row?.amount ?? null;
  }

  hasAnyWalletBalance(operatorId: string, playerId: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS present FROM wallet_balances WHERE operator_id = ? AND player_id = ? LIMIT 1")
      .get(operatorId, playerId) as { present: number } | undefined;
    return Boolean(row);
  }

  setWalletBalance(operatorId: string, playerId: string, currency: string, amount: string): void {
    this.db
      .prepare(
        `INSERT INTO wallet_balances (operator_id, player_id, currency, amount, updated_at)
         VALUES (?, ?, ?, ?, datetime('now'))
         ON CONFLICT(operator_id, player_id, currency) DO UPDATE SET
           amount = excluded.amount,
           updated_at = excluded.updated_at`,
      )
      .run(operatorId, playerId, currency, amount);
  }

  /** Recover the latest persisted balance from ledger history if needed. */
  getLatestLedgerBalance(operatorId: string, playerId: string, currency: string): string | null {
    const row = this.db
      .prepare(
        `SELECT balance_after FROM ledger_entries
         WHERE operator_id = ? AND player_id = ? AND currency = ?
           AND status = 'confirmed' AND balance_after IS NOT NULL
         ORDER BY rowid DESC LIMIT 1`,
      )
      .get(operatorId, playerId, currency) as { balance_after: string } | undefined;
    return row?.balance_after ?? null;
  }

  /* ---------- Ledger ---------- */

  insertLedgerEntry(entry: {
    id: string;
    tx_id: TxId;
    bet_id?: BetId;
    operator_id: OperatorId;
    player_id: PlayerId;
    kind: LedgerKind;
    amount: Money;
    currency: string;
    status: LedgerStatus;
    related_tx_id?: TxId;
    balance_after?: Money;
  }): void {
    this.db
      .prepare(
        `INSERT INTO ledger_entries
         (id, tx_id, bet_id, operator_id, player_id, kind, amount, currency,
          status, related_tx_id, balance_after, attempts, created_at)
         VALUES (@id, @txId, @betId, @operatorId, @playerId, @kind, @amount,
          @currency, @status, @relatedTxId, @balanceAfter, 0, datetime('now'))`,
      )
      .run({
        id: entry.id,
        txId: entry.tx_id,
        relatedTxId: entry.related_tx_id ?? null,
        balanceAfter: entry.balance_after ?? null,
        betId: entry.bet_id ?? null,
        operatorId: entry.operator_id,
        playerId: entry.player_id,
        kind: entry.kind,
        amount: entry.amount,
        currency: entry.currency,
        status: entry.status,
      });
  }

  updateLedgerStatus(
    txId: TxId,
    status: LedgerStatus,
    operatorRef?: string,
    balanceAfter?: string,
  ): void {
    const sets = ["status = ?", "confirmed_at = datetime('now')", "attempts = attempts + 1"];
    const params: unknown[] = [status];
    if (operatorRef !== undefined) {
      sets.push("operator_ref = ?");
      params.push(operatorRef);
    }
    if (balanceAfter !== undefined) {
      sets.push("balance_after = ?");
      params.push(balanceAfter);
    }
    params.push(txId);
    this.db
      .prepare(`UPDATE ledger_entries SET ${sets.join(", ")} WHERE tx_id = ?`)
      .run(...params);
  }

  getPendingLedger(olderThanMinutes = 2) {
    return this.db
      .prepare(
        `SELECT * FROM ledger_entries
         WHERE status = 'pending' AND created_at < datetime('now', ? || ' minutes')
         ORDER BY created_at ASC`,
      )
      .all(`-${olderThanMinutes}`);
  }

  /** Look up a ledger movement by its idempotency key (rollback reconciliation). */
  getLedgerByTx(txId: TxId): any {
    return this.db.prepare("SELECT * FROM ledger_entries WHERE tx_id = ?").get(txId) as any;
  }

  /** Find an already-recorded rollback for an original transaction. */
  getRollbackForOriginal(originalTxId: TxId): any {
    return this.db
      .prepare(
        `SELECT * FROM ledger_entries
         WHERE kind = 'rollback' AND related_tx_id = ?
         ORDER BY rowid ASC LIMIT 1`,
      )
      .get(originalTxId) as any;
  }

  /* ---------- Auto sessions ---------- */

  upsertAutoSession(s: AutoSessionRow & { room_id?: string | null }): void {
    this.db
      .prepare(
        `INSERT INTO auto_sessions
         (id, operator_id, player_id, room_id, panel, stake, auto_cashout, rounds_left,
          stop_rules, status, started_at)
         VALUES (@id, @operator_id, @player_id, @room_id, @panel, @stake, @auto_cashout,
          @rounds_left, @stop_rules, @status, @started_at)
         ON CONFLICT(id) DO UPDATE SET
           operator_id = excluded.operator_id,
           player_id = excluded.player_id,
           room_id = COALESCE(excluded.room_id, auto_sessions.room_id),
           panel = excluded.panel,
           stake = excluded.stake,
           auto_cashout = excluded.auto_cashout,
           rounds_left = excluded.rounds_left,
           stop_rules = excluded.stop_rules,
           status = excluded.status`,
      )
      .run({ ...s, room_id: (s as any).room_id ?? null });
  }

  getActiveAutoSessions() {
    return this.db
      .prepare("SELECT * FROM auto_sessions WHERE status = 'active'")
      .all();
  }

  getAutoSession(id: string) {
    return this.db.prepare("SELECT * FROM auto_sessions WHERE id = ?").get(id) as any;
  }

  getAutoSessionsForPlayer(operatorId: string, playerId: string) {
    return this.db
      .prepare(
        "SELECT * FROM auto_sessions WHERE operator_id = ? AND player_id = ? ORDER BY started_at DESC",
      )
      .all(operatorId, playerId);
  }

  /* ---------- Chat ---------- */

  insertChatMessage(m: {
    id: string;
    room_id: string;
    operator_id?: string;
    player_id: PlayerId;
    username?: string;
    body: string;
    status?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO chat_messages
         (id, room_id, operator_id, player_id, username, body, status, created_at)
         VALUES (@id, @room_id, @operator_id, @player_id, @username, @body, @status, @created_at)`,
      )
      .run({
        id: m.id,
        room_id: m.room_id,
        operator_id: m.operator_id ?? "",
        player_id: m.player_id,
        username: m.username ?? m.player_id,
        body: m.body,
        status: m.status ?? "visible",
        created_at: new Date().toISOString(),
      });
  }

  getChatMessages(roomId: string, limit = 100, operatorId?: string): any[] {
    const rows = operatorId
      ? (this.db
          .prepare(
            `SELECT id, room_id, operator_id, player_id, username, body, status, created_at
             FROM chat_messages
             WHERE room_id = ? AND operator_id = ? AND status = 'visible'
             ORDER BY created_at DESC, rowid DESC LIMIT ?`,
          )
          .all(roomId, operatorId, limit) as any[])
      : (this.db
          .prepare(
            `SELECT id, room_id, operator_id, player_id, username, body, status, created_at
             FROM chat_messages WHERE room_id = ? AND status = 'visible'
             ORDER BY created_at DESC, rowid DESC LIMIT ?`,
          )
          .all(roomId, limit) as any[]);
    return rows.map((r) => ({ ...r, username: r.username ?? r.player_id }));
  }

  /* ---------- Notifications ---------- */

  insertNotification(n: {
    id: string;
    operatorId: OperatorId;
    playerId: PlayerId;
    type: string;
    title: string;
    body: string;
    data?: string;
    createdAt?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO notifications
         (id, operator_id, player_id, type, title, body, data, created_at)
         VALUES (@id, @operatorId, @playerId, @type, @title, @body, @data, @createdAt)`,
      )
      .run({
        id: n.id,
        operatorId: n.operatorId,
        playerId: n.playerId,
        type: n.type,
        title: n.title,
        body: n.body,
        data: n.data ?? null,
        createdAt: n.createdAt ?? new Date().toISOString(),
      });
  }

  listNotifications(
    operatorId: OperatorId,
    playerId: PlayerId,
    limit = 20,
    before?: string,
  ): any[] {
    if (before) {
      return this.db
        .prepare(
          `SELECT * FROM notifications WHERE operator_id = ? AND player_id = ? AND created_at < ?
           ORDER BY created_at DESC, rowid DESC LIMIT ?`,
        )
        .all(operatorId, playerId, before, limit);
    }
    return this.db
      .prepare(
        `SELECT * FROM notifications WHERE operator_id = ? AND player_id = ?
         ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(operatorId, playerId, limit);
  }

  countUnreadNotifications(operatorId: OperatorId, playerId: PlayerId): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS n FROM notifications WHERE operator_id = ? AND player_id = ? AND read_at IS NULL",
      )
      .get(operatorId, playerId) as { n: number };
    return row.n;
  }

  markNotificationsRead(operatorId: OperatorId, playerId: PlayerId, ids?: string[]): number {
    const now = new Date().toISOString();
    if (ids && ids.length > 0) {
      const placeholders = ids.map(() => "?").join(", ");
      const result = this.db
        .prepare(
          `UPDATE notifications SET read_at = ?
           WHERE operator_id = ? AND player_id = ? AND read_at IS NULL AND id IN (${placeholders})`,
        )
        .run(now, operatorId, playerId, ...ids);
      return result.changes;
    }
    const result = this.db
      .prepare(
        "UPDATE notifications SET read_at = ? WHERE operator_id = ? AND player_id = ? AND read_at IS NULL",
      )
      .run(now, operatorId, playerId);
    return result.changes;
  }

  upsertPushSubscription(s: {
    id: string;
    operatorId: OperatorId;
    playerId: PlayerId;
    endpoint: string;
    p256dh: string;
    auth: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO push_subscriptions (id, operator_id, player_id, endpoint, p256dh, auth)
         VALUES (@id, @operatorId, @playerId, @endpoint, @p256dh, @auth)
         ON CONFLICT(endpoint) DO UPDATE SET
           operator_id = excluded.operator_id,
           player_id = excluded.player_id,
           p256dh = excluded.p256dh,
           auth = excluded.auth`,
      )
      .run({
        id: s.id,
        operatorId: s.operatorId,
        playerId: s.playerId,
        endpoint: s.endpoint,
        p256dh: s.p256dh,
        auth: s.auth,
      });
  }

  deletePushSubscription(endpoint: string): boolean {
    return (
      this.db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(endpoint).changes > 0
    );
  }

  listPushSubscriptions(operatorId: OperatorId, playerId: PlayerId): any[] {
    return this.db
      .prepare("SELECT * FROM push_subscriptions WHERE operator_id = ? AND player_id = ?")
      .all(operatorId, playerId);
  }

  getDeviceToken(token: string): any | undefined {
    return this.db.prepare("SELECT * FROM device_tokens WHERE token = ?").get(token);
  }

  upsertDeviceToken(d: {
    id: string;
    operatorId: OperatorId;
    playerId: PlayerId;
    token: string;
    platform?: string;
    appUpdates?: boolean;
    accountSecurity?: boolean;
    appVersion?: string;
  }): void {
    const existing = this.getDeviceToken(d.token);
    const ownerChanged = Boolean(
      existing && (existing.operator_id !== d.operatorId || existing.player_id !== d.playerId),
    );
    // Keep the player's category preferences across FCM token refreshes, but
    // reset to defaults when the physical device switches accounts.
    const appUpdates =
      d.appUpdates ?? (existing && !ownerChanged ? Boolean(existing.app_updates) : true);
    const accountSecurity =
      d.accountSecurity ?? (existing && !ownerChanged ? Boolean(existing.account_security) : true);
    const appVersion =
      d.appVersion ?? (existing && !ownerChanged ? (existing.app_version ?? null) : null);
    const now = new Date().toISOString();
    this.db.transaction(() => {
      if (ownerChanged) {
        // Never deliver the previous player's queued notifications to the
        // new account signed in on this device.
        this.db
          .prepare(
            "UPDATE push_outbox SET status = 'cancelled', updated_at = ? WHERE token = ? AND status = 'pending'",
          )
          .run(now, d.token);
      }
      this.db
        .prepare(
          `INSERT INTO device_tokens
             (id, operator_id, player_id, token, platform, app_updates, account_security,
              app_version, updated_at)
           VALUES
             (@id, @operatorId, @playerId, @token, @platform, @appUpdates, @accountSecurity,
              @appVersion, @updatedAt)
           ON CONFLICT(token) DO UPDATE SET
             operator_id = excluded.operator_id,
             player_id = excluded.player_id,
             platform = excluded.platform,
             app_updates = excluded.app_updates,
             account_security = excluded.account_security,
             app_version = excluded.app_version,
             updated_at = excluded.updated_at`,
        )
        .run({
          id: d.id,
          operatorId: d.operatorId,
          playerId: d.playerId,
          token: d.token,
          platform: d.platform ?? "android",
          appUpdates: appUpdates ? 1 : 0,
          accountSecurity: accountSecurity ? 1 : 0,
          appVersion,
          updatedAt: now,
        });
    })();
  }

  updateDeviceTokenPrefs(d: {
    token: string;
    operatorId: OperatorId;
    playerId: PlayerId;
    appUpdates?: boolean;
    accountSecurity?: boolean;
    appVersion?: string;
  }): any | null {
    const row = this.getDeviceToken(d.token);
    if (!row || row.operator_id !== d.operatorId || row.player_id !== d.playerId) return null;
    const appUpdates = d.appUpdates === undefined ? row.app_updates : d.appUpdates ? 1 : 0;
    const accountSecurity =
      d.accountSecurity === undefined ? row.account_security : d.accountSecurity ? 1 : 0;
    const appVersion = d.appVersion === undefined ? row.app_version : d.appVersion;
    this.db
      .prepare(
        `UPDATE device_tokens
            SET app_updates = ?, account_security = ?, app_version = ?, updated_at = ?
          WHERE token = ? AND operator_id = ? AND player_id = ?`,
      )
      .run(appUpdates, accountSecurity, appVersion, new Date().toISOString(), d.token, d.operatorId, d.playerId);
    return this.getDeviceToken(d.token) ?? null;
  }

  deleteDeviceToken(token: string): boolean {
    return this.db.transaction(() => {
      this.db
        .prepare(
          "UPDATE push_outbox SET status = 'cancelled', updated_at = ? WHERE token = ? AND status = 'pending'",
        )
        .run(new Date().toISOString(), token);
      return this.db.prepare("DELETE FROM device_tokens WHERE token = ?").run(token).changes > 0;
    })();
  }

  countDeviceTokens(): { total: number; appUpdates: number; accountSecurity: number } {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN app_updates = 1 THEN 1 ELSE 0 END), 0) AS appUpdates,
                COALESCE(SUM(CASE WHEN account_security = 1 THEN 1 ELSE 0 END), 0) AS accountSecurity
           FROM device_tokens`,
      )
      .get() as { total: number; appUpdates: number; accountSecurity: number };
    return row;
  }

  listDeviceTokens(operatorId: OperatorId, playerId: PlayerId): any[] {
    return this.db
      .prepare("SELECT * FROM device_tokens WHERE operator_id = ? AND player_id = ?")
      .all(operatorId, playerId);
  }

  listAllDeviceTokens(): any[] {
    return this.db.prepare("SELECT * FROM device_tokens").all();
  }

  /**
   * Remove push registration data for an account (logout/account deletion).
   * Pending deliveries are cancelled so nothing is sent after consent ends.
   */
  deletePushDataForPlayer(
    operatorId: OperatorId,
    playerId: PlayerId,
  ): { tokens: number; subscriptions: number } {
    return this.db.transaction(() => {
      const now = new Date().toISOString();
      this.db
        .prepare(
          "UPDATE push_outbox SET status = 'cancelled', updated_at = ? WHERE operator_id = ? AND player_id = ? AND status = 'pending'",
        )
        .run(now, operatorId, playerId);
      const tokens = this.db
        .prepare("DELETE FROM device_tokens WHERE operator_id = ? AND player_id = ?")
        .run(operatorId, playerId).changes;
      const subscriptions = this.db
        .prepare("DELETE FROM push_subscriptions WHERE operator_id = ? AND player_id = ?")
        .run(operatorId, playerId).changes;
      return { tokens, subscriptions };
    })();
  }

  /**
   * Account deletion: remove push registrations, in-app notifications and
   * responsible-gaming limits, and anonymise the player row. Financial rows
   * (ledger, bets) are retained for audit/regulatory purposes.
   */
  deletePlayerAccountData(
    operatorId: OperatorId,
    playerId: PlayerId,
  ): { tokens: number; subscriptions: number; notifications: number } {
    return this.db.transaction(() => {
      const push = this.deletePushDataForPlayer(operatorId, playerId);
      const notifications = this.db
        .prepare("DELETE FROM notifications WHERE operator_id = ? AND player_id = ?")
        .run(operatorId, playerId).changes;
      this.db
        .prepare("DELETE FROM player_limits WHERE operator_id = ? AND player_id = ?")
        .run(operatorId, playerId);
      this.db
        .prepare(
          "UPDATE auto_sessions SET status = 'stopped' WHERE operator_id = ? AND player_id = ? AND status = 'active'",
        )
        .run(operatorId, playerId);
      this.db
        .prepare(
          "UPDATE players SET display_name = 'Deleted player', status = 'deleted' WHERE operator_id = ? AND id = ?",
        )
        .run(operatorId, playerId);
      return { ...push, notifications };
    })();
  }

  /* ---------- Push outbox (dedupe + retry) ---------- */

  enqueuePushOutbox(row: {
    id: string;
    dedupeKey: string;
    operatorId: OperatorId;
    playerId: PlayerId;
    token: string;
    category: string;
    template: string;
    route: string;
    eventKey: string;
    nextAttemptAt: number;
    now: string;
  }): boolean {
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO push_outbox
           (id, dedupe_key, operator_id, player_id, token, category, template, route,
            event_key, status, attempts, next_attempt_at, created_at, updated_at)
         VALUES
           (@id, @dedupeKey, @operatorId, @playerId, @token, @category, @template, @route,
            @eventKey, 'pending', 0, @nextAttemptAt, @now, @now)`,
      )
      .run(row);
    return result.changes > 0;
  }

  listDuePushOutbox(nowMs: number, limit = 50): any[] {
    return this.db
      .prepare(
        `SELECT * FROM push_outbox
          WHERE status = 'pending' AND next_attempt_at <= ?
          ORDER BY next_attempt_at ASC, created_at ASC
          LIMIT ?`,
      )
      .all(nowMs, limit);
  }

  getPushOutboxRow(id: string): any | undefined {
    return this.db.prepare("SELECT * FROM push_outbox WHERE id = ?").get(id);
  }

  listPushOutbox(limit = 100): any[] {
    return this.db
      .prepare("SELECT * FROM push_outbox ORDER BY created_at DESC, rowid DESC LIMIT ?")
      .all(limit);
  }

  listPushOutboxForPlayer(operatorId: OperatorId, playerId: PlayerId, limit = 100): any[] {
    return this.db
      .prepare(
        "SELECT * FROM push_outbox WHERE operator_id = ? AND player_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?",
      )
      .all(operatorId, playerId, limit);
  }

  markPushOutboxSent(id: string, nowMs: number): void {
    const now = new Date(nowMs).toISOString();
    this.db
      .prepare(
        `UPDATE push_outbox
            SET status = 'sent', sent_at = ?, updated_at = ?, last_error_code = NULL
          WHERE id = ? AND status = 'pending'`,
      )
      .run(now, now, id);
  }

  markPushOutboxRetry(
    id: string,
    attempts: number,
    nextAttemptAt: number,
    errorCode: string,
    nowMs: number,
  ): void {
    this.db
      .prepare(
        `UPDATE push_outbox
            SET attempts = ?, next_attempt_at = ?, last_error_code = ?, updated_at = ?
          WHERE id = ? AND status = 'pending'`,
      )
      .run(attempts, nextAttemptAt, errorCode, new Date(nowMs).toISOString(), id);
  }

  markPushOutboxDead(id: string, errorCode: string, attempts?: number, nowMs?: number): void {
    this.db
      .prepare(
        `UPDATE push_outbox
            SET status = 'dead',
                last_error_code = ?,
                attempts = COALESCE(?, attempts),
                updated_at = ?
          WHERE id = ? AND status = 'pending'`,
      )
      .run(errorCode, attempts ?? null, new Date(nowMs ?? Date.now()).toISOString(), id);
  }

  countPushOutboxByStatus(): Record<string, number> {
    const rows = this.db
      .prepare("SELECT status, COUNT(*) AS count FROM push_outbox GROUP BY status")
      .all() as Array<{ status: string; count: number }>;
    const out: Record<string, number> = {};
    for (const row of rows) out[row.status] = row.count;
    return out;
  }

  insertAdminAlert(a: {
    id: string;
    type: string;
    severity?: string;
    message: string;
    details?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO admin_alerts (id, type, severity, message, details, created_at)
         VALUES (@id, @type, @severity, @message, @details, @createdAt)`,
      )
      .run({
        id: a.id,
        type: a.type,
        severity: a.severity ?? "info",
        message: a.message,
        details: a.details ?? null,
        createdAt: new Date().toISOString(),
      });
  }

  listAdminAlerts(limit = 50): any[] {
    return this.db
      .prepare("SELECT * FROM admin_alerts ORDER BY created_at DESC, rowid DESC LIMIT ?")
      .all(limit);
  }

  /* ---------- Audit ---------- */

  insertAudit(entry: {
    id: string;
    actor_type: string;
    actor_id?: string;
    action: string;
    entity_type?: string;
    entity_id?: string;
    details?: string;
    prev_hash?: string;
    row_hash?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO audit_log
         (id, at, actor_type, actor_id, action, entity_type, entity_id, details,
          prev_hash, row_hash)
         VALUES (@id, datetime('now'), @actor_type, @actor_id, @action,
          @entity_type, @entity_id, @details, @prev_hash, @row_hash)`,
      )
      .run({
        id: entry.id,
        actor_type: entry.actor_type,
        actor_id: entry.actor_id ?? null,
        action: entry.action,
        entity_type: entry.entity_type ?? null,
        entity_id: entry.entity_id ?? null,
        details: entry.details ?? null,
        prev_hash: entry.prev_hash ?? null,
        row_hash: entry.row_hash ?? null,
      });
  }

  close(): void {
    this.db.close();
  }
}

export { CrashDatabase, DEFAULT_CONFIG };
