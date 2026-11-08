import { Link, useNavigate } from "react-router-dom";
import { useSelector } from "react-redux";
import { lazy, Suspense } from "react";
import { Button, Card, Stat, SectionTitle } from "@gp/ui";
import { Rocket, Wallet, Shield, Trophy, Zap } from "lucide-react";
import { SplashScreen } from "../auth/splash-screen.js";
import { AppShell } from "../../components/app-shell.js";
import type { RootState } from "../../app/store.js";

const HomeScreen = lazy(() => import("../lobby/home-screen.js").then((m) => ({ default: m.HomeScreen })));

const FEATURES = [
  { icon: Shield, label: "Provably fair", body: "Every round’s outcome is committed before it starts and can be verified independently." },
  { icon: Zap, label: "Instant cash-out", body: "Cash out at any multiplier — the server pays your balance the moment you hit cash out." },
  { icon: Wallet, label: "Fast deposits", body: "Crypto and fiat deposits credited after network confirmation, withdrawals reviewed by risk." },
  { icon: Trophy, label: "VIP & rakeback", body: "Level up by wagering, claim rakeback, and unlock loyalty coins every round." },
];

export function LandingScreen() {
  const navigate = useNavigate();
  return (
    <div className="flex min-h-full flex-col bg-[var(--bg)] text-[var(--text)]">
      {/* hero */}
      <header className="relative px-3 py-6 overflow-hidden">
        <div className="max-w-4xl mx-auto text-center">
          <div
            aria-hidden
            className="mx-auto mb-4 grid h-24 w-24 place-items-center rounded-[var(--radius-card)] text-6xl"
            style={{ background: "linear-gradient(135deg, var(--primary), var(--mult-high))" }}
          >
            ✈️
          </div>
          <h1 className="mb-3 text-[var(--text-3xl)] font-extrabold tracking-tight">
            GP<span style={{ color: "var(--primary)" }}>CRASH</span>
          </h1>
          <p className="mb-6 max-w-lg mx-auto text-[var(--text-lg)] text-[var(--text-muted)]">
            Place your bet, watch the multiplier climb, and cash out before it flies away.
            Provably fair, instant payouts, built for mobile.
          </p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <Button size="lg" onClick={() => navigate("/login")} className="flex-1 sm:flex-none">
              <Rocket size={18} /> Play now
            </Button>
            <Button variant="ghost" size="lg" onClick={() => navigate("/register")} className="flex-1 sm:flex-none">
              Create account
            </Button>
          </div>
        </div>
      </header>

      {/* features */}
      <section className="px-3 py-8 border-t border-[var(--border)]">
        <div className="max-w-4xl mx-auto">
          <SectionTitle>Why GP Crash</SectionTitle>
          <div className="mt-6 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            {FEATURES.map((f) => (
              <Card key={f.label} className="p-4">
                <div className="mb-3 rounded-lg p-2 text-[var(--primary)]" style={{ background: "color-mix(in srgb, var(--primary) 12%, var(--surface-2))" }}>
                  <f.icon size={24} />
                </div>
                <h3 className="mb-2 text-[var(--text-lg)] font-bold text-[var(--text)]">{f.label}</h3>
                <p className="text-[var(--text-sm)] text-[var(--text-muted)] leading-relaxed">{f.body}</p>
              </Card>
            ))}
          </div>
        </div>
      </section>

      {/* stats */}
      <section className="px-3 py-8 bg-[var(--surface-2)] border-t border-[var(--border)]">
        <div className="max-w-4xl mx-auto">
          <SectionTitle>House numbers</SectionTitle>
          <div className="mt-6 grid gap-4 md:grid-cols-4">
            <Stat icon="🎲" label="Games" value="Crash · Roulette · More coming" />
            <Stat icon="⚡" label="Payouts" value="Server-authoritative" />
            <Stat icon="🔐" label="Fairness" value="Verify every round" />
            <Stat icon="📱" label="Platform" value="Web · Android APK" />
          </div>
        </div>
      </section>

      {/* how it works */}
      <section className="px-3 py-8">
        <div className="max-w-4xl mx-auto">
          <SectionTitle>How it works</SectionTitle>
          <ol className="mt-6 max-w-xl space-y-4 text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
            <li className="flex gap-3">
              <span className="shrink-0 rounded-full bg-[var(--primary)] px-2 py-1 text-[var(--text-xs)] font-bold text-white">1</span>
              <span>Deposit crypto or fiat into your wallet.</span>
            </li>
            <li className="flex gap-3">
              <span className="shrink-0 rounded-full bg-[var(--primary)] px-2 py-1 text-[var(--text-xs)] font-bold text-white">2</span>
              <span>Place your bet before the round starts, or queue it for the next round.</span>
            </li>
            <li className="flex gap-3">
              <span className="shrink-0 rounded-full bg-[var(--primary)] px-2 py-1 text-[var(--text-xs)] font-bold text-white">3</span>
              <span>Watch the multiplier climb, then cash out whenever you like.</span>
            </li>
            <li className="flex gap-3">
              <span className="shrink-0 rounded-full bg-[var(--primary)] px-2 py-1 text-[var(--text-xs)] font-bold text-white">4</span>
              <span>The server credits your payout instantly — verify the round seed if you want.</span>
            </li>
          </ol>
        </div>
      </section>

      <footer className="px-3 py-8 border-t border-[var(--border)]">
        <div className="max-w-4xl mx-auto flex flex-col sm:flex-row gap-6 justify-between items-center text-[var(--text-xs)] text-[var(--text-muted)]">
          <p>GP Crash · Play responsibly. 18+ only.</p>
          <div className="flex gap-4">
            <Link to="/legal/terms" className="hover:text-[var(--primary)]">Terms of Service</Link>
            <Link to="/legal/privacy" className="hover:text-[var(--primary)]">Privacy Policy</Link>
            <Link to="/legal/disclaimer" className="hover:text-[var(--primary)]">Disclaimer</Link>
            <a href="/responsible-gaming" className="hover:text-[var(--primary)]">Play responsibly</a>
            <a href="/support" className="hover:text-[var(--primary)]">Support</a>
            <a href="/fairness" className="hover:text-[var(--primary)]">Provably fair</a>
          </div>
        </div>
      </footer>
    </div>
  );
}

/** Public front door: landing when signed out, the lobby when signed in. */
export function PublicHome() {
  const status = useSelector((s: RootState) => s.session.status);
  if (status === "idle") return <SplashScreen />;
  if (status === "anonymous") return <LandingScreen />;
  return (
    <AppShell>
      <Suspense fallback={<div className="p-4 text-center" />}>
        <HomeScreen />
      </Suspense>
    </AppShell>
  );
}
