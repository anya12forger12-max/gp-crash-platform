import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useSelector } from "react-redux";
import { motion, useTransform } from "framer-motion";
import {
  ArrowRight, Sparkles, Shield, Zap, Crown, Star, Gem, Diamond, Play, Menu, X,
  Trophy, Gift, Flame, Wallet, ChevronRight, Plane, Spade, Club,
  CircleDot, Coins, Rocket, BadgeCheck
} from "lucide-react";
import { ToastViewport, buttonClasses, type NotificationData } from "@gp/ui";
import { AppShell } from "../../components/app-shell.js";
import { SplashScreen } from "../auth/splash-screen.js";
import type { RootState } from "../../app/store.js";
import {
  DISTANCE,
  HoloPanel,
  MagneticButton,
  MotionPage,
  ParallaxLayer,
  ParallaxScene,
  ScrollReveal,
  StaggerGroup,
  StaggerItem,
  TiltCard,
  revealVariants,
  useActiveSection,
  useMotionPreferences,
  useMotionVariants,
  useScrolledPast,
  useScrollProgress,
} from "../../motion/index.js";

const HomeScreen = lazy(() => import("../lobby/home-screen.js").then((m) => ({ default: m.HomeScreen })));

const NAV = [
  { label: "HOME", href: "#home" },
  { label: "GAMES", href: "#games" },
  { label: "HOW IT WORKS", href: "#promotions" },
  { label: "REWARDS", href: "#promotions" },
  { label: "VIP CLUB", href: "#vip" },
  { label: "ABOUT", href: "#about" },
];

const GAMES = [
  { title: "AVIATOR CRASH", desc: "Watch the plane climb, choose your cash-out, and beat the crash in a simulated demo round.", icon: Plane, color: "#38BDF8", tag: "FLAGSHIP" },
  { title: "ROULETTE", desc: "A classic wheel with clear rounds and demo credits only. Practice without a real wager.", icon: CircleDot, color: "#00D6C1", tag: "DEMO" },
  { title: "BLACKJACK", desc: "Make every decision against the dealer with simulated credits and no payout.", icon: Spade, color: "#8B35FF", tag: "CLASSIC" },
  { title: "POKER", desc: "Read the table, practice the bluff, and learn the flow in a demo-only poker room.", icon: Club, color: "#FFD700", tag: "PRACTICE" },
  { title: "BACCARAT", desc: "Fast, straightforward rounds — the same demo balance, no real-money stakes.", icon: Diamond, color: "#FB7185", tag: "DEMO" },
  { title: "JACKPOT ARENA", desc: "Chase simulated jackpots in a demo arena. Every credit shown here is fictional.", icon: Trophy, color: "#38BDF8", tag: "SIMULATED" },
  { title: "LUCKY WHEEL", desc: "Spin the daily demo wheel for practice credits and bonus rounds.", icon: Coins, color: "#00D6C1", tag: "DAILY" },
];

const PROMOS = [
  { title: "DEMO START BONUS", body: "Start with 5,000 demo credits and learn the Aviator crash flow at your own pace.", cta: "CLAIM DEMO BONUS", accent: "#38BDF8", icon: Rocket },
  { title: "DAILY DEMO REWARDS", body: "Come back for simulated rewards and practice credits. Nothing here can be withdrawn.", cta: "COLLECT REWARD", accent: "#00D6C1", icon: Gift },
  { title: "DEMO JACKPOT", body: "Watch the clearly labeled simulated jackpot counter move in the demo arena.", cta: "VIEW JACKPOT", accent: "#FFD700", icon: Trophy },
  { title: "VIP PREVIEW", body: "Preview the VIP lounge and its simulated privileges. No purchase or real reward is offered.", cta: "JOIN VIP", accent: "#8B35FF", icon: Crown },
  { title: "LUCKY SPIN", body: "One demo spin, a little extra practice credit, and no strings attached.", cta: "SPIN NOW", accent: "#FB7185", icon: Flame },
];

