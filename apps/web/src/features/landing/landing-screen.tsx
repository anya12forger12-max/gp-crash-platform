import { lazy, Suspense, useState } from "react";
import { Link } from "react-router-dom";
import { useSelector } from "react-redux";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEscape } from "@gp/ui";
import {
  ArrowRight, Sparkles, Shield, Zap, Crown, Star, Gem, Diamond, Play, Menu, X,
  Trophy, Gift, Users, Wallet, ChevronRight, Gamepad2, Dice5, Spade, Club,
  CircleDot, Coins, BadgeCheck,
} from "lucide-react";
import {
  CinematicScene,
  Reveal,
  SoundscapeControl,
  useCinematicSound,
  type CinematicSceneKey,
} from "../../components/cinematic/index.js";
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

/** Only real routes are playable. Unreleased games stay visible but cannot be clicked. */
const GAMES = [
  { title: "CYBER SLOTS", desc: "Neon reels and fast spins in a futuristic arcade lounge.", icon: Gamepad2, color: "#FF00A8", tag: "POPULAR", to: "/slot", scene: "slots" },
  { title: "NEON ROULETTE", desc: "A glowing wheel of fortune with cinematic spins.", icon: CircleDot, color: "#00F5FF", tag: "LIVE", to: "/roulette", scene: "roulette" },
  { title: "BLACKJACK 2077", desc: "High-stakes strategy under neon lights.", icon: Spade, color: "#8B35FF", tag: "CLASSIC", to: "/blackjack", scene: "blackjack" },
  { title: "DIGITAL POKER", desc: "Read the table, own the bluff, and play the long game.", icon: Club, color: "#FFD700", tag: "TABLE", to: "/poker", scene: "poker" },
  { title: "CRASH", desc: "Watch the multiplier climb and cash out before it flies.", icon: Dice5, color: "#FF1744", tag: "SIGNATURE", to: "/crash", scene: "crash" },
  { title: "BACCARAT", desc: "Fast, elegant rounds in a holographic salon.", icon: Diamond, color: "#00F5FF", tag: "SOON", scene: "vip" },
  { title: "LUCKY WHEEL", desc: "Daily spins and bonus drops in the rewards district.", icon: Coins, color: "#FF00A8", tag: "SOON", scene: "rewards" },
] as const;

const PROMOS = [
  { title: "WELCOME BONUS", body: "Start with a bonus when you create your account and explore the lobby.", accent: "#FF00A8", icon: Gift },
  { title: "DAILY REWARDS", body: "Come back every day for loyalty rewards, streak boosts and surprise drops.", accent: "#00F5FF", icon: Star },
  { title: "RAFFLE & LEADERBOARD", body: "Climb the standings and compete for seasonal prizes in the arena.", accent: "#FFD700", icon: Trophy },
  { title: "VIP & RAKEBACK", body: "Level up with every wager and unlock rakeback plus loyalty coins.", accent: "#8B35FF", icon: Crown },
  { title: "REFER & EARN", body: "Invite friends and earn rewards when they join the action.", accent: "#FF1744", icon: Users },
] as const;

const TIERS = [
  { name: "SILVER CLASS", label: "Entry Elite", perks: ["Priority tables", "Weekly drops", "Silver badge"], color: "#C0C7D1", icon: Star },
  { name: "GOLD CLASS", label: "Luxury Access", perks: ["Enhanced rewards", "Gold lounge", "Exclusive events"], color: "#FFD700", icon: Crown },
  { name: "PLATINUM CLASS", label: "High Roller", perks: ["Platinum multipliers", "Personal host", "Early access"], color: "#B388FF", icon: Gem },
  { name: "DIAMOND ELITE", label: "Night City Legend", perks: ["Diamond aura", "All-access VIP", "Legendary status"], color: "#00F5FF", icon: Diamond },
] as const;

