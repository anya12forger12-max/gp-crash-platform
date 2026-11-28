import type { ReactNode } from "react";
import { Button, Dialog } from "@gp/ui";

/**
 * In-game tutorial and rules, ported from the legacy Aviator client into the
 * player app. The legacy screen buried this behind a header menu that the
 * canonical SPA never had; keeping it here means a player can understand the
 * round before risking a stake without leaving the table.
 *
 * The copy always describes the canonical server-authoritative contract: the
 * client mirrors the result, the server settles, and the committed seed and
 * nonce can be checked after the round. Nothing here promises a payout.
 *
 * Crash remains the default so existing callers render exactly the same copy;
 * other games supply their own title, steps and rules through props.
 */
export interface GameGuideProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  eyebrow?: string;
  howToPlay?: string[];
  rules?: string[];
  /** Pass null to omit the fairness note entirely. */
  footer?: ReactNode;
}

const DEFAULT_TITLE = "How to play Crash";
const DEFAULT_HOW_TO_PLAY = [
  "Set your stake, then place it while the round is waiting.",
  "Watch the multiplier climb. Cash out before the plane flies away.",
  "Your payout is the stake multiplied by the multiplier at cash-out, settled by the server.",
];
const DEFAULT_RULES = [
  "You can run two stakes in the same round, each with its own cash-out.",
  "Auto cash-out exits at your chosen multiplier; Auto Play repeats a set number of rounds with stop conditions.",
  "Keyboard: press C while a live bet is active to cash it out; the button does the same thing.",
  "Recent crash points are shown above the table; tap one to check provable fairness.",
  "The server commits to a seed hash before every round and reveals the seed afterwards.",
  "The house edge is 1%. Outcomes are random and cannot be influenced by the device.",
  "Only confirmed server results change your balance. A lost stake is settled when the round crashes.",
  "Play responsibly: limits, cooling-off and self-exclusion are under Play Responsibly. 18+ only.",
];

export function GameGuide({
  open,
  onClose,
  title = DEFAULT_TITLE,
  eyebrow,
  howToPlay = DEFAULT_HOW_TO_PLAY,
  rules = DEFAULT_RULES,
  footer = (
    <p className="rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] p-3 text-[var(--text-muted)]">
      Need the math? Open <strong>Provably Fair</strong> from the menu to verify a round with the
      published seed, client seed and nonce.
    </p>
  ),
}: GameGuideProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      actions={
        <Button fullWidth onClick={onClose} data-testid="guide-close-action">
          Got it
        </Button>
      }
    >
      <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto pr-1 text-[var(--text-sm)] text-[var(--text)]">
        {eyebrow ? (
          <p className="text-[var(--text-xs)] font-bold uppercase tracking-wide text-[var(--text-muted)]">
            {eyebrow}
          </p>
        ) : null}
        <section data-testid="guide-how-to-play">
          <h3 className="mb-1 font-bold uppercase tracking-wide text-[var(--accent)]">How to play</h3>
          <ol className="list-inside list-decimal space-y-1">
            {howToPlay.map((step, i) => (
              <li key={`step-${i}`}>{step}</li>
            ))}
          </ol>
        </section>

        <section data-testid="guide-rules">
          <h3 className="mb-1 font-bold uppercase tracking-wide text-[var(--accent)]">Game rules</h3>
          <ul className="list-inside list-disc space-y-1">
            {rules.map((rule, i) => (
              <li key={`rule-${i}`}>{rule}</li>
            ))}
          </ul>
        </section>

        {footer}
      </div>
    </Dialog>
  );
}
