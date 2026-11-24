import { Link, useNavigate } from "react-router-dom";
import { useSelector } from "react-redux";
import { lazy, Suspense } from "react";
import { Button, Card, Stat, SectionTitle, Badge, Multiplier } from "@gp/ui";
import { ArrowRight, Shield, Zap, Wallet, Trophy, Plane, LockKeyhole, Sparkles, Play } from "lucide-react";
import { SplashScreen } from "../auth/splash-screen.js";
import { AppShell } from "../../components/app-shell.js";
import type { RootState } from "../../app/store.js";

const HomeScreen = lazy(() => import("../lobby/home-screen.js").then((m) => ({ default: m.HomeScreen })));

const FEATURES = [
  {
    icon: Shield,
    label: "Provably fair",
    body: "Every round's outcome is committed before it starts. Verify any result yourself, down to the seed.",
    tint: "var(--info)",
  },
  {
    icon: Zap,
    label: "Instant cash-out",
    body: "Hit cash out and the server pays your balance immediately — no pending, no waiting room.",
    tint: "var(--success)",
  },
  {
    icon: Wallet,
    label: "Fast deposits",
    body: "Crypto and fiat in minutes. Withdrawals reviewed by risk, then straight back to you.",
    tint: "var(--warning)",
  },
  {
    icon: Trophy,
    label: "VIP & rakeback",
    body: "Level up with every wager, unlock rakeback, and collect loyalty coins each round.",
    tint: "var(--accent)",
  },
];

const STEPS = [
  { n: "01", title: "Fund your wallet", body: "Deposit crypto or fiat. Your balance is canonical to 8 decimals — no rounding, no drift." },
  { n: "02", title: "Place your stake", body: "Bet before the round starts, or queue the next one. Every stake gets an idempotency key." },
  { n: "03", title: "Watch it climb", body: "The multiplier rises in real time. Follow the curve and pick your moment." },
  { n: "04", title: "Cash out", body: "The server computes and credits the payout. Verify the round seed whenever you like." },
];

/** Decorative flight radar — pure CSS/SVG, no external art or network calls. */
function FlightRadar() {
  return (
    <div aria-hidden className="relative mx-auto aspect-square w-full max-w-[340px]">
      <div className="orbit-ring absolute inset-[4%] animate-spin-slow opacity-70" />
      <div className="orbit-ring absolute inset-[19%] border-[color-mix(in_srgb,var(--accent-2)_45%,transparent)]" />
      <div className="orbit-ring absolute inset-[34%] border-[color-mix(in_srgb,var(--success)_45%,transparent)]" />
      <div className="absolute inset-[45%] rounded-full bg-[var(--grad-brand)] opacity-90 shadow-glow" />
      <div className="absolute inset-[47%] rounded-full bg-white/80" />
      <div className="absolute left-[8%] top-[16%] h-2 w-2 rounded-full bg-[var(--success)] shadow-[0_0_12px_var(--success)] animate-pulse-glow" />
      <div className="absolute bottom-[18%] right-[10%] h-2 w-2 rounded-full bg-[var(--accent)] shadow-[0_0_12px_var(--accent)] animate-pulse-glow" />
      <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 animate-float">
        <div className="grid h-20 w-20 -rotate-12 place-items-center rounded-2xl bg-brand text-4xl shadow-glow">
          <Plane size={38} className="text-white" strokeWidth={1.8} />
        </div>
      </div>
      <div className="glass absolute -bottom-2 -right-2 animate-float-slow rounded-[var(--radius-lg)] px-4 py-3 shadow-lg">
        <p className="text-[10px] font-bold uppercase tracking-widest text-[var(--text-muted)]">Live multiplier</p>
        <Multiplier value={2.47} size="md" />
      </div>
    </div>
  );
}

