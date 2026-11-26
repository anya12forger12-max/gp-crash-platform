import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useSelector } from "react-redux";
import {
  ArrowRight,
  ArrowUpRight,
  BadgeCheck,
  ChevronRight,
  Crown,
  Dice5,
  Gift,
  Menu,
  Play,
  ShieldCheck,
  Sparkles,
  Wallet,
  X,
} from "lucide-react";
import { AppShell } from "../../components/app-shell.js";
import { SplashScreen } from "../auth/splash-screen.js";
import { ART, ArtImage, Reveal, Surface } from "../../components/visual-system.js";
import type { RootState } from "../../app/store.js";

const HomeScreen = lazy(() => import("../lobby/home-screen.js").then((m) => ({ default: m.HomeScreen })));

const NAV = [
  { label: "Experience", href: "#experience" },
  { label: "Games", href: "#games" },
  { label: "Rewards", href: "#rewards" },
  { label: "VIP", href: "#vip" },
  { label: "About", href: "#about" },
] as const;

/** Games shown on the public page map to real routes behind the auth gate. */
const SHOWCASE = [
  { name: "Neon Crash", to: "/crash", art: ART.crash, tag: "Original" },
  { name: "Neon Roulette", to: "/roulette", art: ART.roulette, tag: "Table" },
  { name: "Blackjack 2077", to: "/blackjack", art: ART.blackjack, tag: "Table" },
  { name: "Digital Poker", to: "/poker", art: ART.poker, tag: "Table" },
  { name: "Reel Slots", to: "/slot", art: ART.slot, tag: "Slots" },
] as const;

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <span className="flex items-center gap-3">
      <span aria-hidden className="relative grid h-10 w-10 place-items-center rounded-xl bg-[var(--grad-brand)] text-white shadow-glow">
        <Dice5 size={20} />
        <span className="absolute inset-0 rounded-xl ring-1 ring-[color-mix(in_srgb,var(--text)_30%,transparent)]" />
      </span>
      {compact ? null : (
        <span className="leading-none">
          <span className="block font-display text-[var(--text-lg)] font-bold tracking-[0.08em] text-[var(--text)]">
            NEON<span className="text-[var(--gold)]">VEGAS</span>
          </span>
          <span className="mt-1 block text-[10px] font-bold uppercase tracking-[0.28em] text-[var(--cyan)]">Casino 2077</span>
        </span>
      )}
    </span>
  );
}

