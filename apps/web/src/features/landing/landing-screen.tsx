import { lazy, Suspense, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useSelector } from "react-redux";
import { motion, useReducedMotion } from "framer-motion";
import {
  ArrowRight,
  Sparkles,
  Shield,
  Zap,
  Crown,
  Star,
  Gem,
  Diamond,
  Menu,
  X,
  Trophy,
  Gift,
  Users,
  Wallet,
  ChevronRight,
  Gamepad2,
  CircleDot,
  Spade,
  Club,
  Coins,
  BadgeCheck,
  Rocket,
} from "lucide-react";
import {
  BrandBadge,
  BrandDivider,
  BrandFrame,
  BrandLogo,
  BrandStatus,
} from "@gp/ui";
import { AppShell } from "../../components/app-shell.js";
import { SplashScreen } from "../auth/splash-screen.js";
import type { RootState } from "../../app/store.js";

const HomeScreen = lazy(() => import("../lobby/home-screen.js").then((m) => ({ default: m.HomeScreen })));

const NAV = [
  { label: "HOME", href: "#home" },
  { label: "GAMES", href: "#games" },
  { label: "REWARDS", href: "#promotions" },
  { label: "VIP CLUB", href: "#vip" },
  { label: "ABOUT", href: "#about" },
] as const;

/** Only real routes are playable. Unreleased games stay visible and honest. */
const GAMES = [
  { title: "CYBER SLOTS", desc: "Neon reels and fast spins in a futuristic arcade lounge.", icon: Gamepad2, tag: "POPULAR", to: "/slot", scene: "slots", accent: "var(--brand-purple)" },
  { title: "NEON ROULETTE", desc: "A glowing wheel of fortune with cinematic spins.", icon: CircleDot, tag: "LIVE", to: "/roulette", scene: "roulette", accent: "var(--brand-cyan)" },
  { title: "BLACKJACK 2077", desc: "High-stakes strategy under neon lights.", icon: Spade, tag: "CLASSIC", to: "/blackjack", scene: "blackjack", accent: "var(--brand-blue)" },
  { title: "DIGITAL POKER", desc: "Read the table, own the bluff, and play the long game.", icon: Club, tag: "TABLE", to: "/poker", scene: "poker", accent: "var(--brand-pink)" },
  { title: "CRASH", desc: "Watch the multiplier climb and cash out before it flies.", icon: Rocket, tag: "SIGNATURE", to: "/crash", scene: "crash", accent: "var(--brand-gold)" },
  { title: "BACCARAT", desc: "Fast, elegant rounds in a holographic salon.", icon: Diamond, tag: "FUTURE", scene: "baccarat", accent: "var(--brand-text-muted)" },
  { title: "LUCKY WHEEL", desc: "Daily spins and bonus drops in the rewards district.", icon: Coins, tag: "FUTURE", scene: "wheel", accent: "var(--brand-text-muted)" },
] as const;

const PROMOS = [
  { title: "WELCOME BONUS", body: "Start with a bonus when you create your account and explore the lobby.", accent: "var(--brand-pink)", icon: Gift },
  { title: "DAILY REWARDS", body: "Come back every day for loyalty rewards, streak boosts and surprise drops.", accent: "var(--brand-cyan)", icon: Star },
  { title: "RAFFLE & LEADERBOARD", body: "Climb the standings and compete for seasonal prizes in the arena.", accent: "var(--brand-gold)", icon: Trophy },
  { title: "VIP & RAKEBACK", body: "Level up with every wager and unlock rakeback plus loyalty coins.", accent: "var(--brand-purple)", icon: Crown },
  { title: "REFER & EARN", body: "Invite friends and earn rewards when they join the action.", accent: "var(--brand-blue)", icon: Users },
] as const;

const TIERS = [
  { name: "SILVER CLASS", label: "Entry Elite", perks: ["Priority tables", "Weekly drops", "Silver badge"], color: "var(--brand-text-muted)", icon: Star },
  { name: "GOLD CLASS", label: "Luxury Access", perks: ["Enhanced rewards", "Gold lounge", "Exclusive events"], color: "var(--brand-gold)", icon: Crown },
  { name: "PLATINUM CLASS", label: "High Roller", perks: ["Platinum multipliers", "Personal host", "Early access"], color: "var(--brand-purple)", icon: Gem },
  { name: "DIAMOND ELITE", label: "Night City Legend", perks: ["Diamond aura", "All-access VIP", "Legendary status"], color: "var(--brand-cyan)", icon: Diamond },
] as const;

