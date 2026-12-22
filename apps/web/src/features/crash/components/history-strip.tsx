import { useState } from "react";
import { motion } from "framer-motion";
import { Chip, Multiplier, Sheet } from "@gp/ui";
import { t } from "../../../i18n/index.js";
import { bandToken, multiplierBand, prefersReducedMotion } from "../prompt4.js";

/** A confirmed crash; fairness fields are present only after a settled reveal. */
export interface HistoryRound {
  value: number;
  roundId?: string;
  seedHash?: string;
  revealedSeed?: string;
  clientSeed?: string;
  nonce?: number;
}

export type HistoryValue = number | HistoryRound;

function roundFor(value: HistoryValue): HistoryRound {
  return typeof value === "number" ? { value } : value;
}

/**
 * Prompt 4 §8 — recent-crash strip.
 *
 * Chips use shared multiplier bands. Only confirmed server outcomes are shown.
 * When a settled `round.revealed` frame supplied the deciding tuple, its own
 * per-round commitment and revealed seed are shown rather than whichever round
 * happens to be in progress. Number-only history remains backwards compatible.
 */
export function HistoryStrip({
  values,
  seedHash,
  onVerify,
}: {
  values: HistoryValue[];
  seedHash?: string;
  onVerify: (round: HistoryRound) => void;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const reduced = prefersReducedMotion();
  const selectedRound = selected === null ? null : roundFor(values[selected] ?? 1);

  return (
    <>
      <div
        className="no-scrollbar -mx-3 flex items-center gap-2 overflow-x-auto px-3"
        data-testid="history-strip"
        aria-label={t("prompt4.historyLabel")}
      >
        {values.length === 0 ? (
          <span className="py-1 text-[var(--text-xs)] text-[var(--text-muted)]">
            {t("prompt4.historyEmpty")}
          </span>
        ) : (
          values.map((value, index) => {
            const round = roundFor(value);
            return (
              <motion.span
                key={`${round.roundId ?? round.value}-${index}`}
                initial={reduced ? false : { opacity: 0, x: -8 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.18 }}
              >
                <Chip
                  onClick={() => setSelected(index)}
                  className="border-[color-mix(in_srgb,var(--border)_60%,transparent)]"
                  style={{ boxShadow: `inset 0 -2px 0 ${bandToken(multiplierBand(round.value))}` }}
                >
                  <Multiplier value={round.value} size="sm" />
                </Chip>
              </motion.span>
            );
          })
        )}
      </div>

      <Sheet
        open={selectedRound !== null}
        onClose={() => setSelected(null)}
        title={t("prompt4.roundDetail")}
      >
        {selectedRound ? (
          <div className="flex flex-col gap-3 text-[var(--text-sm)]">
            {selectedRound.roundId ? (
              <div className="flex flex-col gap-1">
                <span className="text-[var(--text-muted)]">Round</span>
                <code className="break-all rounded-[var(--radius-input)] bg-[var(--surface-2)] p-2 text-[var(--text-xs)]">
                  {selectedRound.roundId}
                </code>
              </div>
            ) : null}
            <div className="flex items-center justify-between">
              <span className="text-[var(--text-muted)]">{t("prompt4.crashedAt")}</span>
              <Multiplier value={selectedRound.value} size="md" crashed />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-[var(--text-muted)]">{t("prompt4.publishedHash")}</span>
              <code
                data-testid="history-seed-hash"
                className="break-all rounded-[var(--radius-input)] bg-[var(--surface-2)] p-2 text-[var(--text-xs)]"
              >
                {selectedRound.seedHash || seedHash || t("prompt4.hashPending")}
              </code>
            </div>
            {selectedRound.revealedSeed ? (
              <div className="flex flex-col gap-1">
                <span className="text-[var(--text-muted)]">Revealed server seed</span>
                <code
                  data-testid="history-revealed-seed"
                  className="break-all rounded-[var(--radius-input)] bg-[var(--surface-2)] p-2 text-[var(--text-xs)]"
                >
                  {selectedRound.revealedSeed}
                </code>
              </div>
            ) : null}
            {selectedRound.clientSeed ? (
              <div className="flex flex-col gap-1">
                <span className="text-[var(--text-muted)]">Client seed</span>
                <code className="break-all rounded-[var(--radius-input)] bg-[var(--surface-2)] p-2 text-[var(--text-xs)]">
                  {selectedRound.clientSeed}
                </code>
                {selectedRound.nonce !== undefined ? (
                  <span className="text-[var(--text-xs)] text-[var(--text-muted)]">Nonce {selectedRound.nonce}</span>
                ) : null}
              </div>
            ) : null}
            <button
              type="button"
              className="min-h-11 rounded-[var(--radius-input)] bg-brand px-3 font-bold text-white"
              onClick={() => {
                setSelected(null);
                onVerify(selectedRound);
              }}
            >
              {t("prompt4.verifyThisRound")}
            </button>
          </div>
        ) : null}
      </Sheet>
    </>
  );
}
