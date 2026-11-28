import { lazy, Suspense, useCallback, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useSelector } from "react-redux";
import {
  ArrowRight,
  ArrowUpRight,
  BadgeCheck,
  Bell,
  ChevronRight,
  Crown,
  Dice5,
  Gift,
  Menu,
  Play,
  Search,
  ShieldCheck,
  Sparkles,
  Trophy,
  UserRound,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { ToastViewport, type NotificationData } from "@gp/ui";
import { AppShell } from "../../components/app-shell.js";
import { SplashScreen } from "../auth/splash-screen.js";
import { ART, ArtImage, Reveal, Surface } from "../../components/visual-system.js";
import { CinematicCity, CinematicEntrance } from "./cinematic-city.js";
import { sceneForGame } from "../../lib/environment/environments.js";
import { useEnvironment } from "../../lib/environment/use-environment.js";
import { useReducedMotion } from "../../lib/reduced-motion.js";
import type { RootState } from "../../app/store.js";

const HomeScreen = lazy(() => import("../lobby/home-screen.js").then((m) => ({ default: m.HomeScreen })));

/** Every section is a real anchor; its CTAs lead to real application routes. */
const SECTIONS = [
  { id: "experience", label: "Home", index: "01" },
  { id: "entrance", label: "Entrance", index: "02" },
  { id: "games", label: "Games", index: "03" },
  { id: "rewards", label: "Rewards", index: "04" },
  { id: "vip", label: "VIP", index: "05" },
  { id: "tournaments", label: "Tournaments", index: "06" },
  { id: "community", label: "Community", index: "07" },
] as const;

const PRIMARY_NAV = ["experience", "games", "vip", "tournaments", "community"] as const;

/** These are existing authenticated app routes, not placeholders. */
const TOOLS = [
  { label: "Search", to: "/command", icon: Search },
  { label: "Notifications", to: "/notifications", icon: Bell },
  { label: "Profile", to: "/profile", icon: UserRound },
] as const;

/** Editorial showcase. The public page makes no live-data or ranking claim. */
const SHOWCASE = [
  {
    code: "crash",
    name: "Neon Crash",
    to: "/crash",
    art: ART.crash,
    tag: "Featured",
    description: "A luminous launch above the district. Watch the round, then choose your own moment.",
  },
  {
    code: "roulette",
    name: "Neon Roulette",
    to: "/roulette",
    art: ART.roulette,
    tag: "Table",
    description: "A felt-and-neon table with its own atmosphere and settlement rules.",
  },
  {
    code: "blackjack",
    name: "Blackjack 2077",
    to: "/blackjack",
    art: ART.blackjack,
    tag: "Cards",
    description: "A quieter card room beneath the skyline, built around clear decisions.",
  },
  {
    code: "poker",
    name: "Digital Poker",
    to: "/poker",
    art: ART.poker,
    tag: "Cards",
    description: "A violet-lit poker table with a distinct visual identity.",
  },
  {
    code: "slot",
    name: "Reel Slots",
    to: "/slot",
    art: ART.slot,
    tag: "Slots",
    description: "A fast arcade corner with luminous reels and a standalone presentation.",
  },
] as const;

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <span className="flex items-center gap-3">
      <span className="brand-mark grid h-10 w-10 place-items-center rounded-xl text-white shadow-glow" aria-hidden>
        <svg viewBox="0 0 40 40" className="h-6 w-6" focusable="false">
          <path d="M20 2.5 36 11v18L20 37.5 4 29V11z" fill="none" stroke="currentColor" strokeWidth="1.6" opacity="0.85" />
          <path d="M13 27V13l14 14V13" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" />
          <path d="M13 13h14" stroke="currentColor" strokeWidth="1" opacity="0.6" />
        </svg>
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

function SectionLabel({ index, children }: { index: string; children: ReactNode }) {
  return (
    <p className="cinematic-label">
      <span className="cinematic-label__index">{index}</span>
      <span aria-hidden className="cinematic-label__line" />
      {children}
    </p>
  );
}

function NavButton({
  children,
  onClick,
  variant = "primary",
  className = "",
}: {
  children: ReactNode;
  onClick: () => void;
  variant?: "primary" | "ghost";
  className?: string;
}) {
  const classes =
    variant === "primary"
      ? "cinematic-cta bg-[var(--grad-brand)] text-white shadow-glow hover:brightness-110"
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

/** Tracks the section currently in view for navigation state and scene accents. */
function useLandingScene(initial: string) {
  const [active, setActive] = useState(initial);

  useEffect(() => {
    const elements = SECTIONS
      .map((section) => document.getElementById(section.id))
      .filter((element): element is HTMLElement => Boolean(element));
    if (!elements.length || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        const best = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (best?.target.id) setActive(best.target.id);
      },
      { threshold: [0.05, 0.2, 0.45, 0.7], rootMargin: "-18% 0px -32% 0px" },
    );
    elements.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, []);

  return active;
}

export function LandingScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const reduceMotion = useReducedMotion();
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  // Publish the skyline identity and saved visual choices. There is no second
  // full-screen layer here: the pre-painted hero is this scene's artwork and
  // remains the LCP element.
  useEnvironment("/", false);
  const initialScene = SECTIONS.find((section) => section.id === location.hash.slice(1))?.id ?? "experience";
  const activeSection = useLandingScene(initialScene);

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

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const scrollTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({
      behavior: reduceMotion ? "auto" : "smooth",
      block: "start",
    });
  };

  /** Auth-gated tools keep their destination; the auth screen validates it. */
  const openProtected = (to: string) => navigate("/register", { state: { from: to } });
  const openGame = (to: string) => navigate("/register", { state: { from: to } });

  const activeLabel = SECTIONS.find((section) => section.id === activeSection)?.label ?? "Home";

  // A small, explicitly simulated demo balance. Main's accessible toast
  // viewport announces each change without stealing focus.
  const [demoCredits, setDemoCredits] = useState(5000);
  const [toasts, setToasts] = useState<NotificationData[]>([]);
  const notify = (msg: string) =>
    setToasts((current) => [
      { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, tone: "information" as const, title: msg },
      ...current,
    ].slice(0, 3));
  // Toast's auto-dismiss effect lists onDismiss as a dependency. Recreating
  // this handler on every landing re-render cancelled and re-armed the timer,
  // so any unrelated state change kept a toast on screen indefinitely.
  const dismissToast = useCallback(
    (id: string) => setToasts((current) => current.filter((toast) => toast.id !== id)),
    [],
  );
  const claimDemo = () => { setDemoCredits((c) => c + 500); notify("+500 demo credits added. Simulated only."); };

  return (
    <div className="landing min-h-full bg-[var(--bg)] text-[var(--text)]" data-scene={activeSection}>
      <a
        href="#experience"
        className="sr-only z-[70] inline-flex min-h-11 min-w-11 items-center rounded-md bg-[var(--cyan)] px-3 py-2 font-bold text-[#04141a] focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to content
      </a>

      <ToastViewport toasts={toasts} onDismiss={dismissToast} duration={2400} />

      <header className="landing-header glass-float fixed inset-x-0 top-0 z-50" data-scrolled={scrolled}>
        <div className="mx-auto flex h-[68px] max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
          <a href="#experience" aria-label="NeonVegas home" className="flex min-h-[var(--tap-min)] items-center rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cyan)]">
            <Brand />
          </a>

          <nav aria-label="Homepage sections" className="hidden items-center gap-1 lg:flex">
            {PRIMARY_NAV.map((id) => {
              const section = SECTIONS.find((item) => item.id === id)!;
              return (
                <a
                  key={id}
                  href={`#${id}`}
                  aria-current={activeSection === id ? "location" : undefined}
                  className="landing-nav-link rounded-full px-4 py-2 text-[var(--text-xs)] font-bold uppercase tracking-[0.16em] text-[var(--text-muted)] transition-colors hover:bg-[color-mix(in_srgb,var(--text)_6%,transparent)] hover:text-[var(--text)]"
                >
                  {section.label}
                </a>
              );
            })}
          </nav>

          <div className="hidden items-center gap-1 lg:flex">
            {TOOLS.map(({ label, to, icon: Icon }) => (
              <button
                key={label}
                type="button"
                onClick={() => openProtected(to)}
                aria-label={`${label} — available after sign-in`}
                title={`${label} — available after sign-in`}
                className="landing-util grid h-11 w-11 place-items-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[color-mix(in_srgb,var(--text)_6%,transparent)] hover:text-[var(--cyan)]"
              >
                <Icon size={18} aria-hidden />
              </button>
            ))}
            <button
              type="button"
              onClick={() => navigate("/login")}
              className="min-h-11 rounded-[var(--radius-chip)] px-3 text-[var(--text-sm)] font-bold text-[var(--text-muted)] transition-colors hover:text-[var(--text)]"
            >
              Sign in
            </button>
            <NavButton onClick={() => navigate("/register")}>Enter <ArrowRight size={16} /></NavButton>
          </div>

          <button
            type="button"
            onClick={() => setMenuOpen((value) => !value)}
            aria-expanded={menuOpen}
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            className="glass grid h-11 w-11 place-items-center rounded-[var(--radius-input)] lg:hidden"
          >
            {menuOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>

        {menuOpen ? (
          <nav aria-label="Mobile navigation" className="glass-float mx-4 mb-4 max-h-[70vh] overflow-y-auto rounded-[var(--radius-card)] p-3 lg:hidden">
            <p className="cinematic-label mb-2 px-2" aria-live="polite">Now viewing · {activeLabel}</p>
            {SECTIONS.map((section) => (
              <a
                key={section.id}
                href={`#${section.id}`}
                onClick={() => setMenuOpen(false)}
                aria-current={activeSection === section.id ? "location" : undefined}
                className="min-h-11 rounded-[var(--radius-input)] px-3 py-2 text-[var(--text-sm)] font-bold text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
              >
                <span className="mr-3 text-[var(--cyan)]">{section.index}</span>{section.label}
              </a>
            ))}
            <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[var(--hairline)] pt-3">
              {TOOLS.map(({ label, to, icon: Icon }) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => openProtected(to)}
                  className="glass flex min-h-11 flex-col items-center justify-center gap-1 rounded-[var(--radius-input)] px-1 text-[10px] font-bold text-[var(--text-muted)]"
                >
                  <Icon size={17} aria-hidden /> {label}
                </button>
              ))}
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <NavButton variant="ghost" onClick={() => navigate("/login")}>Sign in</NavButton>
              <NavButton onClick={() => navigate("/register")}>Enter</NavButton>
            </div>
          </nav>
        ) : null}
      </header>

      <main id="main-content">
        {/* SECTION 1 — THE CITY */}
        <section id="experience" className="landing-section cinematic-hero relative isolate overflow-hidden pb-16 pt-[112px] sm:pb-24 sm:pt-[136px]">
          <div aria-hidden className="absolute inset-0 -z-20">
            <ArtImage artwork={ART.hero} eager />
            <div className="absolute inset-0 bg-gradient-to-r from-[var(--bg)] via-[color-mix(in_srgb,var(--bg)_78%,transparent)] to-[color-mix(in_srgb,var(--bg)_24%,transparent)]" />
            <div className="absolute inset-0 bg-gradient-to-t from-[var(--bg)] via-transparent to-transparent" />
          </div>
          <CinematicCity />
          <div aria-hidden className="cinematic-hero__scrim" />
          <div className="mx-auto max-w-7xl px-4 sm:px-6">
            <Reveal className="max-w-3xl">
              <p className="eyebrow flex items-center gap-2">
                <Sparkles size={13} aria-hidden /> Futuristic Las Vegas · 2077
              </p>
              <h1 className="cinematic-title display-title mt-5 text-[var(--text)]">
                The city never <span className="gradient-text">sleeps.</span>
              </h1>
              <p className="mt-6 max-w-xl text-[var(--text-base)] leading-relaxed text-[var(--text-muted)] sm:text-[var(--text-lg)]">
                Step into a cinematic demo casino where luxury Vegas energy meets neon night-city atmosphere. Explore the floor, discover your favorites, and play with simulated credits.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <NavButton onClick={() => navigate("/register")}>Create your identity <ArrowRight size={16} /></NavButton>
                <button
                  type="button"
                  onClick={() => scrollTo("games")}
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
          <div aria-hidden className="cinematic-scroll-cue absolute bottom-6 right-5 hidden text-[10px] font-bold uppercase tracking-[0.3em] text-[var(--text-muted)] lg:flex lg:items-center lg:gap-3">
            Scroll to enter <span className="cinematic-scroll-cue__line" />
          </div>
        </section>

        {/* SECTION 2 — THE ENTRANCE */}
        <section id="entrance" className="landing-section scroll-mt-24">
          <div className="mx-auto grid max-w-7xl gap-10 px-4 py-20 sm:px-6 sm:py-28 lg:grid-cols-[1fr_1.05fr] lg:items-center">
            <Reveal>
              <SectionLabel index="02">The entrance</SectionLabel>
              <h2 className="display-title mt-5 text-[var(--text-3xl)] text-[var(--text)] sm:text-[var(--text-4xl)]">
                Beyond the neon, <span className="gradient-text">a destination.</span>
              </h2>
              <p className="mt-5 max-w-xl text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)] sm:text-[var(--text-base)]">
                The casino threshold is a visual introduction to the real application behind it. Create an account or sign in to reach the lobby, rooms and account surfaces — nothing here pretends to be a live access panel.
              </p>
              <div className="mt-7 flex flex-wrap gap-3">
                <NavButton onClick={() => navigate("/register")}>Enter the casino <ArrowRight size={16} /></NavButton>
                <button
                  type="button"
                  onClick={() => scrollTo("games")}
                  className="glass inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-chip)] px-5 font-display text-[var(--text-sm)] font-bold text-[var(--text)] hover:border-[var(--cyan)]"
                >
                  Preview the floor <ChevronRight size={16} />
                </button>
              </div>
              <dl className="mt-9 grid max-w-lg grid-cols-3 gap-3 text-[var(--text-xs)]">
                {[
                  { term: "Access", detail: "Real sign-in" },
                  { term: "Credits", detail: "Simulated" },
                  { term: "Outcomes", detail: "Server-owned" },
                ].map((item) => (
                  <div key={item.term} className="rounded-[var(--radius-input)] border border-[var(--hairline)] bg-[var(--surface-2)] p-3">
                    <dt className="font-bold uppercase tracking-[0.16em] text-[var(--text-muted)]">{item.term}</dt>
                    <dd className="mt-1 font-display font-bold text-[var(--text)]">{item.detail}</dd>
                  </div>
                ))}
              </dl>
            </Reveal>

            <Reveal delay={0.08}>
              <div className="glass-depth rounded-[var(--radius-xl)] p-2 shadow-lg">
                <CinematicEntrance className="aspect-[3/2] w-full rounded-[var(--radius-card)]" />
              </div>
              <p className="mt-3 text-center text-[var(--text-xs)] text-[var(--text-muted)]">
                Original vector environment · architectural detail, no fabricated status display
              </p>
            </Reveal>
          </div>
        </section>

        {/* SECTION 3 — THE GAMES */}
        <section id="games" className="landing-section scroll-mt-24">
          <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-24">
            <Reveal>
              <SectionLabel index="03">The game universe</SectionLabel>
              <div className="mt-5 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h2 className="display-title text-[var(--text-3xl)] text-[var(--text)] sm:text-[var(--text-4xl)]">Five rooms. One neon district.</h2>
                  <p className="mt-4 max-w-2xl text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)] sm:text-[var(--text-base)]">
                    Each room has its own environment and presentation. Gameplay and settlement stay server-authoritative; the artwork is original to this experience.
                  </p>
                </div>
                <p className="rounded-full border border-[var(--hairline)] px-3 py-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[var(--text-muted)]">
                  Editorial showcase · not a live ranking
                </p>
              </div>
            </Reveal>

            <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {SHOWCASE.map((game, i) => (
                <Reveal key={game.name} delay={i * 0.05} className={i === 0 ? "sm:col-span-2 lg:col-span-2" : ""}>
                  <button
                    type="button"
                    onClick={() => openGame(game.to)}
                    className="showcase-card group relative flex min-h-[280px] w-full flex-col justify-end overflow-hidden rounded-[var(--radius-xl)] border border-[var(--hairline)] bg-[var(--surface)] text-left shadow-md"
                    style={{ "--card-accent": `var(${sceneForGame(game.code).accent})` } as CSSProperties}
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
                        <span>
                          <span className="block font-display text-[var(--text-xl)] font-bold text-[var(--text)]">{game.name}</span>
                          <span className="mt-1 block max-w-md text-[var(--text-xs)] leading-relaxed text-[var(--text-muted)]">{game.description}</span>
                        </span>
                        <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[color-mix(in_srgb,var(--card-accent)_90%,transparent)] text-[#04141a] transition-transform group-hover:translate-x-0.5">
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
                    onClick={() => navigate("/register", { state: { from: "/discover" } })}
                    className="mt-6 inline-flex min-h-11 items-center gap-2 text-[var(--text-sm)] font-bold text-[var(--cyan)]"
                  >
                    See what&apos;s inside <ArrowUpRight size={16} />
                  </button>
                </Surface>
              </Reveal>
            </div>
          </div>
        </section>

        {/* SECTION 4 — REWARDS */}
        <section id="rewards" className="landing-section relative isolate overflow-hidden scroll-mt-24">
          <div aria-hidden className="absolute inset-0 -z-10">
            <ArtImage artwork={ART.casino} />
            <div className="absolute inset-0 bg-gradient-to-r from-[var(--bg)] via-[color-mix(in_srgb,var(--bg)_86%,transparent)] to-[color-mix(in_srgb,var(--bg)_52%,transparent)]" />
          </div>
          <div className="mx-auto grid max-w-7xl gap-8 px-4 py-20 sm:px-6 sm:py-28 lg:grid-cols-[1fr_1fr]">
            <Reveal>
              <SectionLabel index="04">Progress, not promises</SectionLabel>
              <h2 className="display-title mt-5 text-[var(--text-3xl)] text-[var(--text)] sm:text-[var(--text-4xl)]">Rewards tied to your play.</h2>
              <p className="mt-4 max-w-xl text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)] sm:text-[var(--text-base)]">
                The rewards and promotions screens read your actual account and activity. If a service is unavailable, the app says so — it never fills the gap with invented offers.
              </p>
              <NavButton onClick={() => navigate("/register", { state: { from: "/rewards" } })} className="mt-7">
                View rewards <ArrowRight size={16} />
              </NavButton>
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
                <div className="mt-6 border-t border-[var(--hairline)] pt-4">
                  <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
                    Demo balance: <span className="font-mono font-bold text-[var(--cyan)]">{demoCredits.toLocaleString()}</span> simulated credits only. This is an informational demo, not a wallet or gameplay sandbox: it never places a bet, moves a balance or opens a game socket.
                  </p>
                  <button
                    type="button"
                    onClick={claimDemo}
                    className="glass mt-3 inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-chip)] px-5 font-display text-[var(--text-sm)] font-bold text-[var(--text)] hover:border-[var(--cyan)]"
                  >
                    Claim demo credits <Gift size={16} aria-hidden />
                  </button>
                </div>
              </Surface>
            </Reveal>
          </div>
        </section>

        {/* SECTION 5 — THE VIP WORLD */}
        <section id="vip" className="landing-section relative isolate overflow-hidden scroll-mt-24">
          <div aria-hidden className="absolute inset-0 -z-10">
            <ArtImage artwork={ART.vip} />
            <div className="absolute inset-0 bg-gradient-to-l from-[var(--bg)] via-[color-mix(in_srgb,var(--bg)_82%,transparent)] to-[color-mix(in_srgb,var(--bg)_40%,transparent)]" />
          </div>
          <div className="mx-auto max-w-7xl px-4 py-20 sm:px-6 sm:py-28">
            <Reveal className="ml-auto max-w-2xl text-right">
              <div className="flex justify-end"><SectionLabel index="05">The VIP world</SectionLabel></div>
              <h2 className="display-title mt-5 text-[var(--text-3xl)] text-[var(--text)] sm:text-[var(--text-4xl)]">VIP, earned in the open.</h2>
              <p className="mt-4 text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)] sm:text-[var(--text-base)]">
                Your tier and progress come from the VIP service. The lounge is a visual expression of status, not a promise of winnings.
              </p>
              <div className="mt-7 flex justify-end">
                <NavButton onClick={() => navigate("/register", { state: { from: "/vip" } })}>Enter the lounge <Crown size={16} /></NavButton>
              </div>
            </Reveal>
          </div>
        </section>

        {/* SECTION 6 — THE TOURNAMENT ARENA */}
        <section id="tournaments" className="landing-section scroll-mt-24">
          <div className="mx-auto grid max-w-7xl gap-10 px-4 py-20 sm:px-6 sm:py-28 lg:grid-cols-[1.05fr_1fr] lg:items-center">
            <Reveal>
              <SectionLabel index="06">Tournament arena</SectionLabel>
              <h2 className="display-title mt-5 text-[var(--text-3xl)] text-[var(--text)] sm:text-[var(--text-4xl)]">
                Competition belongs <span className="gradient-text">on the record.</span>
              </h2>
              <p className="mt-5 max-w-xl text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)] sm:text-[var(--text-base)]">
                The leaderboard is the real competitive surface: it reads recorded results from the platform. No event schedule, entrant count or live tournament status is invented here.
              </p>
              <div className="mt-7 flex flex-wrap gap-3">
                <NavButton onClick={() => navigate("/register", { state: { from: "/leaderboard" } })}>
                  View leaderboard <Trophy size={16} />
                </NavButton>
                <button
                  type="button"
                  onClick={() => navigate("/register", { state: { from: "/fairness" } })}
                  className="glass inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-chip)] px-5 font-display text-[var(--text-sm)] font-bold text-[var(--text)] hover:border-[var(--cyan)]"
                >
                  Verify fairness <ShieldCheck size={16} />
                </button>
              </div>
            </Reveal>

            <Reveal delay={0.08}>
              <div className="arena-panel holo-panel relative overflow-hidden rounded-[var(--radius-xl)]">
                <div className="holo-scan" aria-hidden />
                <div aria-hidden className="absolute inset-0 opacity-45"><ArtImage artwork={ART.crash} /></div>
                <div aria-hidden className="arena-bracket absolute inset-6">
                  <span /><span /><span /><span /><span /><span />
                </div>
                <div className="relative flex min-h-[320px] flex-col justify-end p-6">
                  <p className="eyebrow eyebrow-gold">Recorded results</p>
                  <p className="mt-2 font-display text-[var(--text-xl)] font-bold text-[var(--text)]">Rankings from real activity</p>
                  <p className="mt-2 max-w-sm text-[var(--text-xs)] leading-relaxed text-[var(--text-muted)]">
                    The arena is a presentation of the leaderboard surface, not a simulated event feed.
                  </p>
                </div>
              </div>
            </Reveal>
          </div>
        </section>

        {/* SECTION 7 — THE COMMUNITY */}
        <section id="community" className="landing-section relative isolate overflow-hidden scroll-mt-24">
          <div aria-hidden className="absolute inset-0 -z-10 bg-[radial-gradient(60%_50%_at_80%_35%,color-mix(in_srgb,var(--purple)_18%,transparent),transparent_75%)]" />
          <div className="mx-auto max-w-7xl px-4 py-20 sm:px-6 sm:py-28">
            <Reveal>
              <SectionLabel index="07">The community</SectionLabel>
              <h2 className="display-title mt-5 text-[var(--text-3xl)] text-[var(--text)] sm:text-[var(--text-4xl)]">Your circle lives inside the app.</h2>
              <p className="mt-4 max-w-2xl text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)] sm:text-[var(--text-base)]">
                No fabricated player counts or live status badges. After sign-in, referrals, in-app notifications and support are the real places where the social side of the platform lives.
              </p>
            </Reveal>

            <div className="mt-10 grid gap-4 md:grid-cols-3">
              {[
                { title: "Referrals", body: "Your code and referral activity, from your own account.", to: "/referral", icon: Users, protected: true },
                { title: "Notifications", body: "In-app messages only — never a fake external alert.", to: "/notifications", icon: Bell, protected: true },
                { title: "Support", body: "Help and responsible-play information without signing in.", to: "/support", icon: ShieldCheck, protected: false },
              ].map((item, i) => {
                const Icon = item.icon;
                return (
                  <Reveal key={item.title} delay={i * 0.06}>
                    <button
                      type="button"
                      onClick={() => item.protected ? openProtected(item.to) : navigate(item.to)}
                      className="community-card group flex h-full min-h-[196px] w-full flex-col justify-between rounded-[var(--radius-xl)] border border-[var(--hairline)] bg-[var(--surface)] p-5 text-left"
                    >
                      <span aria-hidden className="grid h-11 w-11 place-items-center rounded-xl bg-[color-mix(in_srgb,var(--cyan)_12%,transparent)] text-[var(--cyan)]">
                        <Icon size={20} />
                      </span>
                      <span>
                        <span className="block font-display text-[var(--text-lg)] font-bold text-[var(--text)]">{item.title}</span>
                        <span className="mt-2 block text-[var(--text-xs)] leading-relaxed text-[var(--text-muted)]">{item.body}</span>
                        <span className="mt-4 inline-flex items-center gap-2 text-[var(--text-sm)] font-bold text-[var(--cyan)]">
                          {item.protected ? "Available after sign-in" : "Open support"} <ArrowUpRight size={15} />
                        </span>
                      </span>
                    </button>
                  </Reveal>
                );
              })}
            </div>

            <div aria-hidden className="community-network mt-10 flex justify-center">
              <svg viewBox="0 0 620 92" className="h-20 w-full max-w-2xl" focusable="false">
                <path d="M40 46 170 18 310 62 450 24 580 46M40 46 170 74 310 62 450 70 580 46" fill="none" stroke="var(--cyan)" strokeOpacity="0.28" strokeWidth="1.5" />
                {[40, 170, 310, 450, 580].map((x, i) => (
                  <circle key={x} cx={x} cy={i % 2 === 0 ? 46 : i === 1 ? 18 : i === 3 ? 24 : 62} r={i === 2 ? 7 : 5} fill="var(--cyan)" opacity={i === 2 ? 0.9 : 0.5} />
                ))}
              </svg>
            </div>
          </div>
        </section>

        {/* SECTION 8 — THE FINAL DESTINATION */}
        <section id="about" className="landing-section scroll-mt-24">
          <div id="final" className="mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-24">
            <Reveal>
              <Surface className="final-stage overflow-hidden p-6 sm:p-10">
                <div className="grid gap-10 lg:grid-cols-[1.1fr_.9fr] lg:items-center">
                  <div>
                    <SectionLabel index="08">Final destination</SectionLabel>
                    <h2 className="cinematic-title display-title mt-5 text-[var(--text)]">A premium demo, built with intent.</h2>
                    <p className="mt-5 max-w-2xl text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)] sm:text-[var(--text-base)]">
                      NeoVegas combines the glamour of Las Vegas with a cinematic cyberpunk skyline. It is a demonstration interface: all credits are simulated, all activity is clearly labelled, and no real-money transaction is implied.
                    </p>
                    <div className="mt-7 flex flex-wrap gap-3">
                      <NavButton onClick={() => navigate("/register")}>Create account <ArrowRight size={16} /></NavButton>
                      <NavButton variant="ghost" onClick={() => navigate("/login")}>Sign in</NavButton>
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {[
                      { icon: Dice5, title: "Original identity", body: "A signature mark, motif and art language." },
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
          </div>
        </section>
      </main>

      <footer className="border-t border-[var(--hairline)] px-4 py-8 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <Brand />
            <p className="mt-3 max-w-xl text-[var(--text-xs)] leading-relaxed text-[var(--text-muted)]">
              © 2077 NeoVegas Demo. Fictional experience — no real-money gambling, deposits, withdrawals or payment processing.
            </p>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2 text-[var(--text-xs)] font-semibold text-[var(--text-muted)] [&>a]:inline-flex [&>a]:min-h-11 [&>a]:items-center">
            <a href="#games" className="inline-flex min-h-11 min-w-11 items-center justify-center hover:text-[var(--cyan)]">Games</a>
            <a href="#rewards" className="inline-flex min-h-11 min-w-11 items-center justify-center hover:text-[var(--cyan)]">Rewards</a>
            <a href="#vip" className="inline-flex min-h-11 min-w-11 items-center justify-center hover:text-[var(--cyan)]">VIP</a>
            <a href="#tournaments" className="inline-flex min-h-11 min-w-11 items-center justify-center hover:text-[var(--cyan)]">Tournaments</a>
            <a href="#community" className="inline-flex min-h-11 min-w-11 items-center justify-center hover:text-[var(--cyan)]">Community</a>
            <Link to="/legal/terms" className="inline-flex min-h-11 min-w-11 items-center justify-center hover:text-[var(--cyan)]">Terms</Link>
            <Link to="/legal/privacy" className="inline-flex min-h-11 min-w-11 items-center justify-center hover:text-[var(--cyan)]">Privacy</Link>
            <Link to="/legal/disclaimer" className="inline-flex min-h-11 min-w-11 items-center justify-center hover:text-[var(--cyan)]">Disclaimer</Link>
            <Link to="/legal/refunds" className="inline-flex min-h-11 min-w-11 items-center justify-center hover:text-[var(--cyan)]">Refunds</Link>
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