const FEATURED = [
  { scene: "vegas", label: "The skyline", eyebrow: "District 07", title: "The city never sleeps", accent: "cyan" },
  { scene: "lobby", label: "The floor", eyebrow: "The floor", title: "Every table has a story", accent: "blue" },
  { scene: "vip", label: "The lounge", eyebrow: "Members only", title: "Behind the velvet rope", accent: "gold" },
] as const;

type NeonButtonProps = {
  children: React.ReactNode;
  variant?: "primary" | "ghost";
  className?: string;
  to?: string;
  href?: string;
  onClick?: () => void;
};

function NeonButton({ children, variant = "primary", className = "", to, href, onClick }: NeonButtonProps) {
  const base = "neo-button inline-flex min-h-[var(--tap-min)] items-center justify-center gap-2 rounded-xl px-6 py-3 font-display text-sm font-bold tracking-wide transition-all duration-200 hover:-translate-y-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cyan)]";
  const styles = variant === "primary"
    ? "bg-[var(--grad-brand)] text-[var(--brand-text)] shadow-[0_10px_28px_color-mix(in_srgb,var(--brand-blue)_24%,transparent)]"
    : "glass-panel text-[var(--text)] hover:border-[color-mix(in_srgb,var(--cyan)_60%,transparent)]";
  const classes = `${base} ${styles} ${className}`.trim();
  if (to) return <Link to={to} className={classes} onClick={onClick}>{children}</Link>;
  if (href) return <a href={href} className={classes} onClick={onClick}>{children}</a>;
  return <button type="button" onClick={onClick} className={classes}>{children}</button>;
}

function SectionHeading({ eyebrow, title, body }: { eyebrow: string; title: string; body: string }) {
  return (
    <div className="mx-auto max-w-3xl text-center">
      <p className="text-[11px] font-bold uppercase tracking-[0.32em] text-[var(--cyan)]">{eyebrow}</p>
      <h2 className="mt-3 font-display text-3xl font-extrabold tracking-[var(--tracking-heading)] text-[var(--text)] sm:text-5xl">{title}</h2>
      <p className="mt-4 text-base leading-relaxed text-[var(--text-muted)] sm:text-lg">{body}</p>
    </div>
  );
}

/** Honest, token-driven reassurance panel in place of fabricated live counters. */
function AssurancePanel() {
  const facts = [
    { label: "Round fairness", value: "SHA-256 commitment", color: "var(--cyan)", icon: Shield },
    { label: "Payouts", value: "Instant on cash-out", color: "var(--success)", icon: Zap },
    { label: "Precision", value: "8 decimals", color: "var(--primary)", icon: BadgeCheck },
    { label: "Eligibility", value: "18+ only", color: "var(--warning)", icon: Wallet },
  ];
  return (
    <BrandFrame accent="cyan" className="rounded-2xl px-5 py-4 sm:px-6">
      <p className="text-[11px] font-bold uppercase tracking-[0.28em] text-[var(--cyan)]">Built on trust</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {facts.map((fact) => (
          <div key={fact.label} className="flex items-start gap-3">
            <fact.icon size={18} className="mt-0.5 shrink-0" style={{ color: fact.color }} aria-hidden />
            <div>
              <p className="text-xs text-[var(--text-muted)]">{fact.label}</p>
              <p className="font-display text-sm font-bold text-[var(--text)]">{fact.value}</p>
            </div>
          </div>
        ))}
      </div>
    </BrandFrame>
  );
}