const FEATURED_SCENES = [
  { scene: "vegas", label: "The skyline", title: "The city never sleeps" },
  { scene: "lobby", label: "The floor", title: "Every table has a story" },
  { scene: "vip", label: "The lounge", title: "Behind the velvet rope" },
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
  const base = "inline-flex min-h-[var(--tap-min)] items-center justify-center gap-2 rounded-xl px-6 py-3 font-display text-sm font-bold tracking-wide transition-all duration-200 hover:-translate-y-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cyan)]";
  const styles = variant === "primary"
    ? "bg-[var(--grad-brand)] text-white shadow-[0_0_24px_rgba(255,0,168,.35)] hover:shadow-[0_0_36px_rgba(255,0,168,.55)]"
    : "glass-panel text-[var(--text)] hover:border-[color-mix(in_srgb,var(--cyan)_60%,transparent)] hover:shadow-[0_0_24px_rgba(0,245,255,.2)]";
  const classes = `${base} ${styles} ${className}`;
  if (to) return <Link to={to} className={classes} onClick={onClick}>{children}</Link>;
  if (href) return <a href={href} className={classes} onClick={onClick}>{children}</a>;
  return <button type="button" onClick={onClick} className={classes}>{children}</button>;
}

function SectionHeading({ eyebrow, title, body }: { eyebrow: string; title: string; body: string }) {
  return (
    <Reveal className="mx-auto max-w-3xl text-center">
      <p className="text-[11px] font-bold uppercase tracking-[0.32em] text-[var(--cyan)]">{eyebrow}</p>
      <h2 className="mt-3 font-display text-3xl font-extrabold tracking-tight text-[var(--text)] sm:text-5xl">{title}</h2>
      <p className="mt-4 text-base leading-relaxed text-[var(--text-muted)] sm:text-lg">{body}</p>
    </Reveal>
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
    <div className="glass-panel neon-border rounded-2xl px-5 py-4 sm:px-6">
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
    </div>
  );
}

/** Crossfades between original scenes when a featured experience is selected. */
function FeaturedStage({ scene }: { scene: CinematicSceneKey }) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      <motion.div
        key={scene}
        className="absolute inset-0"
        initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 1.05 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.98 }}
        transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }}
      >
        <CinematicScene scene={scene} decorative />
      </motion.div>
    </AnimatePresence>
  );
}

