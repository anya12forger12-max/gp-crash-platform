import { useEffect, useState } from "react";
import { X } from "lucide-react";

/**
 * First-time user onboarding.
 *
 * Shown once (until the player marks the steps complete). Progress is
 * persisted in localStorage, matching the boot-sequence pattern
 * (neo-boot-seen-v1). "Skip for now" leaves the flag unset; "Finish"
 * marks the onboarding complete so it never shows again.
 */
export const ONBOARDING_SEEN_KEY = "neo-onboarding-seen-v1";

export function hasCompletedOnboarding(): boolean {
  try {
    return globalThis.localStorage?.getItem(ONBOARDING_SEEN_KEY) === "1";
  } catch {
    return true;
  }
}

export function markOnboardingComplete(): void {
  try {
    globalThis.localStorage?.setItem(ONBOARDING_SEEN_KEY, "1");
  } catch {
    // Storage unavailable (private mode): the tour simply will not persist.
  }
}

export function restartOnboarding(): void {
  try {
    globalThis.localStorage?.removeItem(ONBOARDING_SEEN_KEY);
  } catch {
    // Ignore storage failures.
  }
}

interface OnboardingStep {
  id: string;
  title: string;
  text: string;
  route?: string;
}

const STEPS: readonly OnboardingStep[] = [
  {
    id: "welcome",
    title: "Welcome to NeonVegas",
    text: "A hybrid gaming platform: play neon crash, roulette, blackjack, poker and slots against a server-authoritative backend, with provable fairness, wallet and history.",
  },
  {
    id: "dashboard",
    title: "Your main dashboard",
    text: "The dashboard gives you your account at a glance, every feature you can open, and your latest recorded activity.",
    route: "/dashboard",
  },
  {
    id: "navigation",
    title: "Navigation",
    text: "Use the menu button for grouped navigation, the bottom bar for the five main sections, and the breadcrumbs above each page.",
    route: "/dashboard",
  },
  {
    id: "search",
    title: "Global search",
    text: "Press Ctrl/⌘+K anywhere to search commands, pages and features.",
    route: "/dashboard",
  },
  {
    id: "games",
    title: "Games",
    text: "Open the games floor to search, filter and recommend games, or jump straight into a game room.",
    route: "/discover",
  },
  {
    id: "account",
    title: "Account",
    text: "Manage your profile, wallet, bet history, notifications and settings.",
    route: "/profile",
  },
  {
    id: "trust",
    title: "Security and trust",
    text: "Provably fair disclosure, play responsibly limits and legal documents are one tap away.",
    route: "/fairness",
  },
];

/** Gate shown once; listens for the restart event set by the dashboard. */
export function OnboardingGate() {
  const [open, setOpen] = useState(() => !hasCompletedOnboarding());

  useEffect(() => {
    const onRestart = () => setOpen(true);
    window.addEventListener("neo-onboarding-restart", onRestart);
    return () => window.removeEventListener("neo-onboarding-restart", onRestart);
  }, []);

  if (!open) return null;
  return <OnboardingModal onClose={() => setOpen(false)} />;
}

function OnboardingModal({ onClose }: { onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const step = STEPS[index] as OnboardingStep;

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center">
      <button
        type="button"
        aria-label="Close onboarding"
        onClick={onClose}
        className="absolute inset-0 bg-black/65"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="First-time onboarding"
        className="glass relative mx-3 w-full max-w-lg overflow-hidden rounded-2xl border shadow-2xl"
      >
        <div className="holo-scan" aria-hidden />
        <div className="flex items-center justify-between gap-3 border-b border-[var(--hairline)] px-5 py-4">
          <p className="text-[var(--text-xs)] font-bold uppercase tracking-[0.16em] text-[var(--text-muted)]">
            Step {index + 1} of {STEPS.length}
          </p>
          <button
            type="button"
            aria-label="Close onboarding"
            onClick={onClose}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-2)]"
          >
            <X size={17} aria-hidden />
          </button>
        </div>
        <div className="p-5">
          <h2 className="text-[var(--text-lg)] font-bold text-[var(--text)]">{step.title || ""}</h2>
          <p className="mt-2 text-[var(--text-sm)] text-[var(--text-muted)]">{step.text || ""}</p>
          {step.route ? (
            <p className="mt-2 text-[var(--text-xs)] text-[var(--text-muted)]">
              The route is <code>{step.route || ""}</code> (deep links open it directly).
            </p>
          ) : null}
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-[var(--hairline)] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 rounded-[var(--radius-input)] border border-[var(--hairline)] px-4 text-[var(--text-sm)] font-bold text-[var(--text)] transition-colors hover:bg-[var(--surface-2)]"
          >
            Skip for now
          </button>
          {index < STEPS.length - 1 ? (
            <button
              type="button"
              onClick={() => setIndex((i: number) => Math.min(i + 1, STEPS.length - 1))}
              className="min-h-11 rounded-[var(--radius-input)] bg-brand px-4 font-bold text-white"
            >
              Continue
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                markOnboardingComplete();
                onClose();
              }}
              className="min-h-11 rounded-[var(--radius-input)] bg-brand px-4 font-bold text-white"
            >
              Finish
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
