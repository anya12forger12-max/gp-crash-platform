import { useState } from "react";
import { motion } from "framer-motion";
import { Chip, Multiplier, Sheet } from "@gp/ui";
import { t } from "../../../i18n/index.js";
import { bandToken, multiplierBand, prefersReducedMotion } from "../prompt4.js";

/**
 * Prompt 4 §8 — the recent-crash strip.
 *
 * Chips use the shared `Multiplier` component so their colours come from the
 * same fixed bands as the canvas and the feed. Only confirmed crashes are
 * passed in; nothing here predicts the next round. Tapping a chip opens a sheet
 * with the round's published commitment and a route to the verifier.
 */
export function HistoryStrip({
  values,
  seedHash,
  onVerify,
}: {
  values: number[];
  seedHash?: string;
  onVerify: () => void;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const reduced = prefersReducedMotion();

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
          values.map((value, index) => (
            <motion.span
              key={`${value}-${index}`}
              initial={reduced ? false : { opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.18 }}
            >
              <Chip
                onClick={() => setSelected(index)}
                className="border-[color-mix(in_srgb,var(--border)_60%,transparent)]"
                style={{ boxShadow: `inset 0 -2px 0 ${bandToken(multiplierBand(value))}` }}
              >
                <Multiplier value={value} size="sm" />
              </Chip>
            </motion.span>
          ))
        )}
      </div>

      <Sheet
        open={selected !== null}
        onClose={() => setSelected(null)}
        title={t("prompt4.roundDetail")}
      >
        {selected !== null ? (
          <div className="flex flex-col gap-3 text-[var(--text-sm)]">
            <div className="flex items-center justify-between">
              <span className="text-[var(--text-muted)]">{t("prompt4.crashedAt")}</span>
              <Multiplier value={values[selected] ?? 1} size="md" crashed />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-[var(--text-muted)]">{t("prompt4.publishedHash")}</span>
              <code className="break-all rounded-[var(--radius-input)] bg-[var(--surface-2)] p-2 text-[var(--text-xs)]">
                {seedHash || t("prompt4.hashPending")}
              </code>
            </div>
            <button
              type="button"
              className="min-h-11 rounded-[var(--radius-input)] bg-brand px-3 font-bold text-white"
              onClick={() => {
                setSelected(null);
                onVerify();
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