export function LandingScreen() {
  const navigate = useNavigate();
  return (
    <div className="app-atmosphere relative min-h-full text-[var(--text)]">
      <div className="relative z-10">
        {/* nav */}
        <header className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <span aria-hidden className="grid h-10 w-10 place-items-center rounded-xl bg-brand text-white shadow-glow">
              <Plane size={20} strokeWidth={2.2} />
            </span>
            <span className="font-display text-[var(--text-lg)] font-extrabold tracking-tight">
              Aviator<span className="text-[var(--accent)]">.</span>
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Badge tone="success" pulse className="hidden sm:inline-flex">
              Provably fair
            </Badge>
            <Button variant="ghost" size="sm" onClick={() => navigate("/login")}>
              Sign in
            </Button>
          </div>
        </header>

        {/* hero */}
        <section className="mx-auto grid max-w-6xl items-center gap-10 px-4 pb-16 pt-6 sm:px-6 lg:grid-cols-[1.05fr_0.95fr] lg:pt-12">
          <div className="animate-fade-up text-center lg:text-left">
            <span className="glass inline-flex items-center gap-2 rounded-[var(--radius-chip)] px-3 py-1.5 text-[var(--text-xs)] font-bold uppercase tracking-[0.16em] text-[var(--accent)]">
              <Sparkles size={13} /> A new kind of crash game
            </span>
            <h1 className="mt-5 font-display text-[clamp(2.6rem,7vw,4.6rem)] font-extrabold leading-[0.98] tracking-tight">
              Cash out
              <br />
              <span className="gradient-text">before it flies.</span>
            </h1>
            <p className="mx-auto mt-5 max-w-xl text-[var(--text-lg)] leading-relaxed text-[var(--text-muted)] lg:mx-0">
              Place your stake, watch the multiplier climb, and take the win before the plane disappears.
              Fair by design, paid instantly, built for the phone in your hand.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row lg:justify-start">
              <Button size="lg" onClick={() => navigate("/login")} className="sm:min-w-[190px]">
                <Play size={18} fill="currentColor" /> Play now <ArrowRight size={17} />
              </Button>
              <Button variant="ghost" size="lg" onClick={() => navigate("/register")} className="sm:min-w-[190px]">
                Create account
              </Button>
            </div>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[var(--text-xs)] font-semibold text-[var(--text-muted)] lg:justify-start">
              <span className="flex items-center gap-1.5"><LockKeyhole size={14} className="text-[var(--success)]" /> 18+ only</span>
              <span className="flex items-center gap-1.5"><Shield size={14} className="text-[var(--success)]" /> Verifiable rounds</span>
              <span className="flex items-center gap-1.5"><Zap size={14} className="text-[var(--warning)]" /> Instant payouts</span>
            </div>
          </div>
          <div className="animate-fade-up" style={{ animationDelay: "120ms" }}>
            <FlightRadar />
          </div>
        </section>

        {/* illustrative payout range — never presented as live results */}
        <div className="border-y border-[var(--hairline)] bg-[var(--glass)] backdrop-blur-md">
          <div className="no-scrollbar mx-auto flex max-w-6xl items-center gap-6 overflow-x-auto px-4 py-3 sm:px-6">
            <span className="shrink-0 text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--text-muted)]">
              Illustrative payouts
            </span>
            {[1.34, 4.82, 12.6, 2.11, 7.45, 31.8, 1.92].map((m) => (
              <div key={m} className="flex shrink-0 items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />
                <Multiplier value={m} size="sm" />
              </div>
            ))}
          </div>
        </div>

        {/* features bento */}
        <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <SectionTitle eyebrow="Built different">Why Aviator</SectionTitle>
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {FEATURES.map((f, i) => (
              <Card
                key={f.label}
                className="group p-5 transition-all duration-press ease-out hover:-translate-y-1 hover:border-[color-mix(in_srgb,var(--primary)_45%,transparent)] hover:shadow-md"
                style={{ animation: `fade-up 420ms var(--ease) both`, animationDelay: `${i * 60}ms` }}
              >
                <div
                  aria-hidden
                  className="relative mb-4 grid h-12 w-12 place-items-center rounded-xl transition-transform group-hover:scale-110"
                  style={{ background: `color-mix(in srgb, ${f.tint} 18%, transparent)`, color: f.tint }}
                >
                  <f.icon size={24} strokeWidth={1.8} />
                </div>
                <h3 className="font-display text-[var(--text-lg)] font-bold">{f.label}</h3>
                <p className="mt-2 text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">{f.body}</p>
              </Card>
            ))}
          </div>
        </section>

        {/* numbers */}
        <section className="border-y border-[var(--hairline)] bg-[var(--glass)] backdrop-blur-md">
          <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
            <SectionTitle eyebrow="By the numbers">House numbers</SectionTitle>
            <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Stat icon="🎲" label="Games" value="Crash · Roulette · More" />
              <Stat icon="⚡" label="Payouts" value="Server-authoritative" />
              <Stat icon="🔐" label="Fairness" value="Verify every round" />
              <Stat icon="📱" label="Platform" value="Web · Android" />
            </div>
          </div>
        </section>

        {/* steps */}
        <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <div className="grid gap-10 lg:grid-cols-[0.8fr_1.2fr]">
            <div>
              <SectionTitle eyebrow="Get started">How it works</SectionTitle>
              <p className="max-w-sm text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
                Four steps from zero to your first cash-out. No hidden rules, no mystery math.
              </p>
            </div>
            <ol className="grid gap-3 sm:grid-cols-2">
              {STEPS.map((s) => (
                <li key={s.n} className="glass flex gap-4 rounded-[var(--radius-lg)] p-4">
                  <span className="font-display text-[var(--text-xl)] font-extrabold text-[color-mix(in_srgb,var(--accent)_65%,transparent)]">{s.n}</span>
                  <div>
                    <h3 className="font-display text-[var(--text-base)] font-bold">{s.title}</h3>
                    <p className="mt-1 text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">{s.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* closing CTA */}
        <section className="mx-auto max-w-6xl px-4 pb-16 sm:px-6">
          <div className="relative overflow-hidden rounded-[var(--radius-xl)] border border-[var(--hairline)] bg-brand p-8 text-center shadow-lg sm:p-12">
            <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 h-64 w-64 rounded-full bg-white/15 blur-2xl" />
            <h2 className="relative font-display text-3xl font-extrabold text-white sm:text-4xl">Your next round is waiting.</h2>
            <p className="relative mx-auto mt-3 max-w-lg text-white/80">Join now and get the full platform in your pocket.</p>
            <Button
              className="relative mt-6 text-[var(--primary)] hover:brightness-95"
              style={{ background: "white", boxShadow: "0 10px 30px rgb(0 0 0 / 0.25)" }}
              size="lg"
              onClick={() => navigate("/register")}
            >
              Create your account <ArrowRight size={17} />
            </Button>
          </div>
        </section>

        <footer className="border-t border-[var(--hairline)]">
          <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 text-[var(--text-xs)] text-[var(--text-muted)] sm:px-6 md:flex-row md:items-center md:justify-between">
            <p>Aviator · Play responsibly. 18+ only.</p>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              <Link to="/legal/terms" className="transition-colors hover:text-[var(--primary)]">Terms</Link>
              <Link to="/legal/privacy" className="transition-colors hover:text-[var(--primary)]">Privacy</Link>
              <Link to="/legal/disclaimer" className="transition-colors hover:text-[var(--primary)]">Disclaimer</Link>
              <Link to="/support" className="transition-colors hover:text-[var(--primary)]">Play responsibly</Link>
              <Link to="/support" className="transition-colors hover:text-[var(--primary)]">Provably fair</Link>
            </div>
          </div>
        </footer>
      </div>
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
