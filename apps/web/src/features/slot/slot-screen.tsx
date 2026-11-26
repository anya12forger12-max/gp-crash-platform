import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { AmountInput, Badge, Button, Card, Money, SectionTitle } from "@gp/ui";

import { ApiError, endpoints, type InstantBetResult } from "../../api/client.js";
import { newIdempotencyKey } from "../../realtime/socket.js";
import { balanceUpdated, type AppDispatch, type RootState } from "../../app/store.js";
import { ART, SceneBackdrop } from "../../components/visual-system.js";
import { Apple, Bell, Cherry, CircleHelp, Citrus, Grape, LoaderCircle, Skull, Sparkles, Trophy } from "lucide-react";

/**
 * Reel Slots: immersive 2077 gaming experience.
 *
 * Full-screen futuristic neon arcade with animated reels, premium controls,
 * and cinematic win animations. All game logic preserved — server authoritative.
 */

const SYMBOL_LABELS: Record<number, string> = {
  0: "skull",
  1: "cherry",
  2: "lemon",
  3: "orange",
  4: "grape",
  5: "bell",
  6: "star",
  7: "seven",
};

/** Vector reel glyphs — no emoji or external image is used as game artwork. */
const SYMBOL_ICONS = [Skull, Cherry, Citrus, Apple, Grape, Bell, Sparkles] as const;
const SYMBOL_TONES = [
  "text-[var(--text)]",
  "text-[var(--pink)]",
  "text-[var(--gold)]",
  "text-[var(--warning)]",
  "text-[var(--purple)]",
  "text-[var(--cyan)]",
  "text-[var(--success)]",
] as const;

function SlotGlyph({ index, size = 34 }: { index: number; size?: number }) {
  if (index === 7) {
    return <span className="font-display font-black leading-none text-[var(--gold)] drop-shadow-[0_0_12px_color-mix(in_srgb,var(--gold)_55%,transparent)]" style={{ fontSize: size }}>7</span>;
  }
  const Icon = SYMBOL_ICONS[index as 0] ?? CircleHelp;
  return <Icon size={size} strokeWidth={1.7} className={SYMBOL_TONES[index as 0] ?? "text-[var(--text-muted)]"} aria-hidden />;
}

const PAYTABLE: { indices?: number[]; label: string; multiplier: string }[] = [
  { indices: [7, 7, 7], label: "Triple seven", multiplier: "50×" },
  { indices: [6, 6, 6], label: "Triple star", multiplier: "25×" },
  { indices: [5, 5, 5], label: "Triple bell", multiplier: "15×" },
  { indices: [4, 4, 4], label: "Triple grape", multiplier: "10×" },
  { indices: [3, 3, 3], label: "Triple orange", multiplier: "8×" },
  { indices: [2, 2, 2], label: "Triple lemon", multiplier: "5×" },
  { indices: [1, 1, 1], label: "Triple cherry", multiplier: "3×" },
  { label: "Any two match", multiplier: "1.5×" },
];

function refusalMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return err instanceof Error ? err.message : "the spin could not be placed";
}

