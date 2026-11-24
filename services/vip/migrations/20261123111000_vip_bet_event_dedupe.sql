-- up migration
-- bet.settled is delivered at least once: the game outbox deliberately replays
-- it, and a consumer can die between XREADGROUP and XACK. VIP previously added
-- wagered/rakeback on every delivery, so a replay minted spendable coins from
-- no play. The dedupe key and the accrual now move in one transaction.
CREATE TABLE vip_bet_events (
  bet_id text PRIMARY KEY,
  user_id text NOT NULL,
  amount numeric(20,8) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- down migration
DROP TABLE vip_bet_events;
