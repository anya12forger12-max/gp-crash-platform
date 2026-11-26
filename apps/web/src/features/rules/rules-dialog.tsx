import { useEffect, useState } from "react";
import { Dialog, InlineMessage } from "@gp/ui";
import type { GameRules } from "@gp/shared-types";

import { endpoints } from "../../api/client.js";

/**
 * The rules modal the crash screen promises.
 *
 * The PDF calls for a `RulesModal` carrying how-to, RTP and limits, and an API
 * `GET /v1/rules` with the same information. This dialog reads that disclosure
 * from the game service instead of duplicating the numbers in the bundle: an
 * operator changing a limit must not leave the client quoting stale terms.
 *
 * The RTP here is explicitly theoretical. Showing a percentage without its basis
 * would invite players to read it as a promise about their next session, which is
 * both misleading and contrary to the responsible-gaming posture elsewhere in
 * the app. Nothing in this dialog places a bet or moves money.
 */
export function RulesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [rules, setRules] = useState<GameRules | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let stop = false;
    setRules(null);
    setError(null);
    void endpoints.gameRules()
      .then((value) => { if (!stop) setRules(value); })
      .catch(() => {
        if (!stop) setError("The rules could not be loaded. Betting controls are unchanged; try again.");
      });
    return () => { stop = true; };
  }, [open]);

  return (
    <Dialog open={open} onClose={onClose} title="Crash rules & RTP">
      {error ? <InlineMessage tone="error">{error}</InlineMessage> : null}
      {!rules && !error ? (
        <p className="text-[var(--text-sm)] text-[var(--text-muted)]">Loading the published rules…</p>
      ) : null}
      {rules ? (
        <div className="max-h-[70vh] space-y-3 overflow-y-auto pr-1 text-[var(--text-sm)]">
          <p className="text-[var(--text-secondary)]">{rules.summary}</p>

          <section aria-labelledby="rules-how-to">
            <h3 id="rules-how-to" className="font-bold text-[var(--text)]">How to play</h3>
            <ol className="mt-1 list-decimal space-y-1 pl-5 text-[var(--text-secondary)]">
              {rules.howToPlay.map((step) => <li key={step}>{step}</li>)}
            </ol>
          </section>

          <section aria-labelledby="rules-rtp" data-testid="rules-rtp">
            <h3 id="rules-rtp" className="font-bold text-[var(--text)]">Return to player</h3>
            <p className="mt-1 text-[var(--text-secondary)]">
              Declared theoretical RTP: <strong className="text-[var(--text)]">{rules.rtp.declared}%</strong>.
              House edge: {rules.rtp.houseEdge}. {rules.rtp.basis}
            </p>
          </section>

          <section aria-labelledby="rules-limits" data-testid="rules-limits">
            <h3 id="rules-limits" className="font-bold text-[var(--text)]">Limits</h3>
            <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-[var(--text-secondary)]">
              <dt>Minimum stake</dt><dd className="text-right font-semibold text-[var(--text)]">{rules.limits.minBet}</dd>
              <dt>Maximum stake</dt><dd className="text-right font-semibold text-[var(--text)]">{rules.limits.maxBet}</dd>
              <dt>Maximum payout</dt><dd className="text-right font-semibold text-[var(--text)]">{rules.limits.maxPayout}</dd>
              <dt>Auto cash-out</dt>
              <dd className="text-right font-semibold text-[var(--text)]">
                {rules.limits.autoCashoutMin}×–{rules.limits.autoCashoutMax}×
              </dd>
            </dl>
          </section>

          <section aria-labelledby="rules-fairness">
            <h3 id="rules-fairness" className="font-bold text-[var(--text)]">Provably fair</h3>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-[var(--text-secondary)]">
              <li>{rules.fairness.algorithm}</li>
              <li>{rules.fairness.commitment}</li>
              <li>{rules.fairness.derivation}</li>
              <li>{rules.fairness.reveal}</li>
            </ul>
          </section>

          <p className="rounded-lg bg-[var(--surface-2)] p-2 text-[var(--text-xs)] text-[var(--text-muted)]">
            {rules.responsibleGaming}
          </p>
        </div>
      ) : null}
    </Dialog>
  );
}
