import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, InlineMessage, Sheet } from "@gp/ui";
import type { FairnessVerifyResult } from "@gp/shared-types";

import type { RecentRound } from "../../app/store.js";
import { endpoints } from "../../api/client.js";

/**
 * Detail behind a recent-round chip.
 *
 * The commitment is the hash the server published *before* betting closed, so it
 * comes from the round we held at crash time -- never from hashing a seed we learned
 * afterwards. The revealed seed and crash point come from the game service and are
 * used only once the round has settled.
 */
export function RoundDetailSheet({ round, onClose }: { round: RecentRound | null; onClose: () => void }) {
  const navigate = useNavigate();
  const [detail, setDetail] = useState<FairnessVerifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const roundId = round?.roundId;

  useEffect(() => {
    if (!roundId) return;
    let stop = false;
    setDetail(null);
    setError(null);
    void endpoints.fairnessVerify(roundId)
      .then((value) => { if (!stop) setDetail(value); })
      .catch(() => {
        if (!stop) setError("Round details could not be loaded. Try again from the history page.");
      });
    return () => { stop = true; };
  }, [roundId]);

  if (!round) return null;

  return (
    <Sheet open={round !== null} onClose={onClose} title="Round details">
      {error ? <InlineMessage tone="error">{error}</InlineMessage> : null}
      {!detail && !error ? (
        <p className="text-[var(--text-sm)] text-[var(--text-muted)]">Loading the revealed round data…</p>
      ) : null}
      {detail ? (
        <div className="space-y-3 text-[var(--text-sm)]">
          <div className="rounded-lg bg-[var(--surface-2)] p-3">
            <p className="text-xs text-[var(--text-muted)]">Crash point</p>
            <p className="mt-1 text-2xl font-bold text-[var(--text)]" data-testid="round-detail-crash">
              {detail.crashPoint ? `${detail.crashPoint}×` : "Not revealed yet"}
            </p>
          </div>
          <dl className="space-y-2">
            <div>
              <dt className="text-xs text-[var(--text-muted)]">Published commitment (before betting closed)</dt>
              <dd className="break-all font-mono text-xs text-[var(--text-secondary)]" data-testid="round-detail-commitment">
                {round.serverSeedHash ?? "Not available for this round"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">Revealed server seed</dt>
              <dd className="break-all font-mono text-xs text-[var(--text-secondary)]" data-testid="round-detail-server-seed">
                {detail.serverSeed ?? "Not revealed yet"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">Client seed</dt>
              <dd className="break-all font-mono text-xs text-[var(--text-secondary)]" data-testid="round-detail-client-seed">
                {detail.clientSeed}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">Nonce</dt>
              <dd className="font-mono text-xs text-[var(--text-secondary)]" data-testid="round-detail-nonce">
                {detail.nonce}
              </dd>
            </div>
          </dl>
          <p className="text-xs text-[var(--text-muted)]">
            Recompute the hash and crash point in your own browser. Nothing here asks the operator to vouch for itself.
          </p>
          <Button
            fullWidth
            data-testid="round-detail-verify"
            onClick={() => navigate(`/fairness/verify/${encodeURIComponent(round.roundId)}`, {
              state: round.serverSeedHash ? { commitment: round.serverSeedHash } : undefined,
            })}
          >
            Verify this round
          </Button>
        </div>
      ) : null}
    </Sheet>
  );
}