function NavButton({
  children,
  onClick,
  variant = "primary",
  className = "",
}: {
  children: React.ReactNode;
  onClick: () => void;
  variant?: "primary" | "ghost";
  className?: string;
}) {
  const classes =
    variant === "primary"
      ? "bg-[var(--grad-brand)] text-white shadow-glow hover:brightness-110"
      : "glass text-[var(--text)] hover:border-[var(--cyan)]";
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-[var(--radius-chip)] px-5 font-display text-[var(--text-sm)] font-bold transition-all duration-press hover:-translate-y-0.5 active:translate-y-0 ${classes} ${className}`}
    >
      {children}
    </button>
  );
}

export function LandingScreen() {
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);

  // The pre-paint script opts anonymous direct loads into the static hero. If
  // the player navigates back to the public landing client-side, restore it;
  // leaving the route must remove it so authenticated screens keep their own
  // backgrounds.
  useEffect(() => {
    document.documentElement.dataset.staticHero = "on";
    return () => {
      delete document.documentElement.dataset.staticHero;
    };
  }, []);

  const openGame = (to: string) => navigate("/register", { state: { from: to } });

  return (
    <div className="min-h-full bg-[var(--bg)] text-[var(--text)]">
      <a
        href="#experience"
        className="sr-only z-[70] rounded-md bg-[var(--cyan)] px-3 py-2 font-bold text-[#04141a] focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to content
      </a>

      <header className="glass-float fixed inset-x-0 top-0 z-50">
        <div className="mx-auto flex h-[68px] max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
          <a href="#experience" aria-label="NeonVegas home"><Brand /></a>
          <nav aria-label="Sections" className="hidden items-center gap-1 lg:flex">
            {NAV.map((item) => (
              <a
                key={item.label}
                href={item.href}
                className="rounded-full px-4 py-2 text-[var(--text-xs)] font-bold uppercase tracking-[0.16em] text-[var(--text-muted)] transition-colors hover:bg-[color-mix(in_srgb,var(--text)_6%,transparent)] hover:text-[var(--text)]"
              >
                {item.label}
              </a>
            ))}
          </nav>
          <div className="hidden items-center gap-2 lg:flex">
            <button
              type="button"
              onClick={() => navigate("/login")}
              className="min-h-11 rounded-[var(--radius-chip)] px-4 text-[var(--text-sm)] font-bold text-[var(--text-muted)] transition-colors hover:text-[var(--text)]"
            >
              Sign in
            </button>
            <NavButton onClick={() => navigate("/register")}>Enter the casino <ArrowRight size={16} /></NavButton>
          </div>
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-expanded={menuOpen}
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            className="glass grid h-11 w-11 place-items-center rounded-[var(--radius-input)] lg:hidden"
          >
            {menuOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
        {menuOpen ? (
          <nav aria-label="Mobile sections" className="glass-float mx-4 mb-4 grid gap-1 rounded-[var(--radius-card)] p-3 lg:hidden">
            {NAV.map((item) => (
              <a
                key={item.label}
                href={item.href}
                onClick={() => setMenuOpen(false)}
                className="min-h-11 rounded-[var(--radius-input)] px-3 py-2 text-[var(--text-sm)] font-bold text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
              >
                {item.label}
              </a>
            ))}
            <div className="mt-2 grid grid-cols-2 gap-2">
              <NavButton variant="ghost" onClick={() => navigate("/login")}>Sign in</NavButton>
              <NavButton onClick={() => navigate("/register")}>Enter</NavButton>
            </div>
          </nav>
        ) : null}
      </header>

      {/* Cinematic first screen — the artwork carries the atmosphere. */}
      <section id="experience" className="relative isolate overflow-hidden pb-16 pt-[112px] sm:pb-24 sm:pt-[136px]">
        <div aria-hidden className="absolute inset-0 -z-10">
          <ArtImage artwork={ART.hero} eager />
          <div className="absolute inset-0 bg-gradient-to-r from-[var(--bg)] via-[color-mix(in_srgb,var(--bg)_78%,transparent)] to-[color-mix(in_srgb,var(--bg)_24%,transparent)]" />
          <div className="absolute inset-0 bg-gradient-to-t from-[var(--bg)] via-transparent to-transparent" />
        </div>
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <Reveal className="max-w-3xl">
            <p className="eyebrow flex items-center gap-2">
              <Sparkles size={13} aria-hidden /> Futuristic Las Vegas · 2077
            </p>
            <h1 className="display-title mt-5 text-[var(--text-5xl)] text-[var(--text)]">
              The city never <span className="gradient-text">sleeps.</span>
            </h1>
            <p className="mt-6 max-w-xl text-[var(--text-base)] leading-relaxed text-[var(--text-muted)] sm:text-[var(--text-lg)]">
              Step into a cinematic demo casino where luxury Vegas energy meets neon night-city atmosphere. Explore the floor, discover your favorites, and play with simulated credits.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <NavButton onClick={() => navigate("/register")}>Create your identity <ArrowRight size={16} /></NavButton>
              <button
                type="button"
                onClick={() => document.getElementById("games")?.scrollIntoView({ behavior: "smooth" })}
                className="glass inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-chip)] px-5 font-display text-[var(--text-sm)] font-bold text-[var(--text)] transition-colors hover:border-[var(--cyan)]"
              >
                Explore the games <ChevronRight size={16} />
              </button>
            </div>
            <div className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-[var(--text-xs)] font-semibold text-[var(--text-muted)]">
              <span className="flex items-center gap-2"><ShieldCheck size={14} className="text-[var(--cyan)]" /> Demo credits only</span>
              <span className="flex items-center gap-2"><BadgeCheck size={14} className="text-[var(--success)]" /> No real-money gambling</span>
              <span className="flex items-center gap-2"><Wallet size={14} className="text-[var(--gold)]" /> No deposits or withdrawals</span>
            </div>
          </Reveal>
        </div>
      </section>

      {/* Game showcase — each card uses its own original artwork. */}
      <section id="games" className="mx-auto max-w-7xl scroll-mt-24 px-4 py-16 sm:px-6 sm:py-24">
        <Reveal>
          <p className="eyebrow">The floor</p>
          <h2 className="display-title mt-3 text-[var(--text-3xl)] text-[var(--text)] sm:text-[var(--text-4xl)]">Five rooms. One neon district.</h2>
          <p className="mt-4 max-w-2xl text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)] sm:text-[var(--text-base)]">
            Each room has its own environment and presentation. Gameplay and settlement stay server-authoritative; the artwork is original to this experience.
          </p>
        </Reveal>
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {SHOWCASE.map((game, i) => (
            <Reveal key={game.name} delay={i * 0.05}>
              <button
                type="button"
                onClick={() => openGame(game.to)}
                className="group relative flex min-h-[280px] w-full flex-col justify-end overflow-hidden rounded-[var(--radius-xl)] border border-[var(--hairline)] bg-[var(--surface)] text-left shadow-md transition-all duration-sheet hover:-translate-y-1 hover:border-[color-mix(in_srgb,var(--cyan)_45%,transparent)] hover:shadow-lg"
              >
                <div aria-hidden className="absolute inset-0">
                  <ArtImage artwork={game.art} />
                  <div className="absolute inset-0 bg-gradient-to-t from-[var(--bg)] via-[color-mix(in_srgb,var(--bg)_48%,transparent)] to-transparent" />
                </div>
                <div className="relative p-5">
                  <span className="mb-3 w-fit rounded-full border border-[color-mix(in_srgb,var(--text)_24%,transparent)] bg-[color-mix(in_srgb,var(--bg)_62%,transparent)] px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.16em] backdrop-blur-sm">
                    {game.tag}
                  </span>
                  <div className="flex items-end justify-between gap-3">
                    <span className="font-display text-[var(--text-xl)] font-bold text-[var(--text)]">{game.name}</span>
                    <span aria-hidden className="grid h-10 w-10 place-items-center rounded-full bg-[var(--cyan)] text-[#04141a] transition-transform group-hover:translate-x-0.5">
                      <Play size={16} fill="currentColor" />
                    </span>
                  </div>
                </div>
              </button>
            </Reveal>
          ))}
          <Reveal delay={SHOWCASE.length * 0.05}>
            <Surface className="flex min-h-[280px] flex-col justify-between p-5">
              <div>
                <p className="eyebrow eyebrow-gold">Beyond the floor</p>
                <h3 className="display-title mt-3 text-[var(--text-2xl)] text-[var(--text)]">More to discover</h3>
                <p className="mt-3 text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
                  Rewards, promotions, your profile, VIP progress and a command center — available after sign-in.
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate("/register")}
                className="mt-6 inline-flex min-h-11 items-center gap-2 text-[var(--text-sm)] font-bold text-[var(--cyan)]"
              >
                See what&apos;s inside <ArrowUpRight size={16} />
              </button>
            </Surface>
          </Reveal>
        </div>
      </section>

      {/* Rewards and VIP — one environment, distinct from the game artwork. */}
      <section id="rewards" className="relative isolate overflow-hidden scroll-mt-24">
        <div aria-hidden className="absolute inset-0 -z-10">
          <ArtImage artwork={ART.casino} />
          <div className="absolute inset-0 bg-gradient-to-r from-[var(--bg)] via-[color-mix(in_srgb,var(--bg)_86%,transparent)] to-[color-mix(in_srgb,var(--bg)_52%,transparent)]" />
        </div>
        <div className="mx-auto grid max-w-7xl gap-8 px-4 py-20 sm:px-6 sm:py-28 lg:grid-cols-[1fr_1fr]">
          <Reveal>
            <p className="eyebrow">Progress, not promises</p>
            <h2 className="display-title mt-3 text-[var(--text-3xl)] text-[var(--text)] sm:text-[var(--text-4xl)]">Rewards tied to your play.</h2>
            <p className="mt-4 max-w-xl text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)] sm:text-[var(--text-base)]">
              The rewards and promotions screens read your actual account and activity. If a service is unavailable, the app says so — it never fills the gap with invented offers.
            </p>
            <NavButton onClick={() => navigate("/register")} className="mt-7">View rewards <ArrowRight size={16} /></NavButton>
          </Reveal>
          <Reveal delay={0.08}>
            <Surface className="h-full p-6 sm:p-8">
              <div className="flex items-center gap-3">
                <span aria-hidden className="grid h-11 w-11 place-items-center rounded-xl bg-[color-mix(in_srgb,var(--gold)_16%,transparent)] text-[var(--gold)]">
                  <Gift size={20} />
                </span>
                <div>
                  <p className="font-display text-[var(--text-lg)] font-bold">Honest by design</p>
                  <p className="text-[var(--text-xs)] text-[var(--text-muted)]">Demo credits · simulated activity</p>
                </div>
              </div>
              <div className="mt-6 space-y-4">
                {[
                  "Balances come from the wallet service",
                  "Recommendations come from your own play",
                  "Notifications are in-app only — no fake alerts",
                ].map((line) => (
                  <div key={line} className="flex items-start gap-3 border-t border-[var(--hairline)] pt-4 text-[var(--text-sm)] text-[var(--text-muted)] first:border-t-0 first:pt-0">
                    <BadgeCheck size={16} className="mt-0.5 shrink-0 text-[var(--cyan)]" aria-hidden /> {line}
                  </div>
                ))}
              </div>
            </Surface>
          </Reveal>
        </div>
      </section>

      <section id="vip" className="relative isolate overflow-hidden scroll-mt-24">
        <div aria-hidden className="absolute inset-0 -z-10">
          <ArtImage artwork={ART.vip} />
          <div className="absolute inset-0 bg-gradient-to-l from-[var(--bg)] via-[color-mix(in_srgb,var(--bg)_82%,transparent)] to-[color-mix(in_srgb,var(--bg)_40%,transparent)]" />
        </div>
        <div className="mx-auto max-w-7xl px-4 py-20 sm:px-6 sm:py-28">
          <Reveal className="ml-auto max-w-2xl text-right">
            <p className="eyebrow eyebrow-gold">Private lounge</p>
            <h2 className="display-title mt-3 text-[var(--text-3xl)] text-[var(--text)] sm:text-[var(--text-4xl)]">VIP, earned in the open.</h2>
            <p className="mt-4 text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)] sm:text-[var(--text-base)]">
              Your tier and progress come from the VIP service. The lounge is a visual expression of status, not a promise of winnings.
            </p>
            <div className="mt-7 flex justify-end">
              <NavButton onClick={() => navigate("/register")}>Enter the lounge <Crown size={16} /></NavButton>
            </div>
          </Reveal>
        </div>
      </section>

      {/* About / closing statement */}
      <section id="about" className="mx-auto max-w-7xl scroll-mt-24 px-4 py-16 sm:px-6 sm:py-24">
        <Reveal>
          <Surface className="overflow-hidden p-6 sm:p-10">
            <div className="grid gap-10 lg:grid-cols-[1.1fr_.9fr] lg:items-center">
              <div>
                <p className="eyebrow">About the experience</p>
                <h2 className="display-title mt-3 text-[var(--text-3xl)] text-[var(--text)]">A premium demo, built with intent.</h2>
                <p className="mt-4 max-w-2xl text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)] sm:text-[var(--text-base)]">
                  NeoVegas combines the glamour of Las Vegas with a cinematic cyberpunk skyline. It is a demonstration interface: all credits are simulated, all activity is clearly labelled, and no real-money transaction is implied.
                </p>
                <div className="mt-7 flex flex-wrap gap-3">
                  <NavButton onClick={() => navigate("/register")}>Create account <ArrowRight size={16} /></NavButton>
                  <NavButton variant="ghost" onClick={() => navigate("/login")}>Sign in</NavButton>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {[
                  { icon: ShieldCheck, title: "Demo only", body: "Simulated credits. No real-money value." },
                  { icon: Sparkles, title: "Cinematic", body: "Original artwork and restrained neon." },
                  { icon: Wallet, title: "Clear balances", body: "Wallet values shown exactly as returned." },
                  { icon: Crown, title: "Earned status", body: "VIP progress reflects real activity." },
                ].map((f) => (
                  <div key={f.title} className="rounded-[var(--radius-card)] border border-[var(--hairline)] bg-[var(--surface-2)] p-4">
                    <f.icon size={20} className="text-[var(--cyan)]" aria-hidden />
                    <p className="mt-3 font-display text-[var(--text-sm)] font-bold text-[var(--text)]">{f.title}</p>
                    <p className="mt-1 text-[var(--text-xs)] leading-relaxed text-[var(--text-muted)]">{f.body}</p>
                  </div>
                ))}
              </div>
            </div>
          </Surface>
        </Reveal>
      </section>

      <footer className="border-t border-[var(--hairline)] px-4 py-8 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <Brand />
            <p className="mt-3 max-w-xl text-[var(--text-xs)] leading-relaxed text-[var(--text-muted)]">
              © 2077 NeoVegas Demo. Fictional experience — no real-money gambling, deposits, withdrawals or payment processing.
            </p>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2 text-[var(--text-xs)] font-semibold text-[var(--text-muted)] [&>a]:inline-flex [&>a]:min-h-11 [&>a]:items-center">
            <a href="#games" className="hover:text-[var(--cyan)]">Games</a>
            <a href="#rewards" className="hover:text-[var(--cyan)]">Rewards</a>
            <a href="#vip" className="hover:text-[var(--cyan)]">VIP</a>
            <Link to="/legal/terms" className="hover:text-[var(--cyan)]">Terms</Link>
            <Link to="/legal/privacy" className="hover:text-[var(--cyan)]">Privacy</Link>
            <Link to="/legal/disclaimer" className="hover:text-[var(--cyan)]">Disclaimer</Link>
            <Link to="/legal/refunds" className="hover:text-[var(--cyan)]">Refunds</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}

/**
 * Authenticated sessions go to the real app home; anonymous visitors see the
 * public landing. This preserves the existing session gate exactly.
 */
export function PublicHome() {
  const status = useSelector((s: RootState) => s.session.status);
  if (status === "idle") return <SplashScreen />;
  if (status === "authenticated") {
    return (
      <AppShell>
        <Suspense fallback={<div className="grid min-h-[60vh] place-items-center text-[var(--text-muted)]">Loading…</div>}>
          <HomeScreen />
        </Suspense>
      </AppShell>
    );
  }
  return <LandingScreen />;
}
