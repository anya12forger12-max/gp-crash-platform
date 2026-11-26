import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { scrollToId } from "@gp/ui";
import { CasinoNav } from "../casino/casino-nav.js";
import { CasinoHero } from "../casino/casino-hero.js";
import { GamesGallery, LiveCasinoTicker, Promotions } from "../casino/casino-arena.js";
import { VipsSection } from "../casino/casino-vip.js";

/** Router still imports the old name; keep it as an alias for the renamed screen. */
export { LandingScreen as PublicHome };

/**
 * LandingScreen — the premium Las Vegas casino front door.
 *
 * Stage design only: midnight-lounge backdrop, neon sign, gold-gradient
 * headline, glass jackpot readout, floor / promotions / club sections and a
 * demo toast. Every game action here is simulated demo play with fictional
 * credits; nothing in this screen places a real bet or moves real money.
 */
export function LandingScreen() {
  const navigate = useNavigate();
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3000);
  }, []);

  const joinClub = () => {
    // The landing screen unmounts on navigation, so pass the demo disclaimer
    // through router state for the register screen to render.
    navigate("/register", {
      state: { notice: "The Club opens after sign-up in this demo build — no real-money commitment required." },
    });
  };

  return (
    <div className="min-h-full bg-[var(--casino-velvet)] text-[var(--casino-ink)]">
      <CasinoNav />

      <CasinoHero onExploreGames={() => scrollToId("games")} onJoinClub={joinClub} />

      <main>
        <LiveCasinoTicker />
        <GamesGallery
          onDemo={(game) => showToast(`Demo play — ${game.name}: simulated credits only, no real money.`)}
        />
        <Promotions />
        <VipsSection onJoinClub={joinClub} />
      </main>

      <footer className="border-t border-[color-mix(in_srgb,var(--casino-gold)_20%,transparent)] px-3 py-8">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[var(--text-xs)] text-[var(--casino-ink-soft)]">Aviator · The City of Lights. Play responsibly. 18+ only.</p>
          <div className="flex flex-wrap gap-4">
            <Link to="/legal/terms" className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center text-[var(--text-xs)] text-[var(--casino-ink-soft)] hover:text-[var(--casino-gold-bright)]">
              Terms of Service
            </Link>
            <Link to="/legal/privacy" className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center text-[var(--text-xs)] text-[var(--casino-ink-soft)] hover:text-[var(--casino-gold-bright)]">
              Privacy Policy
            </Link>
            <Link to="/legal/disclaimer" className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center text-[var(--text-xs)] text-[var(--casino-ink-soft)] hover:text-[var(--casino-gold-bright)]">
              Disclaimer
            </Link>
            <Link to="/legal/refund-cancellation" className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center text-[var(--text-xs)] text-[var(--casino-ink-soft)] hover:text-[var(--casino-gold-bright)]">
              Refund &amp; Cancellation
            </Link>
            {/* Both surfaces require a session per 06_FRONTEND.md. Point public
                visitors at the public legal copy instead of the auth gate. */}
            <Link to="/legal/disclaimer" className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center text-[var(--text-xs)] text-[var(--casino-ink-soft)] hover:text-[var(--casino-gold-bright)]">
              Play responsibly
            </Link>
            <Link to="/legal/disclaimer" className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center text-[var(--text-xs)] text-[var(--casino-ink-soft)] hover:text-[var(--casino-gold-bright)]">
              Provably fair
            </Link>
          </div>
        </div>
      </footer>

      {toast ? (
        <div className="casino-toast fixed inset-x-0 bottom-4 z-50 mx-auto max-w-md rounded-[var(--radius-card)] border border-[color-mix(in_srgb,var(--casino-gold)_32%,transparent)] bg-[rgba(11,8,20,0.92)] px-4 py-3 text-center text-[var(--text-sm)] font-semibold text-[var(--casino-ink)] backdrop-blur-xl">
          {toast}
        </div>
      ) : null}
    </div>
  );
}