export function SlotScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const user = useSelector((s: RootState) => s.session.user);
  const currency = useSelector((s: RootState) => s.session.currency);
  const online = useSelector((s: RootState) => s.session.online);
  const balance = useSelector((s: RootState) => s.session.balance);

  const [amount, setAmount] = useState("10");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<InstantBetResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [spinning, setSpinning] = useState(false);

  const amountValid = useMemo(() => {
    const n = Number(amount);
    return Number.isFinite(n) && n > 0;
  }, [amount]);

  const drawn = result?.outcome.detail?.symbols as number[] | null;
  const multiplier = result?.outcome.multiplier ?? "1";
  const payout = result?.outcome.payout ?? "0";
  const status = result?.outcome.status ?? null;

  async function spin(): Promise<void> {
    if (!amountValid) {
      setError("Enter a stake greater than zero.");
      return;
    }
    if (!user?.id) {
      setError("Your session is not ready yet; sign in again.");
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    setSpinning(true);
    try {
      const res = await endpoints.placeInstantBet("slot", {
        userId: user.id,
        amount,
        idempotencyKey: newIdempotencyKey(),
      });
      // Small delay for spin animation
      await new Promise((r) => setTimeout(r, 1200));
      setResult(res);
      if (res.balance) dispatch(balanceUpdated(res.balance));
    } catch (err) {
      setError(refusalMessage(err));
    } finally {
      setBusy(false);
      setSpinning(false);
    }
  }

  const isWin = status === "won";

  return (
    <div className="relative min-h-screen overflow-hidden bg-[var(--bg)]">
      <SceneBackdrop artwork={ART.slot} scrim="strong" opacity={0.4} />

      {/* HUD Bar */}
      <header className="relative z-10 flex items-center justify-between gap-1 border-b border-[var(--hairline)] bg-[color-mix(in_srgb,var(--bg)_80%,transparent)] px-2 py-3 backdrop-blur-xl sm:gap-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-1 sm:gap-3">
          <Link
            to="/"
            className="flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-[var(--text-muted)] transition hover:text-[var(--text)] sm:px-3 sm:text-sm"
          >
            ← Lobby
          </Link>
          <div className="h-4 w-px bg-[color-mix(in_srgb,var(--text)_10%,transparent)]" />
          <h1 className="truncate font-display text-sm font-extrabold tracking-tight text-[var(--text)] sm:text-lg">
            REEL SLOTS
          </h1>
          <span className="rounded-full bg-[color-mix(in_srgb,var(--cyan)_10%,transparent)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[var(--cyan)]">
            Demo
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:gap-4">
          <div className="flex items-center gap-1 rounded-lg border border-[var(--hairline)] bg-[color-mix(in_srgb,var(--text)_5%,transparent)] px-2 py-1.5 sm:gap-2 sm:px-3">
            <span className="hidden text-xs text-[var(--text-muted)] sm:inline">Balance</span>
            <Money value={balance} currency={currency} size="sm" sign="none" className="font-bold text-[var(--gold)]" />
          </div>
          <Link
            to="/fairness"
            className="hidden text-xs text-[var(--text-muted)] transition hover:text-[var(--cyan)] sm:inline"
          >
            Fair
          </Link>
        </div>
      </header>

      {/* Main Game Area */}
      <main className="relative z-10 flex flex-col items-center gap-6 px-4 py-8">
        {/* Slot Machine */}
        <div className="w-full max-w-md">
          {/* Machine frame */}
          <div className="relative overflow-hidden rounded-3xl border border-[var(--hairline)] bg-[var(--surface)] p-6 shadow-2xl">
            <div className="absolute inset-0 bg-gradient-to-b from-[color-mix(in_srgb,var(--cyan)_5%,transparent)] to-transparent" />
            <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[var(--cyan)] to-transparent" />

            <SectionTitle>Reels</SectionTitle>

            {/* Reels */}
            <div className="mt-6 flex items-center justify-center gap-3">
              {[0, 1, 2].map((reel) => (
                <div
                  key={reel}
                  className="relative"
                  data-testid={`reel-${reel}`}
                >
                  <div
                    className={`flex h-24 w-24 items-center justify-center rounded-2xl border-2 text-4xl font-bold transition-all duration-300 ${
                      spinning
                        ? "border-[color-mix(in_srgb,var(--cyan)_50%,transparent)] bg-[color-mix(in_srgb,var(--cyan)_10%,transparent)] animate-pulse"
                        : isWin && drawn?.[reel] === 7
                          ? "border-[var(--gold)] bg-[color-mix(in_srgb,var(--gold)_20%,transparent)] shadow-[0_0_30px_rgba(216,181,106,0.3)]"
                          : "border-[var(--hairline)] bg-[var(--bg)]"
                    }`}
                    style={{
                      background:
                        drawn?.[reel] != null && drawn[reel] === 7
                          ? "linear-gradient(135deg, rgba(216,181,106,0.2), rgba(216,181,106,0.05))"
                          : drawn?.[reel] != null
                            ? "linear-gradient(135deg, rgba(0,229,255,0.1), rgba(0,229,255,0.02))"
                            : undefined,
                    }}
                  >
                    {spinning ? (
                      <LoaderCircle size={34} className="animate-spin text-[var(--cyan)]" aria-hidden />
                    ) : drawn?.[reel] != null ? (
                      <SlotGlyph index={drawn[reel]!} size={38} />
                    ) : (
                      <CircleHelp size={30} className="opacity-30" aria-hidden />
                    )}
                  </div>
                  <span className="mt-2 block text-center text-xs text-[var(--text-muted)]">
                    {drawn?.[reel] != null ? SYMBOL_LABELS[drawn[reel]!] : "—"}
                  </span>
                </div>
              ))}
            </div>

            {/* Machine base */}
            <div className="mt-4 h-1 rounded-full bg-gradient-to-r from-transparent via-[color-mix(in_srgb,var(--cyan)_30%,transparent)] to-transparent" />
          </div>
        </div>

        {/* Controls */}
        <div className="w-full max-w-md">
          <Card className="border-[var(--hairline)] bg-[color-mix(in_srgb,var(--surface)_80%,transparent)] p-4 backdrop-blur-xl">
            <AmountInput value={amount} onChange={setAmount} min="1" currency={currency} disabled={busy} />
            <p className="mt-2 text-sm text-[var(--text-muted)]" data-testid="stake">
              Stake {amount} {currency}
            </p>
            <Button
              className="mt-3 w-full"
              onClick={() => void spin()}
              loading={busy}
              disabled={!amountValid || !online}
              data-testid="spin"
              style={{
                background: "linear-gradient(135deg, var(--pink), var(--purple))",
                boxShadow: "0 0 30px rgba(255, 45, 170, 0.3)",
              }}
            >
              {busy ? "Spinning…" : "SPIN"}
            </Button>
            {!online ? (
              <p className="mt-2 text-xs text-[var(--text-muted)]">
                You are offline. A spin needs the server, because the server draws the reels.
              </p>
            ) : null}
          </Card>
        </div>

        {/* Error */}
        {error ? (
          <div className="w-full max-w-md rounded-xl border border-[color-mix(in_srgb,var(--danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] p-3 text-sm text-[var(--danger)]" role="alert">
            {error}
          </div>
        ) : null}

        {/* Result */}
        {result ? (
          <div
            className={`w-full max-w-md rounded-2xl border p-4 transition-all duration-500 ${
              isWin
                ? "border-[color-mix(in_srgb,var(--success)_30%,transparent)] bg-[color-mix(in_srgb,var(--success)_5%,transparent)] shadow-[0_0_40px_rgba(34,197,94,0.15)]"
                : "border-[var(--hairline)] bg-[color-mix(in_srgb,var(--surface)_50%,transparent)]"
            }`}
            data-testid="result"
          >
            <div className="flex items-center justify-between">
              <SectionTitle action={
                <Badge tone={isWin ? "success" : "neutral"}>
                  {isWin ? "You won" : "No win"}
                </Badge>
              }>
                Result
              </SectionTitle>
            </div>
            <div className="mt-3 flex items-center gap-4">
              <div
                className={`grid h-14 w-14 place-items-center rounded-2xl text-3xl ${
                  isWin ? "bg-[color-mix(in_srgb,var(--success)_10%,transparent)] ring-2 ring-[color-mix(in_srgb,var(--success)_30%,transparent)]" : "bg-[color-mix(in_srgb,var(--text)_5%,transparent)]"
                }`}
                data-testid="first-symbol"
              >
                {drawn?.[0] != null ? <SlotGlyph index={drawn[0]} size={30} /> : <CircleHelp size={28} className="opacity-40" aria-hidden />}
              </div>
              <div className="flex-1">
                <p className="font-semibold text-[var(--text)]">
                  {drawn != null ? "Three reels spun" : "Spin"}
                </p>
                <p className="text-sm text-[var(--text-muted)]">
                  {isWin ? (
                    <>
                      Paid <Money value={payout} currency={currency} /> at{" "}
                      <span className="font-bold text-[var(--success)]">{Number(multiplier).toFixed(2)}×</span>
                    </>
                  ) : (
                    <>Stake lost — the reels didn't line up.</>
                  )}
                </p>
              </div>
              {isWin && (
                <Trophy size={30} className="animate-bounce text-[var(--success)]" aria-hidden />
              )}
            </div>
            {status === "won" && !result.payoutDelivered ? (
              <p role="alert" className="mt-3 text-sm text-[var(--danger)]">
                The win was recorded but the payout did not reach your wallet yet. It is logged for
                reconciliation — contact support if the balance does not update.
              </p>
            ) : null}
          </div>
        ) : null}

        {/* Paytable */}
        <div className="w-full max-w-md">
          <Card className="border-[var(--hairline)] bg-[color-mix(in_srgb,var(--surface)_50%,transparent)] p-4">
            <SectionTitle>Paytable</SectionTitle>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {PAYTABLE.map((row) => (
                  <div
                    key={row.label}
                    aria-label={`${row.label}: ${row.multiplier}`}
                    className="flex min-h-11 items-center justify-between gap-2 rounded-[var(--radius-input)] bg-[color-mix(in_srgb,var(--text)_6%,transparent)] px-3 py-2 text-[var(--text-xs)]"
                  >
                    {row.indices ? (
                      <span className="flex items-center gap-1.5">
                        {row.indices.map((index, i) => <SlotGlyph key={i} index={index} size={17} />)}
                      </span>
                    ) : (
                      <span className="text-[var(--text-muted)]">{row.label}</span>
                    )}
                    <span className="font-bold text-[var(--gold)]">{row.multiplier}</span>
                  </div>
              ))}
            </div>
          </Card>
        </div>
      </main>
    </div>
  );
}