export function LandingScreen() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [featuredIndex, setFeaturedIndex] = useState(0);
  const reduce = useReducedMotion();
  const { playCue } = useCinematicSound();
  useEscape(() => setMenuOpen(false), menuOpen);

  const fadeUp = { hidden: { opacity: 0, y: reduce ? 0 : 24 }, show: { opacity: 1, y: 0, transition: { duration: 0.55 } } };
  const featured = FEATURED_SCENES[featuredIndex]!;

  return (
    <div className="min-h-full bg-[var(--bg)] text-[var(--text)]">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[80] focus:rounded-lg focus:bg-[var(--surface-2)] focus:px-4 focus:py-2 focus:font-bold focus:text-[var(--text)]">
        Skip to content
      </a>

      {/* NAV — transparent glass over the moving hero */}
      <header className="fixed inset-x-0 top-0 z-50 border-b border-white/10 bg-[color-mix(in_srgb,var(--bg)_52%,transparent)] backdrop-blur-2xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6">
          <a href="#home" aria-label="Home" className="flex items-center gap-3 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cyan)]">
            <span aria-hidden className="relative grid h-10 w-10 place-items-center rounded-xl bg-[var(--grad-brand)] shadow-[0_0_24px_rgba(255,0,168,.45)]">
              <Dice5 size={20} />
              <span className="absolute inset-0 rounded-xl ring-1 ring-white/30" />
            </span>
            <span className="leading-none">
              <span className="block font-display text-lg font-extrabold tracking-[0.08em]">NEON<span className="text-[var(--warning)]">VEGAS</span></span>
              <span className="block text-[10px] tracking-[0.28em] text-[var(--cyan)]">CASINO 2077</span>
            </span>
          </a>
          <nav aria-label="Primary" className="hidden items-center gap-6 lg:flex">
            {NAV.map((item) => (
              <a key={item.label} href={item.href} className="group relative rounded text-xs font-bold tracking-[0.2em] text-[var(--text-muted)] hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--cyan)]">
                {item.label}
                <span className="absolute -bottom-2 left-0 h-[2px] w-0 bg-[var(--grad-brand)] transition-all duration-300 group-hover:w-full group-focus-visible:w-full" />
              </a>
            ))}
          </nav>
          <div className="hidden items-center gap-3 lg:flex">
            <span className="glass-panel rounded-xl px-3 py-2 text-xs font-bold text-[var(--warning)]"><Wallet size={14} className="mr-1 inline" aria-hidden /> SECURE PLAY</span>
            <SoundscapeControl compact />
            <NeonButton to="/login" variant="ghost" className="!px-4 !py-2">LOGIN</NeonButton>
            <NeonButton to="/register" className="!px-4 !py-2">SIGN UP</NeonButton>
          </div>
          <button
            type="button"
            className="min-h-[var(--tap-min)] min-w-[var(--tap-min)] rounded-lg border border-[var(--border)] p-2 lg:hidden"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={menuOpen}
            aria-controls="landing-nav"
          >
            {menuOpen ? <X size={20} aria-hidden /> : <Menu size={20} aria-hidden />}
          </button>
        </div>
        {menuOpen && (
          <nav id="landing-nav" aria-label="Mobile" className="glass-panel mx-4 mb-4 grid gap-2 rounded-2xl p-4 lg:hidden">
            {NAV.map((item) => (
              <a key={item.label} href={item.href} onClick={() => setMenuOpen(false)} className="rounded-lg px-3 py-2 text-sm font-bold tracking-wider text-[var(--text)] hover:bg-[var(--surface-2)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cyan)]">
                {item.label}
              </a>
            ))}
            <div className="mt-2 grid grid-cols-2 gap-2">
              <NeonButton to="/login" variant="ghost" className="!px-4 !py-2">LOGIN</NeonButton>
              <NeonButton to="/register" className="!px-4 !py-2">SIGN UP</NeonButton>
            </div>
            <div className="mt-1 flex justify-center"><SoundscapeControl /></div>
          </nav>
        )}
      </header>

      {/* HERO — cinematic Vegas plate with camera-like featured transitions */}
      <section id="home" className="relative overflow-hidden pt-28 sm:pt-32">
        <div className="absolute inset-0" aria-hidden>
          <FeaturedStage scene={featured.scene} />
          <div className="absolute inset-0 bg-[linear-gradient(90deg,rgba(4,5,10,.94)_0%,rgba(4,5,10,.78)_45%,rgba(4,5,10,.35)_100%)]" />
          <div className="absolute inset-0 cyber-grid opacity-25" />
          <div className="scanlines absolute inset-0" />
          <div className="absolute -left-20 top-20 h-72 w-72 rounded-full bg-[var(--primary)]/20 blur-[120px] animate-pulse-glow" />
          <div className="absolute right-0 top-0 h-96 w-96 rounded-full bg-[var(--accent-2)]/25 blur-[130px]" />
          <motion.div className="absolute left-[10%] top-[24%] h-[2px] w-24 bg-gradient-to-r from-transparent via-[var(--primary)] to-transparent" animate={reduce ? {} : { x: [0, 180, 0], opacity: [0.2, 1, 0.2] }} transition={{ duration: 8, repeat: Infinity }} />
          <motion.div className="absolute right-[15%] top-[34%] h-[2px] w-20 bg-gradient-to-r from-transparent via-[var(--cyan)] to-transparent" animate={reduce ? {} : { x: [0, -140, 0], opacity: [0.2, 1, 0.2] }} transition={{ duration: 7, repeat: Infinity, delay: 1 }} />
        </div>

        <div id="main" className="relative mx-auto grid max-w-7xl gap-12 px-4 pb-20 sm:px-6 lg:grid-cols-[1.05fr_.95fr] lg:pb-28 lg:pt-8">
          <motion.div variants={fadeUp} initial="hidden" animate="show" className="max-w-3xl">
            <span className="inline-flex items-center gap-2 rounded-full border border-[color-mix(in_srgb,var(--primary)_40%,transparent)] bg-[color-mix(in_srgb,var(--primary)_10%,transparent)] px-4 py-2 text-[11px] font-bold uppercase tracking-[0.25em] text-[var(--primary)]">
              <Sparkles size={14} aria-hidden /> A living neon empire
            </span>
            <h1 className="mt-6 font-display text-5xl font-extrabold leading-[0.95] tracking-tight sm:text-7xl">
              <span className="block text-[var(--text)]">ENTER THE</span>{" "}
              <span className="block bg-[linear-gradient(135deg,var(--primary)_0%,var(--accent-2)_45%,var(--cyan)_100%)] bg-clip-text text-transparent neon-text-pink">NEON EMPIRE</span>
            </h1>
            <p className="mt-6 max-w-2xl text-lg leading-relaxed text-[var(--text-muted)] sm:text-xl">
              A living city of light, luck and high stakes. Every game is its own scene. Own the night.
            </p>
            <div className="mt-8 flex flex-col gap-4 sm:flex-row">
              <NeonButton to="/register" className="sm:min-w-[220px]" onClick={() => playCue("tap")}>ENTER THE EXPERIENCE <ArrowRight size={17} aria-hidden /></NeonButton>
              <NeonButton href="#games" variant="ghost" className="sm:min-w-[220px]" onClick={() => playCue("tap")}>EXPLORE CASINO <ChevronRight size={17} aria-hidden /></NeonButton>
            </div>
            <div className="mt-6 flex flex-wrap items-center gap-4">
              <SoundscapeControl />
              <span className="text-xs text-[var(--text-muted)]">Atmosphere starts muted. You decide when it plays.</span>
            </div>
            <div className="mt-8 flex flex-wrap items-center gap-4 text-xs font-semibold text-[var(--text-muted)]">
              <span className="flex items-center gap-2"><Shield size={15} className="text-[var(--cyan)]" aria-hidden /> Provably fair rounds</span>
              <span className="flex items-center gap-2"><Zap size={15} className="text-[var(--success)]" aria-hidden /> Instant cash-out</span>
              <span className="flex items-center gap-2"><BadgeCheck size={15} className="text-[var(--warning)]" aria-hidden /> 18+ only</span>
            </div>
            <div className="mt-10 max-w-md"><AssurancePanel /></div>
          </motion.div>

          <motion.div initial={{ opacity: 0, scale: reduce ? 1 : 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.7, delay: 0.15 }} className="relative">
            <div className="glass-panel neon-border relative overflow-hidden rounded-[28px] p-4 sm:p-5">
              <div className="cine-feature-stage rounded-2xl border border-white/10">
                <FeaturedStage scene={featured.scene} />
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent p-5 pt-16">
                  <p className="text-[11px] font-bold uppercase tracking-[0.28em] text-[var(--cyan)]">Featured experience</p>
                  <h2 className="mt-1 font-display text-2xl font-extrabold text-white">{featured.title}</h2>
                </div>
              </div>
              <div className="cine-feature-dots mt-4 flex-wrap" role="group" aria-label="Choose featured experience">
                {FEATURED_SCENES.map((item, i) => (
                  <button
                    key={item.scene}
                    type="button"
                    aria-pressed={i === featuredIndex}
                    onClick={() => { setFeaturedIndex(i); playCue("tap"); }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-[0.25em] text-[var(--warning)]">The lobby</p>
                  <h3 className="mt-1 font-display text-xl font-bold text-[var(--text)]">Neon Control Deck</h3>
                </div>
                <span className="rounded-full border border-[color-mix(in_srgb,var(--success)_40%,transparent)] bg-[color-mix(in_srgb,var(--success)_10%,transparent)] px-3 py-1 text-[11px] font-bold text-[var(--success)]">READY TO PLAY</span>
              </div>
              <p className="mt-4 text-sm leading-relaxed text-[var(--text-muted)]">
                One account, one wallet, every game. Deposits are credited to 8 decimals and every stake carries an idempotency key.
              </p>
              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                {[
                  { label: "Fairness", value: "Verifiable", color: "var(--cyan)" },
                  { label: "Settlement", value: "Instant", color: "var(--success)" },
                  { label: "Balance", value: "8 decimals", color: "var(--warning)" },
                  { label: "Access", value: "18+", color: "var(--primary)" },
                ].map((stat) => (
                  <div key={stat.label} className="rounded-2xl border border-[var(--border)] bg-[var(--surface-2)]/40 p-4">
                    <p className="text-[11px] uppercase tracking-[0.2em] text-[var(--text-muted)]">{stat.label}</p>
                    <p className="mt-2 font-display text-xl font-bold" style={{ color: stat.color }}>{stat.value}</p>
                  </div>
                ))}
              </div>
              <div className="mt-5 rounded-2xl border border-[color-mix(in_srgb,var(--cyan)_20%,transparent)] bg-[var(--surface-2)]/30 p-4">
                <div className="flex items-start gap-3">
                  <Shield size={18} className="mt-0.5 shrink-0 text-[var(--cyan)]" aria-hidden />
                  <div>
                    <p className="text-xs font-bold text-[var(--text)]">Every stake is accountable</p>
                    <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">Idempotency keys and server-side settlement keep each wager traceable from bet to payout.</p>
                  </div>
                </div>
              </div>
              <div className="mt-5 flex flex-wrap gap-3">
                <NeonButton to="/register" className="!px-4 !py-2.5 !text-xs">CREATE ACCOUNT</NeonButton>
                <NeonButton to="/crash" variant="ghost" className="!px-4 !py-2.5 !text-xs"><Play size={15} aria-hidden /> EXPLORE CRASH</NeonButton>
              </div>
            </div>
          </motion.div>
        </div>
      </section>

      {/* GAMES — streaming-lobby rows with moving, scene-specific artwork */}
      <section id="games" className="relative py-20 sm:py-28">
        <div className="absolute inset-0" aria-hidden>
          <CinematicScene scene="lobby" decorative className="opacity-[0.18]" />
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(139,53,255,.16),transparent_60%)]" />
        </div>
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <SectionHeading eyebrow="Gaming lobby" title="Choose Your Arena" body="Step into immersive game rooms built like neon arcade machines. Every live game below is available as soon as you sign in." />
          <div className="mt-12 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
            {GAMES.map((game, i) => (
              <motion.article key={game.title} initial={{ opacity: 0, y: reduce ? 0 : 24 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: "-40px" }} transition={{ duration: 0.45, delay: i * 0.05 }} whileHover={reduce ? {} : { y: -6 }} className="group glass-panel relative overflow-hidden rounded-3xl">
                <div className="cine-preview relative -mx-0 -mt-0 h-28 overflow-hidden rounded-t-3xl border-b border-white/10">
                  <CinematicScene scene={game.scene} decorative />
                  <div
                    className="absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100 group-focus-within:opacity-100"
                    style={{ background: `radial-gradient(circle at 50% 120%, ${game.color}66, transparent 68%)` }}
                    aria-hidden
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[var(--bg)] via-transparent to-transparent" aria-hidden />
                </div>
                <div className="absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100" style={{ background: `radial-gradient(circle at top, ${game.color}22, transparent 55%)` }} aria-hidden />
                <div className="absolute inset-x-0 top-0 h-px opacity-0 transition-opacity group-hover:opacity-100" style={{ background: `linear-gradient(90deg,transparent,${game.color},transparent)` }} aria-hidden />
                <div className="relative p-6 pt-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="grid h-12 w-12 place-items-center rounded-2xl border border-[var(--border)] bg-[var(--surface-2)]" style={{ color: game.color, boxShadow: `0 0 24px ${game.color}30` }}>
                      <game.icon size={24} aria-hidden />
                    </div>
                    <span className="rounded-full border px-3 py-1 text-[10px] font-bold tracking-[0.2em]" style={{ borderColor: `${game.color}55`, color: game.color, background: `${game.color}12` }}>{game.tag}</span>
                  </div>
                  <h3 className="mt-4 font-display text-xl font-extrabold tracking-tight text-[var(--text)]">{game.title}</h3>
                  <p className="mt-2 min-h-[48px] text-sm leading-relaxed text-[var(--text-muted)]">{game.desc}</p>
                  <div className="mt-4 flex items-center justify-between gap-3">
                    <div className="flex gap-1" aria-hidden>{[0, 1, 2, 3, 4].map((s) => <span key={s} className="h-1.5 w-6 rounded-full" style={{ background: s < 4 ? game.color : "var(--surface-2)" }} />)}</div>
                    {"to" in game && game.to ? (
                      <NeonButton to={game.to} variant="ghost" className="!px-4 !py-2 !text-xs" onClick={() => playCue("tap")}>
                        <Play size={14} aria-hidden /> PLAY <span className="sr-only">{game.title}</span>
                      </NeonButton>
                    ) : (
                      <span className="rounded-xl border border-[var(--border)] px-4 py-2 text-xs font-bold tracking-wider text-[var(--text-muted)]" aria-disabled="true">COMING SOON</span>
                    )}
                  </div>
                </div>
              </motion.article>
            ))}
          </div>
        </div>
      </section>

      {/* REWARDS — holographic promenade */}
      <section id="promotions" className="relative overflow-hidden py-20 sm:py-28">
        <div className="absolute inset-0" aria-hidden>
          <CinematicScene scene="promotions" decorative className="opacity-[0.16]" />
          <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(25,13,46,.25),transparent_30%,transparent_70%,rgba(25,13,46,.25))]" />
        </div>
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <SectionHeading eyebrow="Cyberpunk rewards" title="Holographic Rewards" body="Loyalty, rakeback, referrals and seasonal competitions — all tied to your account, not to a demo balance." />
          <div className="mt-12 grid gap-5 lg:grid-cols-2">
            {PROMOS.map((promo, i) => (
              <motion.div key={promo.title} initial={{ opacity: 0, x: reduce ? 0 : (i % 2 === 0 ? -20 : 20) }} whileInView={{ opacity: 1, x: 0 }} viewport={{ once: true }} transition={{ duration: 0.45 }} className="glass-panel group relative overflow-hidden rounded-3xl p-6 sm:p-7">
                <div className="absolute -right-12 -top-12 h-36 w-36 rounded-full opacity-60 blur-3xl transition-opacity group-hover:opacity-100" style={{ background: promo.accent }} aria-hidden />
                <div className="absolute inset-0 rounded-3xl border border-white/5" aria-hidden />
                <div className="relative flex flex-col gap-5 sm:flex-row sm:items-start">
                  <div className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl" style={{ background: `${promo.accent}18`, color: promo.accent, boxShadow: `0 0 24px ${promo.accent}22` }}>
                    <promo.icon size={28} aria-hidden />
                  </div>
                  <div className="flex-1">
                    <p className="text-[11px] font-bold tracking-[0.28em]" style={{ color: promo.accent }}>ACCOUNT BENEFIT</p>
                    <h3 className="mt-2 font-display text-2xl font-extrabold text-[var(--text)]">{promo.title}</h3>
                    <p className="mt-3 text-sm leading-relaxed text-[var(--text-muted)]">{promo.body}</p>
                    <NeonButton to="/register" variant="ghost" className="mt-5 !px-4 !py-2.5 !text-xs">SIGN UP TO EXPLORE <ArrowRight size={14} aria-hidden /></NeonButton>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* VIP — the velvet-rope lounge */}
      <section id="vip" className="relative py-20 sm:py-28">
        <div className="absolute inset-0" aria-hidden>
          <CinematicScene scene="vip" decorative className="opacity-[0.17]" />
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(255,215,0,.08),_transparent_45%),radial-gradient(ellipse_at_bottom,_rgba(139,53,255,.12),_transparent_50%)]" />
        </div>
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <SectionHeading eyebrow="The elite district" title="VIP CLUB" body="Level up with every wager, unlock rakeback and collect loyalty coins. See your current tier after sign-in." />
          <div className="mt-12 grid gap-5 md:grid-cols-2 xl:grid-cols-4">
            {TIERS.map((tier, i) => (
              <motion.div key={tier.name} initial={{ opacity: 0, y: reduce ? 0 : 24 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ duration: 0.45, delay: i * 0.06 }} className="glass-panel group relative overflow-hidden rounded-3xl p-6">
                <div className="absolute inset-x-0 top-0 h-1" style={{ background: `linear-gradient(90deg,transparent,${tier.color},transparent)` }} aria-hidden />
                <div className="grid h-14 w-14 place-items-center rounded-2xl bg-[var(--surface-2)]" style={{ color: tier.color, boxShadow: `0 0 30px ${tier.color}22` }}>
                  <tier.icon size={28} aria-hidden />
                </div>
                <h3 className="mt-5 font-display text-lg font-extrabold tracking-wide" style={{ color: tier.color }}>{tier.name}</h3>
                <p className="mt-1 text-sm text-[var(--text-muted)]">{tier.label}</p>
                <ul className="mt-5 space-y-3">
                  {tier.perks.map((perk) => (
                    <li key={perk} className="flex items-start gap-2 text-sm text-[var(--text-muted)]"><span className="mt-1 h-1.5 w-1.5 rounded-full" style={{ background: tier.color }} aria-hidden />{perk}</li>
                  ))}
                </ul>
                <NeonButton to="/vip" variant="ghost" className="mt-6 w-full !px-4 !py-2.5 !text-xs">VIEW VIP <span className="sr-only">{tier.name}</span></NeonButton>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* ABOUT / FOOTER CTA */}
      <section id="about" className="relative overflow-hidden py-20 sm:py-24">
        <div className="absolute inset-0" aria-hidden>
          <CinematicScene scene="vegas" decorative className="opacity-[0.14]" />
          <div className="absolute inset-0 bg-[linear-gradient(135deg,rgba(255,0,168,.12),rgba(7,7,13,.2),rgba(0,245,255,.1))]" />
        </div>
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <div className="glass-panel neon-border overflow-hidden rounded-[32px] p-8 sm:p-12">
            <div className="grid gap-10 lg:grid-cols-[1.1fr_.9fr] lg:items-center">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.32em] text-[var(--warning)]">The experience</p>
                <h2 className="mt-3 font-display text-3xl font-extrabold text-[var(--text)] sm:text-5xl">A luxurious, dark, immersive, high-tech casino city.</h2>
                <p className="mt-5 max-w-2xl text-base leading-relaxed text-[var(--text-muted)]">
                  NeonVegas pairs the glamour of Las Vegas with the atmosphere of Cyberpunk 2077: provably fair rounds, instant settlement, and a wallet that keeps 8 decimal places of precision.
                </p>
                <div className="mt-7 flex flex-wrap gap-3">
                  <NeonButton to="/register">CREATE ACCOUNT <ArrowRight size={16} aria-hidden /></NeonButton>
                  <NeonButton to="/login" variant="ghost">SIGN IN</NeonButton>
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                {[
                  { icon: Shield, title: "Provably fair", body: "Every round commits its seed before it starts." },
                  { icon: Zap, title: "Instant feel", body: "Smooth animations and immediate cash-outs." },
                  { icon: Trophy, title: "Premium design", body: "Luxury Vegas glamour meets dark cyberpunk energy." },
                  { icon: Wallet, title: "One wallet", body: "Deposits, withdrawals and balances in one place." },
                ].map((fact) => (
                  <div key={fact.title} className="rounded-2xl border border-[var(--border)] bg-[var(--surface-2)]/40 p-4">
                    <fact.icon size={20} className="text-[var(--cyan)]" aria-hidden />
                    <p className="mt-3 font-display font-bold text-[var(--text)]">{fact.title}</p>
                    <p className="mt-1 text-sm text-[var(--text-muted)]">{fact.body}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      <footer className="border-t border-[var(--border)] px-4 py-8 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-display text-lg font-extrabold tracking-[0.08em]">NEON<span className="text-[var(--warning)]">VEGAS</span></p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">© {new Date().getFullYear()} Rudra Gaming. Play responsibly. 18+ only.</p>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap gap-4 text-xs font-semibold text-[var(--text-muted)]">
            <a href="#games" className="rounded hover:text-[var(--cyan)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cyan)]">Games</a>
            <a href="#promotions" className="rounded hover:text-[var(--cyan)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cyan)]">Rewards</a>
            <a href="#vip" className="rounded hover:text-[var(--cyan)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cyan)]">VIP</a>
            <Link to="/legal/terms" className="rounded hover:text-[var(--cyan)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cyan)]">Terms</Link>
            <Link to="/legal/privacy" className="rounded hover:text-[var(--cyan)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cyan)]">Privacy</Link>
            <Link to="/legal/age-verification" className="rounded hover:text-[var(--cyan)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cyan)]">Play responsibly</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}

/**
 * Keeps the existing behavior: authenticated sessions go to the real app home;
 * anonymous visitors see the Cyberpunk Vegas landing.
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
