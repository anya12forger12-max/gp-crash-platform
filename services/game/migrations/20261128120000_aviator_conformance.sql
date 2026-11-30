-- up migration
--
-- Aviator conformance override (docs/DECISIONS.md, 2026-11-28). Both changes are
-- additive: existing bets keep the default front panel, and no existing row is
-- rewritten. No users table exists in the game schema, so user_id is a plain
-- uuid exactly like bets.user_id (identity is owned by auth service).
ALTER TABLE bets
  ADD COLUMN panel varchar(1) NOT NULL DEFAULT 'f' CHECK (panel IN ('f', 's'));

CREATE INDEX bets_panel_user_idx ON bets (panel, user_id);

-- One server-side auto-bet session per panel per player, with a combined cap
-- enforced by the application against max_bet. Data is decimal strings (numeric)
-- and uuids; nothing here holds a wallet balance.
CREATE TABLE auto_bet_sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  panel varchar(1) NOT NULL CHECK (panel IN ('f', 's')),
  amount numeric(20,8) NOT NULL,
  auto_cashout numeric(10,2),
  target_multiplier numeric(20,8),
  rounds_total integer NOT NULL CHECK (rounds_total BETWEEN 1 AND 1000),
  rounds_played integer NOT NULL DEFAULT 0,
  rounds_remaining integer NOT NULL CHECK (rounds_remaining >= 0),
  stop_on_loss boolean NOT NULL DEFAULT false,
  stop_profit numeric(20,8),
  -- Alternate web-client naming for the same stop rules, kept as first-class
  -- columns so both request shapes validate and round-trip without coercion.
  balance_below numeric(20,8),
  single_win_above numeric(20,8),
  total_loss_limit numeric(20,8),
  profit numeric(20,8) NOT NULL DEFAULT 0,
  status varchar(16) NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'completed', 'stopped', 'failed')),
  last_round_id uuid,
  accounted_round_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  stopped_at timestamptz
);

CREATE UNIQUE INDEX auto_bet_sessions_one_active_per_panel
  ON auto_bet_sessions (user_id, panel) WHERE status = 'active';
CREATE INDEX auto_bet_sessions_user_idx ON auto_bet_sessions (user_id, created_at DESC);
CREATE INDEX auto_bet_sessions_last_round_idx ON auto_bet_sessions (last_round_id);

-- Append-only transition audits. A trigger rejects UPDATE/DELETE so a failed or
-- retrying writer cannot quietly rewrite history; legal transitions are checked
-- before the row is written by the repository, in the same transaction.
CREATE TABLE round_transition_audit (
  id uuid PRIMARY KEY,
  round_id uuid NOT NULL REFERENCES game_rounds(id) ON DELETE CASCADE,
  from_status varchar(16),
  to_status varchar(16) NOT NULL,
  reason varchar(64),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX round_transition_audit_round_idx ON round_transition_audit (round_id, created_at);

CREATE TABLE auto_session_transition_audit (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES auto_bet_sessions(id) ON DELETE CASCADE,
  from_status varchar(16),
  to_status varchar(16) NOT NULL,
  reason varchar(64),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auto_session_transition_audit_session_idx
  ON auto_session_transition_audit (session_id, created_at);

CREATE FUNCTION gp_reject_audit_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'transition audit is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER round_transition_audit_append_only
  BEFORE UPDATE OR DELETE ON round_transition_audit
  FOR EACH ROW EXECUTE FUNCTION gp_reject_audit_mutation();
CREATE TRIGGER auto_session_transition_audit_append_only
  BEFORE UPDATE OR DELETE ON auto_session_transition_audit
  FOR EACH ROW EXECUTE FUNCTION gp_reject_audit_mutation();

-- down migration
DROP TRIGGER IF EXISTS auto_session_transition_audit_append_only ON auto_session_transition_audit;
DROP TRIGGER IF EXISTS round_transition_audit_append_only ON round_transition_audit;
DROP FUNCTION IF EXISTS gp_reject_audit_mutation();
DROP TABLE IF EXISTS auto_session_transition_audit;
DROP TABLE IF EXISTS round_transition_audit;
DROP TABLE IF EXISTS auto_bet_sessions;
DROP INDEX IF EXISTS bets_panel_user_idx;
ALTER TABLE bets DROP COLUMN IF EXISTS panel;