export function LandingScreen() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [featuredIndex, setFeaturedIndex] = useState(0);
  const [demoCredits, setDemoCredits] = useState(5000);
  const [toast, setToast] = useState<string | null>(null);
  const reduce = useReducedMotion();
  const featured = FEATURED[featuredIndex]!;

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 2400);
    return () => window.clearTimeout(id);
  }, [toast]);

  const claimDemo = () => {
    setDemoCredits((credits) => credits + 500);
    setToast("+500 demo credits added. Simulated only.");
  };

  const fadeUp = { hidden: { opacity: 0, y: reduce ? 0 : 24 }, show: { opacity: 1, y: 0, transition: { duration: 0.55 } } };

  return (
    <div className="min-h-full bg-[var(--bg)] text-[var(--text)]">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[80] focus:rounded-lg focus:bg-[var(--surface-2)] focus:px-4 focus:py-2 focus:font-bold focus:text-[var(--text)]">
        Skip to content
      </a>

      {toast ? (
        <div role="status" className="fixed right-4 top-4 z-[70] glass-panel neon-border-cyan rounded-xl px-4 py-3 text-sm font-semibold text-[var(--cyan)] shadow-lg">
          {toast}
        </div>
      ) : null}

      <header className="fixed inset-x-0 top-0 z-50 border-b border-[var(--hairline)] bg-[color-mix(in_srgb,var(--bg)_62%,transparent)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6">
          <Link to="/" aria-label="NEON EMPIRE home" className="flex min-h-[var(--tap-min)] items-center gap-3 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cyan)]">
            <BrandLogo variant="horizontal" height={34} tone="auto" decorative />
          </Link>
          <nav aria-label="Primary" className="hidden items-center gap-6 lg:flex">
            {NAV.map((item) => (
              <a key={item.label} href={item.href} className="group relative rounded text-xs font-bold tracking-[0.2em] text-[var(--text-muted)] hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--cyan)]">
                {item.label}
                <span className="absolute -bottom-2 left-0 h-[2px] w-0 bg-[var(--grad-signature)] transition-all duration-300 group-hover:w-full group-focus-visible:w-full" />
              </a>
            ))}
          </nav>
          <div className="hidden items-center gap-3 lg:flex">
            <span className="glass-panel rounded-xl px-3 py-2 text-xs font-bold text-[var(--warning)]">
              <Wallet size={14} className="mr-1 inline" aria-hidden /> {demoCredits.toLocaleString()} DEMO
            </span>
            <NeonButton to="/login" variant="ghost" className="!px-4 !py-2">LOGIN</NeonButton>
            <NeonButton to="/register" className="!px-4 !py-2">SIGN UP</NeonButton>
          </div>
          <button
            type="button"
            className="min-h-[var(--tap-min)] min-w-[var(--tap-min)] rounded-lg border border-[var(--border)] bg-[var(--glass)] p-2 lg:hidden"
            onClick={() => setMenuOpen((open) => !open)}
            aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? "landing-nav" : undefined}
          >
            {menuOpen ? <X size={20} aria-hidden /> : <Menu size={20} aria-hidden />}
          </button>
        </div>
        {menuOpen ? (
          <nav id="landing-nav" aria-label="Mobile" className="glass-panel mx-4 mb-4 grid gap-2 rounded-2xl p-4 lg:hidden">
            {NAV.map((item) => (
              <a key={item.label} href={item.href} onClick={() => setMenuOpen(false)} className="flex min-h-[var(--tap-min)] items-center rounded-lg px-3 py-2 text-sm font-bold tracking-wider text-[var(--text)] hover:bg-[var(--surface-2)]">
                {item.label}
              </a>
            ))}
            <div className="mt-2 grid grid-cols-2 gap-2">
              <NeonButton to="/login" variant="ghost" className="!px-4 !py-2">LOGIN</NeonButton>
              <NeonButton to="/register" className="!px-4 !py-2">SIGN UP</NeonButton>
            </div>
          </nav>
        ) : null}
      </header>

      <section id="home" className="relative overflow-hidden pt-28 sm:pt-32">
        <div aria-hidden className="pointer-events-none absolute inset-0" data-scene="vegas">
          <div className="absolute inset-0 bg-[var(--grad-hero)]" />
          <div className="absolute inset-0 cyber-grid opacity-25" />
          <div className="scanlines absolute inset-0" />
          <div className="absolute -left-20 top-20 h-72 w-72 rounded-full bg-[var(--brand-purple)]/20 blur-[120px] animate-pulse-glow" />
          <div className="absolute right-0 top-0 h-96 w-96 rounded-full bg-[var(--brand-cyan)]/15 blur-[130px]" />
          <svg className="absolute inset-x-0 bottom-0 h-[38%] w-full opacity-60" viewBox="0 0 1440 320" preserveAspectRatio="none">
            <defs>
              <linearGradient id="landing-skyline" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="var(--brand-purple)" stopOpacity="0.22" />
                <stop offset="100%" stopColor="var(--brand-void)" stopOpacity="1" />
              </linearGradient>
            </defs>
            <path fill="url(#landing-skyline)" d="M0,288L40,272L40,224L80,224L80,160L120,160L120,256L180,256L180,128L220,128L220,96L260,96L260,240L320,240L320,144L360,144L360,80L420,80L420,256L480,256L480,112L520,112L520,64L560,64L560,208L620,208L620,136L680,136L680,48L740,48L740,224L800,224L800,152L860,152L860,88L920,88L920,240L980,240L980,120L1040,120L1040,72L1100,72L1100,256L1160,256L1160,144L1220,144L1220,96L1280,96L1280,272L1340,272L1340,176L1400,176L1400,288L1440,288L1440,320L0,320Z" />
            <g stroke="var(--brand-cyan)" strokeOpacity="0.18" strokeWidth="1">
              {Array.from({ length: 30 }).map((_, i) => <line key={i} x1={i * 48} y1="0" x2={i * 48} y2="320" />)}
            </g>
          </svg>
          <motion.div className="absolute left-[10%] top-[24%] h-[2px] w-24 bg-gradient-to-r from-transparent via-[var(--brand-purple)] to-transparent" animate={reduce ? {} : { x: [0, 180, 0], opacity: [0.2, 1, 0.2] }} transition={{ duration: 8, repeat: Infinity }} />
          <motion.div className="absolute right-[15%] top-[34%] h-[2px] w-20 bg-gradient-to-r from-transparent via-[var(--brand-cyan)] to-transparent" animate={reduce ? {} : { x: [0, -140, 0], opacity: [0.2, 1, 0.2] }} transition={{ duration: 7, repeat: Infinity, delay: 1 }} />
        </div>

        <div id="main" tabIndex={-1} className="relative mx-auto grid max-w-7xl gap-12 px-4 pb-20 sm:px-6 lg:grid-cols-[1.05fr_.95fr] lg:pb-28 lg:pt-8">
          <motion.div variants={fadeUp} initial="hidden" animate="show" className="max-w-3xl">
            <span className="inline-flex items-center gap-2 rounded-full border border-[color-mix(in_srgb,var(--brand-cyan)_40%,transparent)] bg-[color-mix(in_srgb,var(--brand-cyan)_10%,transparent)] px-4 py-2 text-[11px] font-bold uppercase tracking-[0.25em] text-[var(--cyan)]">
              <Sparkles size={14} aria-hidden /> A living neon empire
            </span>
            <h1 className="mt-6 font-display text-5xl font-extrabold leading-[0.95] tracking-[var(--tracking-display)] sm:text-7xl">
              <span className="block text-[var(--text)]">ENTER THE</span>
              <span className="block bg-[var(--grad-signature)] bg-clip-text text-transparent">NEON EMPIRE</span>
            </h1>
            <p className="mt-6 max-w-2xl text-lg leading-relaxed text-[var(--text-muted)] sm:text-xl">
              A living city of light, luck and high stakes. Every game is its own scene. Own the night.
            </p>
            <div className="mt-8 flex flex-col gap-4 sm:flex-row">
              <NeonButton to="/register" className="sm:min-w-[220px]">ENTER THE EXPERIENCE <ArrowRight size={17} aria-hidden /></NeonButton>
              <NeonButton href="#games" variant="ghost" className="sm:min-w-[220px]">EXPLORE CASINO <ChevronRight size={17} aria-hidden /></NeonButton>
            </div>
            <div className="mt-8 flex flex-wrap items-center gap-4 text-xs font-semibold text-[var(--text-muted)]">
              <span className="flex items-center gap-2"><Shield size={15} className="text-[var(--cyan)]" aria-hidden /> Provably fair rounds</span>
              <span className="flex items-center gap-2"><Zap size={15} className="text-[var(--success)]" aria-hidden /> Instant cash-out</span>
              <span className="flex items-center gap-2"><BadgeCheck size={15} className="text-[var(--warning)]" aria-hidden /> 18+ only</span>
            </div>
            <div className="mt-10 max-w-md"><AssurancePanel /></div>
            <div className="mt-8 max-w-md"><BrandDivider label="Prism standard" /></div>
          </motion.div>

          <motion.div initial={{ opacity: 0, scale: reduce ? 1 : 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.7, delay: 0.15 }} className="relative">
            <BrandFrame accent={featured.accent} className="relative overflow-hidden rounded-[28px] p-4 sm:p-5" data-scene={featured.scene}>
              <div className="relative h-56 overflow-hidden rounded-2xl border border-[var(--hairline)] bg-[var(--grad-hero)]">
                <div aria-hidden className="absolute inset-0 bg-[var(--grad-surface)] opacity-70" />
                <div aria-hidden className="absolute -right-8 -top-8 h-40 w-40 rounded-full bg-[var(--brand-pink)]/20 blur-3xl" />
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[var(--brand-void)] to-transparent p-5 pt-16">
                  <p className="text-[11px] font-bold uppercase tracking-[0.28em] text-[var(--cyan)]">{featured.eyebrow}</p>
                  <h2 className="mt-1 font-display text-2xl font-extrabold text-[var(--text)]">{featured.title}</h2>
                </div>
              </div>
              <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Choose featured experience">
                {FEATURED.map((item, index) => (
                  <button
                    key={item.scene}
                    type="button"
                    aria-pressed={index === featuredIndex}
                    onClick={() => setFeaturedIndex(index)}
                    className="min-h-[var(--tap-min)] rounded-[var(--radius-chip)] border border-[var(--border)] bg-[var(--surface-2)] px-4 text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] transition-colors hover:border-[var(--cyan)] hover:text-[var(--text)] aria-pressed:border-[var(--cyan)] aria-pressed:text-[var(--cyan)]"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                <dl>
                  <BrandStatus label="Round fairness" value="SHA-256" accent="cyan" />
                </dl>
                <dl>
                  <BrandStatus label="Precision" value="8 DECIMALS" accent="gold" />
                </dl>
              </div>
              <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-[0.25em] text-[var(--warning)]">The lobby</p>
                  <h3 className="mt-1 font-display text-xl font-bold text-[var(--text)]">Neon Control Deck</h3>
                </div>
                <BrandBadge accent="cyan">Ready to play</BrandBadge>
              </div>
              <p className="mt-4 text-sm leading-relaxed text-[var(--text-muted)]">
                One account, one wallet, every game. Balances are canonical to 8 decimals and every stake carries an idempotency key.
              </p>
              <div className="mt-5 flex flex-wrap gap-3">
                <NeonButton to="/register" className="!px-4 !py-2.5 !text-xs">CREATE ACCOUNT</NeonButton>
                <NeonButton to="/crash" variant="ghost" className="!px-4 !py-2.5 !text-xs"><Rocket size={15} aria-hidden /> EXPLORE CRASH</NeonButton>
              </div>
            </BrandFrame>
          </motion.div>
        </div>
      </section>

      <section id="games" className="relative py-20 sm:py-28">
        <div aria-hidden className="pointer-events-none absolute inset-0" data-scene="lobby">
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,color-mix(in_srgb,var(--brand-purple)_16%,transparent),transparent_60%)]" />
        </div>
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <SectionHeading eyebrow="Gaming lobby" title="Choose Your Arena" body="Step into immersive game rooms built like neon arcade machines. Every live game below is available as soon as you sign in." />
          <div className="mt-12 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
            {GAMES.map((game, index) => {
              const Icon = game.icon;
              const content = (
                <>
                  <div className="flex items-start justify-between gap-4">
                    <span className="grid h-14 w-14 place-items-center rounded-2xl border border-[var(--hairline)] bg-[var(--surface-2)]" style={{ color: game.accent }}>
                      <Icon size={28} aria-hidden />
                    </span>
                    <BrandBadge accent={game.accent === "var(--brand-text-muted)" ? "cyan" : "purple"}>{game.tag}</BrandBadge>
                  </div>
                  <h3 className="mt-5 font-display text-xl font-extrabold tracking-[var(--tracking-heading)] text-[var(--text)]">{game.title}</h3>
                  <p className="mt-3 min-h-[72px] text-sm leading-relaxed text-[var(--text-muted)]">{game.desc}</p>
                  <span className="mt-5 inline-flex min-h-[var(--tap-min)] items-center gap-2 rounded-xl border border-[var(--border)] px-4 text-xs font-bold tracking-wider text-[var(--text)]">
                    {"to" in game ? <>PLAY {game.title} <ArrowRight size={14} aria-hidden /></> : "COMING SOON"}
                  </span>
                </>
              );
              const className = "group relative flex flex-col items-start rounded-3xl border border-[var(--hairline)] bg-[var(--grad-surface)] p-6 text-left shadow-md transition-all duration-200 hover:-translate-y-1 hover:border-[var(--brand-edge)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cyan)]";
              return (
                <div key={game.title} data-scene={game.scene} className="h-full">
                  {"to" in game ? (
                    <Link to={game.to} aria-label={`Play ${game.title.toLowerCase()}`} className={`${className} h-full`} style={{ transitionDelay: `${index * 40}ms` }}>
                      {content}
                    </Link>
                  ) : (
                    <div className={`${className} h-full cursor-default opacity-80`}>
                      {content}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section id="promotions" className="relative overflow-hidden py-20 sm:py-28">
        <div aria-hidden className="pointer-events-none absolute inset-0" data-scene="promotions">
          <div className="absolute inset-0 bg-[linear-gradient(180deg,color-mix(in_srgb,var(--brand-purple)_12%,transparent),transparent_30%,transparent_70%,color-mix(in_srgb,var(--brand-purple)_12%,transparent))]" />
        </div>
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <SectionHeading eyebrow="Cyberpunk rewards" title="Holographic Rewards" body="Loyalty, rakeback, referrals and seasonal competitions — all tied to your account, not to a demo balance." />
          <div className="mt-12 grid gap-5 lg:grid-cols-2">
            {PROMOS.map((promo) => {
              const Icon = promo.icon;
              return (
                <BrandFrame key={promo.title} accent="purple" className="group relative overflow-hidden rounded-3xl p-6 sm:p-7">
                  <div aria-hidden className="absolute -right-12 -top-12 h-36 w-36 rounded-full opacity-40 blur-3xl transition-opacity group-hover:opacity-70" style={{ background: promo.accent }} />
                  <div className="relative flex flex-col gap-5 sm:flex-row sm:items-start">
                    <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-[var(--surface-2)]" style={{ color: promo.accent }}>
                      <Icon size={28} aria-hidden />
                    </span>
                    <div className="flex-1">
                      <p className="text-[11px] font-bold tracking-[0.28em]" style={{ color: promo.accent }}>ACCOUNT BENEFIT</p>
                      <h3 className="mt-2 font-display text-2xl font-extrabold text-[var(--text)]">{promo.title}</h3>
                      <p className="mt-3 text-sm leading-relaxed text-[var(--text-muted)]">{promo.body}</p>
                      <NeonButton to="/register" variant="ghost" className="mt-5 !px-4 !py-2.5 !text-xs">SIGN UP TO EXPLORE <ArrowRight size={14} aria-hidden /></NeonButton>
                    </div>
                  </div>
                </BrandFrame>
              );
            })}
          </div>
        </div>
      </section>

      <section id="vip" className="relative py-20 sm:py-28">
        <div aria-hidden className="pointer-events-none absolute inset-0" data-scene="vip">
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,color-mix(in_srgb,var(--brand-gold)_10%,transparent),transparent_45%),radial-gradient(ellipse_at_bottom,color-mix(in_srgb,var(--brand-purple)_14%,transparent),transparent_50%)]" />
        </div>
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <SectionHeading eyebrow="The elite district" title="VIP CLUB" body="Level up with every wager, unlock rakeback and collect loyalty coins. See your current tier after sign-in." />
          <div className="mt-12 grid gap-5 md:grid-cols-2 xl:grid-cols-4">
            {TIERS.map((tier) => {
              const Icon = tier.icon;
              return (
                <BrandFrame key={tier.name} accent="gold" className="group relative overflow-hidden rounded-3xl p-6">
                  <span aria-hidden className="absolute inset-x-0 top-0 h-1 bg-[var(--grad-gold)]" />
                  <span className="grid h-14 w-14 place-items-center rounded-2xl bg-[var(--surface-2)]" style={{ color: tier.color }}>
                    <Icon size={28} aria-hidden />
                  </span>
                  <h3 className="mt-5 font-display text-lg font-extrabold tracking-wide" style={{ color: tier.color }}>{tier.name}</h3>
                  <p className="mt-1 text-sm text-[var(--text-muted)]">{tier.label}</p>
                  <ul className="mt-5 space-y-3">
                    {tier.perks.map((perk) => (
                      <li key={perk} className="flex items-start gap-2 text-sm text-[var(--text-muted)]">
                        <span aria-hidden className="mt-1 h-1.5 w-1.5 rounded-full" style={{ background: tier.color }} />
                        {perk}
                      </li>
                    ))}
                  </ul>
                  <NeonButton to="/vip" variant="ghost" className="mt-6 w-full !px-4 !py-2.5 !text-xs">VIEW VIP <span className="sr-only">{tier.name}</span></NeonButton>
                </BrandFrame>
              );
            })}
          </div>
        </div>
      </section>

      <section id="about" className="relative overflow-hidden py-20 sm:py-24">
        <div aria-hidden className="pointer-events-none absolute inset-0" data-scene="slots">
          <div className="absolute inset-0 bg-[linear-gradient(135deg,color-mix(in_srgb,var(--brand-pink)_12%,transparent),color-mix(in_srgb,var(--brand-void)_20%,transparent),color-mix(in_srgb,var(--brand-cyan)_10%,transparent))]" />
        </div>
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <BrandFrame accent="gold" className="overflow-hidden p-8 sm:p-12" style={{ borderRadius: 32 }}>
            <div className="grid gap-10 lg:grid-cols-[1.1fr_.9fr] lg:items-center">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.32em] text-[var(--warning)]">The experience</p>
                <h2 className="mt-3 font-display text-3xl font-extrabold text-[var(--text)] sm:text-5xl">A luxurious, dark, immersive, high-tech casino city.</h2>
                <p className="mt-5 max-w-2xl text-base leading-relaxed text-[var(--text-muted)]">
                  NEON EMPIRE pairs the glamour of Las Vegas with the atmosphere of a cyberpunk skyline: provably fair rounds, instant settlement, and a wallet that keeps 8 decimal places of precision.
                </p>
                <div className="mt-7 flex flex-wrap gap-3">
                  <NeonButton to="/register">CREATE ACCOUNT <ArrowRight size={16} aria-hidden /></NeonButton>
                  <NeonButton to="/login" variant="ghost">SIGN IN</NeonButton>
                </div>
                <div className="mt-6">
                  <button type="button" onClick={claimDemo} className="inline-flex min-h-[var(--tap-min)] items-center gap-2 rounded-xl border border-[var(--border)] px-4 text-xs font-bold text-[var(--text)] hover:border-[var(--cyan)]">
                    <Gift size={15} aria-hidden /> CLAIM DEMO CREDITS
                  </button>
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                {[
                  { icon: Shield, title: "Provably fair", body: "Every round commits its seed before it starts." },
                  { icon: Zap, title: "Instant feel", body: "Smooth animations and immediate cash-outs." },
                  { icon: Trophy, title: "Premium design", body: "Luxury Vegas glamour meets dark cyberpunk energy." },
                  { icon: Wallet, title: "One wallet", body: "Deposits, withdrawals and balances in one place." },
                ].map((fact) => {
                  const Icon = fact.icon;
                  return (
                    <div key={fact.title} className="rounded-2xl border border-[var(--border)] bg-[var(--surface-2)]/40 p-4">
                      <Icon size={20} className="text-[var(--cyan)]" aria-hidden />
                      <p className="mt-3 font-display font-bold text-[var(--text)]">{fact.title}</p>
                      <p className="mt-1 text-sm text-[var(--text-muted)]">{fact.body}</p>
                    </div>
                  );
                })}
              </div>
            </div>
          </BrandFrame>
        </div>
      </section>

      <footer className="border-t border-[var(--border)] px-4 py-8 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <BrandLogo variant="horizontal" height={30} tone="auto" decorative />
            <p className="mt-1 text-xs text-[var(--text-muted)]">© {new Date().getFullYear()} Rudra Gaming · Aviator. Play responsibly. 18+ only.</p>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap gap-4 text-xs font-semibold text-[var(--text-muted)]">
            <a href="#games" className="rounded hover:text-[var(--cyan)]">Games</a>
            <a href="#promotions" className="rounded hover:text-[var(--cyan)]">Rewards</a>
            <a href="#vip" className="rounded hover:text-[var(--cyan)]">VIP</a>
            <Link to="/legal/terms" className="rounded hover:text-[var(--cyan)]">Terms</Link>
            <Link to="/legal/privacy" className="rounded hover:text-[var(--cyan)]">Privacy</Link>
            <Link to="/legal/age-verification" className="rounded hover:text-[var(--cyan)]">Play responsibly</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}

/**
 * Keeps the existing behavior: authenticated sessions go to the real app home;
 * anonymous visitors see the NEON EMPIRE landing.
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