const TIERS = [
  { name: "SILVER CLASS", price: "Demo preview", perks: ["Practice tables", "Weekly demo drops", "Silver badge"], color: "#C0C7D1", icon: Star },
  { name: "GOLD CLASS", price: "Demo preview", perks: ["Practice rewards", "Gold lounge visuals", "Simulated events"], color: "#FFD700", icon: Crown },
  { name: "PLATINUM CLASS", price: "Demo preview", perks: ["Demo multipliers", "Practice host avatar", "Early game access"], color: "#B388FF", icon: Gem },
  { name: "DIAMOND ELITE", price: "Demo preview", perks: ["Diamond visuals", "VIP preview access", "Practice status"], color: "#00D6C1", icon: Diamond },
];

/** Small accent labels need more contrast than a large decorative swatch. */
function readableAccent(hex: string): string {
  return `color-mix(in srgb, ${hex} 62%, white)`;
}

/** Pick readable text on a filled accent button. */
function onAccent(hex: string): string {
  const value = hex.replace("#", "");
  const channel = (offset: number) => {
    const v = parseInt(value.slice(offset, offset + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
  return luminance > 0.18 ? "#07070D" : "#FFFFFF";
}

function JackpotCounter() {
  const [base, setBase] = useState(12_847_293);
  const { reduced: reduce } = useMotionPreferences();
  useEffect(() => {
    // A moving number is decoration, not progress. Leave it static when the
    // player has asked for reduced motion.
    if (reduce) return;
    const id = setInterval(() => setBase((b) => b + Math.floor(Math.random() * 37) + 3), 1200);
    return () => clearInterval(id);
  }, [reduce]);
  return (
    <div className="glass-panel neon-border rounded-2xl px-5 py-4 sm:px-6">
      <p className="text-[11px] font-bold uppercase tracking-[0.28em] text-[#38BDF8]">Live Demo Jackpot</p>
      <p className="mt-1 font-display text-3xl font-extrabold tabular-nums text-[#FFD700] sm:text-4xl">
        ${base.toLocaleString()}<span className="text-[#38BDF8]">.00</span>
      </p>
      <p className="mt-1 text-xs text-[var(--text-muted)]">Simulated counter • Simulated credits only • No real-money value</p>
    </div>
  );
}

function NeonButton({ children, variant = "primary", onClick, href, className = "" }: { children: React.ReactNode; variant?: "primary" | "ghost"; onClick?: () => void; href?: string; className?: string }) {
  const classes = buttonClasses({ variant: variant === "ghost" ? "ghost" : "cinematic", size: "md", className });
  const content = (
    <>
      <span aria-hidden className="ds-button__sheen" />
      <span className="relative inline-flex items-center gap-2">{children}</span>
    </>
  );
  if (href) return <a href={href} data-cursor="section" className={classes}>{content}</a>;
  return (
    <MagneticButton type="button" data-cursor="select" data-magnetic onClick={onClick} className={classes}>
      {content}
    </MagneticButton>
  );
}

function SectionHeading({ eyebrow, title, body, align = "center" }: { eyebrow: string; title: string; body: string; align?: "center" | "left" }) {
  return (
    <div className={align === "center" ? "mx-auto max-w-3xl text-center" : "max-w-3xl"}>
      <p className="text-[11px] font-bold uppercase tracking-[0.32em] text-[#38BDF8]">{eyebrow}</p>
      <h2 className="mt-3 font-display text-3xl font-extrabold tracking-tight text-white sm:text-5xl">{title}</h2>
      <p className="mt-4 text-base leading-relaxed text-[var(--text-muted)] sm:text-lg">{body}</p>
    </div>
  );
}

export function LandingScreen() {
  const navigate = useNavigate();
  const { reduced: reduce } = useMotionPreferences();
  const reveal = useMotionVariants(revealVariants("up", DISTANCE.md));
  const progress = useScrollProgress();
  const progressScale = useTransform(progress, (value) => `scaleX(${value})`);
  const activeSection = useActiveSection(["home", "games", "promotions", "vip", "about"]);
  const showBackToTop = useScrolledPast(600);
  const [menuOpen, setMenuOpen] = useState(false);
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
    <MotionPage id="main" className="min-h-full bg-[var(--bg)] text-[var(--text)]">
      <motion.div aria-hidden className="motion-scroll-progress" style={{ scaleX: progressScale }} />
      <a href="#main" className="sr-only min-h-[var(--tap-min)] items-center focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[80] focus:inline-flex focus:rounded-lg focus:bg-[var(--surface-2)] focus:px-4 focus:py-2 focus:font-bold focus:text-[var(--text)]">
        Skip to content
      </a>

      <ToastViewport toasts={toasts} onDismiss={dismissToast} duration={2400} />

      {/* NAV */}
      <header className="fixed inset-x-0 top-0 z-50 border-b border-[var(--hairline)] bg-[color-mix(in_srgb,var(--bg)_62%,transparent)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6">
          <a href="#home" aria-label="Aviator home" className="flex min-h-[var(--tap-min)] items-center gap-3 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cyan)]">
            <span className="relative grid h-10 w-10 place-items-center rounded-xl bg-[linear-gradient(135deg,#0EA5E9,#1E3A8A)] shadow-[0_0_24px_rgba(14,165,233,.45)]">
              <Plane size={20} />
              <span className="absolute inset-0 rounded-xl ring-1 ring-white/30" />
            </span>
            <div className="leading-none">
              <div className="font-display text-lg font-extrabold tracking-[0.08em]">AVIATOR</div>
              <div className="text-[10px] tracking-[0.28em] text-[#38BDF8]">CRASH DEMO</div>
            </div>
          </a>
          <nav aria-label="Primary" className="hidden items-center gap-6 lg:flex">
            {NAV.map((item) => {
              const id = item.href.slice(1);
              const active = activeSection === id;
              return (
                <a
                  key={item.label}
                  href={item.href}
                  data-cursor="jump"
                  aria-current={active ? "true" : undefined}
                  className={`group relative inline-flex min-h-[var(--tap-min)] items-center rounded text-xs font-bold tracking-[0.2em] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--cyan)] ${
                    active ? "text-[var(--text)]" : "text-[var(--text-muted)] hover:text-[var(--text)]"
                  }`}
                >
                  {item.label}
                  <span
                    aria-hidden
                    className={`absolute -bottom-2 left-0 h-[2px] bg-[var(--grad-signature)] transition-[width] duration-300 ${
                      active ? "w-full" : "w-0 group-hover:w-full group-focus-visible:w-full"
                    }`}
                  />
                </a>
              );
            })}
          </nav>
          <div className="hidden items-center gap-3 lg:flex">
            <div className="glass-panel inline-flex min-h-[var(--tap-min)] items-center rounded-xl px-3 py-2 text-xs font-bold text-[var(--warning)]"><Wallet size={14} className="mr-1 inline" />{demoCredits.toLocaleString()} DEMO</div>
            <button onClick={() => navigate("/login")} className="inline-flex min-h-[var(--tap-min)] items-center rounded-xl px-4 py-2 text-sm font-bold text-[var(--text)] hover:text-[var(--cyan)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cyan)]">LOGIN</button>
            <NeonButton onClick={() => navigate("/register")} className="!px-4 !py-2">SIGN UP</NeonButton>
          </div>
          <button
            className="lg:hidden glass-panel inline-flex min-h-[var(--tap-min)] min-w-[var(--tap-min)] items-center justify-center rounded-lg p-2"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="Toggle menu"
            aria-expanded={menuOpen}
            aria-controls="landing-mobile-menu"
            data-cursor="menu"
          >
            {menuOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
        {menuOpen && (
          <div id="landing-mobile-menu" className="glass-panel mx-4 mb-4 grid gap-2 rounded-2xl p-4 lg:hidden">
            {NAV.map((item) => <a key={item.label} href={item.href} onClick={() => setMenuOpen(false)} className="inline-flex min-h-[var(--tap-min)] items-center rounded-lg px-3 py-2 text-sm font-bold tracking-wider hover:bg-[color-mix(in_srgb,var(--text)_6%,transparent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cyan)]">{item.label}</a>)}
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button onClick={() => navigate("/login")} className="glass-panel inline-flex min-h-[var(--tap-min)] items-center justify-center rounded-xl px-4 py-2 text-sm font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cyan)]">LOGIN</button>
              <NeonButton onClick={() => navigate("/register")} className="!px-4 !py-2">SIGN UP</NeonButton>
            </div>
          </div>
        )}
      </header>

      {/* HERO */}
      <section id="home" className="relative overflow-hidden bg-[#07162D] pt-28 sm:pt-32">
        <div aria-hidden className="absolute inset-0 opacity-30 [background-image:linear-gradient(rgba(56,189,248,.09)_1px,transparent_1px),linear-gradient(90deg,rgba(56,189,248,.09)_1px,transparent_1px)] [background-size:48px_48px]" />
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <ParallaxScene>
            <ParallaxLayer depth={0.22} className="pointer-events-none absolute inset-0">
              <div className={`absolute -left-20 top-20 h-72 w-72 rounded-full bg-[#0EA5E9]/20 blur-[120px] ${reduce ? "" : "animate-pulse-glow"}`} />
            </ParallaxLayer>
            <ParallaxLayer depth={0.4} className="pointer-events-none absolute inset-0">
              <div className="absolute right-0 top-0 h-96 w-96 rounded-full bg-[#1E3A8A]/35 blur-[130px]" />
            </ParallaxLayer>
            <ParallaxLayer depth={0.6} scrollDepth={0.04} className="pointer-events-none absolute inset-0">
              <div className={`absolute bottom-0 left-1/3 h-72 w-72 rounded-full bg-[#38BDF8]/15 blur-[120px] ${reduce ? "" : "animate-pulse-glow"}`} />
            </ParallaxLayer>
            <ParallaxLayer depth={0.12} className="pointer-events-none absolute inset-0">
              {/* skyline silhouette */}
              <svg className="absolute inset-x-0 bottom-0 h-[38%] w-full opacity-70" viewBox="0 0 1440 320" preserveAspectRatio="none">
                <defs>
                  <linearGradient id="skyG" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor="#0C4A6E" stopOpacity="0.2" />
                    <stop offset="100%" stopColor="#07162D" stopOpacity="1" />
                  </linearGradient>
                </defs>
                <path fill="url(#skyG)" d="M0,288L40,272L40,224L80,224L80,160L120,160L120,256L180,256L180,128L220,128L220,96L260,96L260,240L320,240L320,144L360,144L360,80L420,80L420,256L480,256L480,112L520,112L520,64L560,64L560,208L620,208L620,136L680,136L680,48L740,48L740,224L800,224L800,152L860,152L860,88L920,88L920,240L980,240L980,120L1040,120L1040,72L1100,72L1100,256L1160,256L1160,144L1220,144L1220,96L1280,96L1280,272L1340,272L1340,176L1400,176L1400,288L1440,288L1440,320L0,320Z" />
                <g stroke="#38BDF8" strokeOpacity="0.18" strokeWidth="1">
                  {Array.from({ length: 30 }).map((_, i) => <line key={i} x1={i * 48} y1="0" x2={i * 48} y2="320" />)}
                </g>
              </svg>
            </ParallaxLayer>
          </ParallaxScene>
          {/* flight paths (decorative; static when motion is reduced) */}
          {reduce ? null : (
            <>
              <motion.div className="absolute left-[10%] top-[24%] h-[2px] w-24 bg-gradient-to-r from-transparent via-[#38BDF8] to-transparent" animate={{ x: [0, 180, 0], opacity: [0.2, 1, 0.2] }} transition={{ duration: 8, repeat: Infinity }} />
              <motion.div className="absolute right-[15%] top-[34%] h-[2px] w-20 bg-gradient-to-r from-transparent via-[#FFD700] to-transparent" animate={{ x: [0, -140, 0], opacity: [0.2, 1, 0.2] }} transition={{ duration: 7, repeat: Infinity, delay: 1 }} />
            </>
          )}
        </div>

        <div className="relative mx-auto grid max-w-7xl gap-12 px-4 pb-20 sm:px-6 lg:grid-cols-[1.05fr_.95fr] lg:pb-28 lg:pt-8">
          <motion.div variants={reveal} initial="hidden" animate="visible" className="max-w-3xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-[#38BDF8]/40 bg-[#38BDF8]/10 px-4 py-2 text-[11px] font-bold uppercase tracking-[0.25em] text-[#38BDF8]">
              <Sparkles size={14} /> Simulated crash-game demo
            </div>
            <h1 className="mt-6 font-display text-5xl font-extrabold leading-[0.95] tracking-tight sm:text-7xl">
              <span className="block text-white">AVIATOR</span>
              <span className="block bg-[linear-gradient(135deg,#38BDF8_0%,#818CF8_45%,#FFD700_100%)] bg-clip-text text-transparent">CRASH DEMO.</span>
            </h1>
            <p className="mt-6 max-w-2xl text-lg leading-relaxed text-white/75 sm:text-xl">
              Watch the plane fly, cash out before it leaves, and learn the round with simulated credits only.
            </p>
            <div className="mt-8 flex flex-col gap-4 sm:flex-row">
              <NeonButton onClick={() => navigate("/register")} className="sm:min-w-[220px]">PLAY THE DEMO <ArrowRight size={17} /></NeonButton>
              <NeonButton variant="ghost" href="#games" className="sm:min-w-[220px]">EXPLORE GAMES <ChevronRight size={17} /></NeonButton>
            </div>
            <div className="mt-8 flex flex-wrap items-center gap-4 text-xs font-semibold text-white/70">
              <span className="flex items-center gap-2"><Shield size={15} className="text-[#38BDF8]" /> Simulated demo credits</span>
              <span className="flex items-center gap-2"><BadgeCheck size={15} className="text-[#22C55E]" /> No real-money gambling</span>
            </div>
            <div className="mt-10 max-w-md"><JackpotCounter /></div>
          </motion.div>

          <ScrollReveal className="relative" delay={0.08}>
            <HoloPanel className="glass-panel neon-border relative overflow-hidden rounded-[28px] p-6 sm:p-8">
              <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,_rgba(14,165,233,.18),_transparent_55%),radial-gradient(circle_at_bottom_right,_rgba(56,189,248,.12),_transparent_45%)]" />
              <div className="relative">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-[0.25em] text-[#FFD700]">Aviator console</p>
                    <h3 className="mt-1 font-display text-2xl font-bold">Demo control deck</h3>
                  </div>
                  <span className="rounded-full border border-[#22C55E]/40 bg-[#22C55E]/10 px-3 py-1 text-[11px] font-bold text-[#22C55E]">DEMO MODE</span>
                </div>
                <div className="mt-6 grid gap-4 sm:grid-cols-2">
                  {[{ l: "Demo Balance", v: `${demoCredits.toLocaleString()} CR`, c: "#FFD700" }, { l: "Round Mode", v: "SIMULATED", c: "#38BDF8" }].map((s) => (
                    <div key={s.l} className="rounded-2xl border border-white/10 bg-black/20 p-4">
                      <p className="text-[11px] uppercase tracking-[0.2em] text-white/55">{s.l}</p>
                      <p className="mt-2 font-display text-xl font-bold" style={{ color: s.c }}>{s.v}</p>
                    </div>
                  ))}
                </div>
                <p className="mt-6 rounded-2xl border border-[#38BDF8]/20 bg-black/25 p-4 text-xs leading-relaxed text-white/60">
                  No live tables, player counts, win rates or progress meters are shown here. Demo rounds and credits are simulated.
                </p>
                <div className="mt-6 flex flex-wrap gap-3">
                  <NeonButton onClick={claimDemo} className="!px-4 !py-2.5 !text-xs"><Gift size={15} /> CLAIM DEMO CREDITS</NeonButton>
                  <NeonButton variant="ghost" href="#games" className="!px-4 !py-2.5 !text-xs"><Play size={15} /> PLAY DEMO</NeonButton>
                </div>
              </div>
            </HoloPanel>
          </ScrollReveal>
        </div>
      </section>

      {/* GAMES */}
      <section id="games" className="relative py-20 sm:py-28">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,_rgba(14,165,233,.12),_transparent_60%)]" />
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <ScrollReveal>
            <SectionHeading eyebrow="Game lobby" title="Choose Your Demo" body="Every mode below is a demo experience with simulated credits only. No wagers, no payouts, no real-money value." />
          </ScrollReveal>
          <StaggerGroup className="mt-12 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
            {GAMES.map((game) => (
              <StaggerItem key={game.title}>
                <TiltCard cursorLabel="preview" className="group glass-panel relative overflow-hidden rounded-3xl p-6">
                  <article>
                    <div className="absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100" style={{ background: `radial-gradient(circle at top, ${game.color}22, transparent 55%)` }} />
                    <div className="absolute inset-x-0 top-0 h-px" style={{ background: `linear-gradient(90deg,transparent,${game.color},transparent)` }} />
                    <div className="relative">
                      <div className="flex items-start justify-between gap-4">
                        <div className="grid h-14 w-14 place-items-center rounded-2xl border border-white/10 bg-black/30 shadow-[0_0_24px_rgba(0,0,0,.25)]" style={{ color: game.color, boxShadow: `0 0 24px ${game.color}30` }}>
                          <game.icon size={28} />
                        </div>
                        <span className="rounded-full border px-3 py-1 text-[10px] font-bold tracking-[0.2em]" style={{ borderColor: `${game.color}55`, color: readableAccent(game.color), background: `${game.color}12` }}>{game.tag}</span>
                      </div>
                      <h3 className="mt-5 font-display text-xl font-extrabold tracking-tight text-white">{game.title}</h3>
                      <p className="mt-3 min-h-[72px] text-sm leading-relaxed text-[var(--text-muted)]">{game.desc}</p>
                      <div className="mt-5 flex items-center justify-between">
                        <div className="flex gap-1">{[0,1,2,3,4].map((s) => <span key={s} className="h-1.5 w-6 rounded-full" style={{ background: s < 4 ? game.color : 'rgba(255,255,255,.12)' }} />)}</div>
                        <MagneticButton
                          type="button"
                          data-cursor="preview"
                          data-magnetic
                          onClick={() => { notify(`${game.title} demo loaded. Simulated credits only.`); claimDemo(); }}
                          className="inline-flex min-h-[var(--tap-min)] items-center gap-2 rounded-xl border px-4 py-2 text-xs font-bold tracking-wider transition hover:text-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cyan)]"
                          style={{ borderColor: `${game.color}66`, color: readableAccent(game.color) }}
                          onMouseEnter={(e) => { e.currentTarget.style.background = game.color; e.currentTarget.style.color = onAccent(game.color); }}
                          onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = readableAccent(game.color); }}
                        >
                          <Play size={14} /> PLAY DEMO
                        </MagneticButton>
                      </div>
                    </div>
                  </article>
                </TiltCard>
              </StaggerItem>
            ))}
          </StaggerGroup>
        </div>
      </section>

      {/* PROMOTIONS */}
      <section id="promotions" className="relative overflow-hidden py-20 sm:py-28">
        <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(14,165,233,.1),transparent_30%,transparent_70%,rgba(14,165,233,.1))]" />
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <ScrollReveal>
            <SectionHeading eyebrow="Demo rewards" title="Practice Perks" body="Rewards here are for practice only: simulated credits and clearly labeled demo bonuses with no real-money value." />
          </ScrollReveal>
          <StaggerGroup className="mt-12 grid gap-5 lg:grid-cols-2" stagger={0.08}>
            {PROMOS.map((promo) => (
              <StaggerItem key={promo.title}>
                <HoloPanel className="glass-panel group relative overflow-hidden rounded-3xl p-6 sm:p-7">
                  <div className="absolute -right-12 -top-12 h-36 w-36 rounded-full blur-3xl transition-opacity group-hover:opacity-100 opacity-60" style={{ background: promo.accent }} />
                  <div className="absolute inset-0 border border-white/5 rounded-3xl" />
                  <div className="relative flex flex-col gap-5 sm:flex-row sm:items-start">
                    <div className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl" style={{ background: `${promo.accent}18`, color: promo.accent, boxShadow: `0 0 24px ${promo.accent}22` }}><promo.icon size={28} /></div>
                    <div className="flex-1">
                      <p className="text-[11px] font-bold tracking-[0.28em]" style={{ color: readableAccent(promo.accent) }}>DEMO BONUS</p>
                      <h3 className="mt-2 font-display text-2xl font-extrabold">{promo.title}</h3>
                      <p className="mt-3 text-sm leading-relaxed text-[var(--text-muted)]">{promo.body}</p>
                      <MagneticButton
                        type="button"
                        data-cursor="claim"
                        data-magnetic
                        onClick={() => { claimDemo(); notify(`${promo.title} activated (demo).`); }}
                        className="mt-5 inline-flex min-h-[var(--tap-min)] items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold tracking-wider transition hover:-translate-y-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cyan)]"
                        style={{ background: promo.accent, color: onAccent(promo.accent), boxShadow: `0 0 24px ${promo.accent}44` }}
                      >
                        {promo.cta} <ArrowRight size={14} />
                      </MagneticButton>
                    </div>
                  </div>
                </HoloPanel>
              </StaggerItem>
            ))}
          </StaggerGroup>
        </div>
      </section>

      {/* VIP */}
      <section id="vip" className="relative py-20 sm:py-28">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(255,215,0,.08),_transparent_45%),radial-gradient(ellipse_at_bottom,_rgba(139,53,255,.12),_transparent_50%)]" />
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <ScrollReveal>
            <SectionHeading eyebrow="VIP preview" title="VIP CLUB" body="A preview of the VIP lounge with simulated privileges. No purchase, deposit, or real reward is offered." />
          </ScrollReveal>
          <StaggerGroup className="mt-12 grid gap-5 md:grid-cols-2 xl:grid-cols-4">
            {TIERS.map((tier) => (
              <StaggerItem key={tier.name}>
                <TiltCard cursorLabel="tier" maxDegrees={4} className="glass-panel group relative overflow-hidden rounded-3xl p-6">
                  <div className="absolute inset-x-0 top-0 h-1" style={{ background: `linear-gradient(90deg,transparent,${tier.color},transparent)` }} />
                  <div className="grid h-14 w-14 place-items-center rounded-2xl bg-black/25" style={{ color: tier.color, boxShadow: `0 0 30px ${tier.color}22` }}><tier.icon size={28} /></div>
                  <h3 className="mt-5 font-display text-lg font-extrabold tracking-wide" style={{ color: tier.color }}>{tier.name}</h3>
                  <p className="mt-1 text-sm text-white/60">{tier.price}</p>
                  <ul className="mt-5 space-y-3">
                    {tier.perks.map((perk) => (
                      <li key={perk} className="flex items-start gap-2 text-sm text-[var(--text-muted)]"><span className="mt-1 h-1.5 w-1.5 rounded-full" style={{ background: tier.color }} />{perk}</li>
                    ))}
                  </ul>
                  <MagneticButton
                    type="button"
                    data-cursor="tier"
                    data-magnetic
                    onClick={() => notify(`${tier.name} preview unlocked (demo).`)}
                    className="mt-6 inline-flex min-h-[var(--tap-min)] w-full items-center justify-center rounded-xl border px-4 py-2.5 text-xs font-bold tracking-wider transition hover:-translate-y-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cyan)]"
                    style={{ borderColor: `${tier.color}55`, color: tier.color }}
                  >
                    VIEW TIER
                  </MagneticButton>
                </TiltCard>
              </StaggerItem>
            ))}
          </StaggerGroup>
        </div>
      </section>

      {/* ABOUT / FOOTER CTA */}
      <section id="about" className="relative overflow-hidden py-20 sm:py-24">
        <div className="absolute inset-0 bg-[linear-gradient(135deg,rgba(14,165,233,.12),rgba(7,22,45,.2),rgba(255,215,0,.08))]" />
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <ScrollReveal>
            <div className="glass-panel neon-border overflow-hidden rounded-[32px] p-8 sm:p-12">
              <div className="grid gap-10 lg:grid-cols-[1.1fr_.9fr] lg:items-center">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.32em] text-[#FFD700]">The Experience</p>
                <h2 className="mt-3 font-display text-3xl font-extrabold sm:text-5xl">A clear, focused crash-game demo.</h2>
                <p className="mt-5 max-w-2xl text-base leading-relaxed text-[var(--text-muted)]">
                  Aviator is a simulated crash-game experience: watch the round unfold, practice your cash-out timing, and explore demo rewards and a VIP preview. Every credit and reward here is simulated — there is no real-money gambling.
                </p>
                <div className="mt-7 flex flex-wrap gap-3">
                  <NeonButton onClick={() => navigate("/register")}>CREATE ACCOUNT <ArrowRight size={16} /></NeonButton>
                  <NeonButton variant="ghost" onClick={() => navigate("/login")}>SIGN IN</NeonButton>
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                {[{ i: Shield, t: "Demo Only", d: "Fictional rounds and simulated credits. No real-money gambling." }, { i: Zap, t: "Instant Feel", d: "Responsive controls and a clear, focused round flow." }, { i: Trophy, t: "Clean Design", d: "Readable panels and a compact, game-first layout." }, { i: Wallet, t: "Ready to Play", d: "Start a simulated round in one click." }].map((f) => (
                  <div key={f.t} className="rounded-2xl border border-white/10 bg-black/20 p-4">
                    <f.i size={20} style={{ color: "#38BDF8" }} />
                    <div className="mt-3 font-display font-bold">{f.t}</div>
                    <div className="mt-1 text-sm text-[var(--text-muted)]">{f.d}</div>
                  </div>
                ))}
              </div>
              </div>
            </div>
          </ScrollReveal>
        </div>
      </section>

      {showBackToTop ? (
        <button
          type="button"
          data-cursor="top"
          onClick={() => window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" })}
          className="motion-enter fixed bottom-6 right-5 z-50 inline-flex min-h-[var(--tap-min)] min-w-[var(--tap-min)] items-center justify-center rounded-full border border-[color-mix(in_srgb,var(--cyan)_50%,transparent)] bg-[color-mix(in_srgb,var(--bg)_85%,transparent)] px-4 py-3 text-xs font-bold tracking-widest text-[var(--cyan)] shadow-lg backdrop-blur-xl hover:brightness-125 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cyan)]"
        >
          ↑ TOP
        </button>
      ) : null}

      <footer className="border-t border-white/10 px-4 py-8 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="font-display text-lg font-extrabold tracking-[0.08em]">AVIATOR</div>
            <div className="mt-1 text-xs text-[var(--text-muted)]">© Aviator Demo. Fictional experience with simulated credits. No real-money gambling, deposits, withdrawals, or payment processing.</div>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap items-center gap-4 text-xs font-semibold text-[var(--text-muted)]">
            {[
              { label: "Games", to: "#games" },
              { label: "Rewards", to: "#promotions" },
              { label: "VIP", to: "#vip" },
              { label: "Terms", to: "/legal/terms" },
              { label: "Privacy", to: "/legal/privacy" },
              { label: "Play responsibly", to: "/legal/age-verification" },
            ].map((link) => (
              <Link
                key={link.label}
                to={link.to}
                className="inline-flex min-h-[var(--tap-min)] min-w-[var(--tap-min)] items-center justify-center rounded hover:text-[var(--cyan)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cyan)]"
              >
                {link.label}
              </Link>
            ))}
          </nav>
        </div>
      </footer>
    </MotionPage>
  );
}

/**
 * Keeps the existing behavior: authenticated sessions go to the real app home;
 * anonymous visitors see the Aviator demo landing.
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
