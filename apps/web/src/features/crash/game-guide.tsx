import { Button, Dialog } from "@gp/ui";

/**
 * In-game tutorial and rules, ported from the legacy Aviator client into the
 * player app. The legacy screen buried this behind a header menu that the
 * canonical SPA never had; keeping it here means a player can understand the
 * round before risking a stake without leaving the crash table.
 *
 * The copy deliberately describes the canonical server-authoritative contract:
 * the client mirrors the multiplier, the server settles, and the provably fair
 * seed hash can be checked after the round. Nothing here promises a payout.
 */
export function GameGuide({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="How to play Crash"
      actions={
        <Button fullWidth onClick={onClose} data-testid="guide-close-action">
          Got it
        </Button>
      }
    >
      <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto pr-1 text-[var(--text-sm)] text-[var(--text)]">
        <section data-testid="guide-how-to-play">
          <h3 className="mb-1 font-bold uppercase tracking-wide text-[var(--accent)]">How to play</h3>
          <ol className="list-inside list-decimal space-y-1">
            <li>Set your stake, then place it while the round is waiting.</li>
            <li>Watch the multiplier climb. Cash out before the plane flies away.</li>
            <li>Your payout is the stake multiplied by the multiplier at cash-out, settled by the server.</li>
          </ol>
        </section>

        <section data-testid="guide-rules">
          <h3 className="mb-1 font-bold uppercase tracking-wide text-[var(--accent)]">Game rules</h3>
          <ul className="list-inside list-disc space-y-1">
            <li>You can run two stakes in the same round, each with its own cash-out.</li>
            <li>Auto cash-out exits at your chosen multiplier; Auto Play repeats a set number of rounds with stop conditions.</li>
            <li>Recent crash points are shown above the table; tap one to check provable fairness.</li>
            <li>The server commits to a seed hash before every round and reveals the seed afterwards.</li>
            <li>The house edge is 1%. Outcomes are random and cannot be influenced by the device.</li>
            <li>Only confirmed server results change your balance. A lost stake is settled when the round crashes.</li>
            <li>Play responsibly: limits, cooling-off and self-exclusion are under Play Responsibly. 18+ only.</li>
          </ul>
        </section>

        <p className="rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] p-3 text-[var(--text-muted)]">
          Need the math? Open <strong>Provably Fair</strong> from the menu to verify a round with the published seed,
          client seed and nonce.
        </p>
      </div>
    </Dialog>
  );
}
