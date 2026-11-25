import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useSelector } from "react-redux";
import { motion, useReducedMotion } from "framer-motion";
import {
  ArrowRight, Sparkles, Shield, Zap, Crown, Star, Gem, Diamond, Play, Menu, X,
  Trophy, Gift, Flame, Users, Wallet, ChevronRight, Gamepad2, Dice5, Spade, Club,
  CircleDot, Coins, Rocket, BadgeCheck
} from "lucide-react";
import { AppShell } from "../../components/app-shell.js";
import { SplashScreen } from "../auth/splash-screen.js";
import type { RootState } from "../../app/store.js";

const HomeScreen = lazy(() => import("../lobby/home-screen.js").then((m) => ({ default: m.HomeScreen })));

const NAV = [
  { label: "HOME", href: "#home" },
  { label: "GAMES", href: "#games" },
  { label: "REWARDS", href: "#promotions" },
  { label: "VIP CLUB", href: "#vip" },
  { label: "ABOUT / HOW IT WORKS", href: "#about" },
];

/** `route` is present only for games this build can actually open. */
const GAMES = [
  { title: "CYBER SLOTS", desc: "Neon reels, holographic jackpots, and pulse-pounding spins in a futuristic arcade lounge.", icon: Gamepad2, color: "#FF00A8", tag: "HOT", route: "/games/slot" },
  { title: "NEON ROULETTE", desc: "A glowing wheel of fortune with cinematic spins and electric cyberpunk energy.", icon: CircleDot, color: "#00F5FF", tag: "LIVE", route: "/games/roulette" },
  { title: "BLACKJACK 2077", desc: "High-stakes strategy under neon lights where every decision feels legendary.", icon: Spade, color: "#8B35FF", tag: "CLASSIC", route: "/games/blackjack" },
  { title: "DIGITAL POKER", desc: "Read the table, own the bluff, and dominate the elite digital poker room.", icon: Club, color: "#FFD700", tag: "VIP", route: "/games/poker" },
  { title: "HOLOGRAM BACCARAT", desc: "Elegant, fast, and futuristic — baccarat reimagined for Night City.", icon: Diamond, color: "#FF1744", tag: "NEW" },
  { title: "JACKPOT ARENA", desc: "Chase massive simulated jackpots in a high-voltage arena of luck.", icon: Trophy, color: "#FF00A8", tag: "JACKPOT" },
  { title: "LUCKY WHEEL", desc: "Spin the luminous wheel and trigger daily cyber rewards and bonus credits.", icon: Coins, color: "#00F5FF", tag: "DAILY" },
];

/** Demo-only calls to action; each one does what its label says. */
const PROMOS = [
  { title: "FIRST CONTACT BONUS", body: "Start with 5,000 demo credits and claim 500 more to explore Neon City.", cta: "CLAIM +500 DEMO", action: "claim", accent: "#FF00A8", icon: Rocket },
  { title: "DAILY CYBER REWARDS", body: "Daily streaks and surprise drops are part of the full demo lobby.", cta: "COMING SOON", action: "soon", accent: "#00F5FF", icon: Gift },
  { title: "NEON JACKPOT", body: "Watch the simulated jackpot tick in the main arena.", cta: "VIEW JACKPOT", action: "jackpot", accent: "#FFD700", icon: Trophy },
  { title: "VIP NIGHT CITY", body: "Explore elite lounges, premium visuals, and simulated VIP privileges.", cta: "VIEW VIP", action: "vip", accent: "#8B35FF", icon: Crown },
  { title: "LUCKY SPIN PROTOCOL", body: "One spin. Endless neon possibilities. Try the demo slots.", cta: "OPEN SLOTS", action: "slots", accent: "#FF1744", icon: Flame },
] as const;

const TIERS = [
  { name: "SILVER CLASS", price: "Entry Elite", perks: ["Priority demo tables", "Weekly neon drops", "Silver badge"], color: "#C0C7D1", icon: Star },
  { name: "GOLD CLASS", price: "Luxury Access", perks: ["Enhanced rewards", "Gold lounge visuals", "Exclusive events"], color: "#FFD700", icon: Crown },
  { name: "PLATINUM CLASS", price: "High Roller", perks: ["Platinum multipliers", "Personal host avatar", "Early game access"], color: "#B388FF", icon: Gem },
  { name: "DIAMOND ELITE", price: "Night City Legend", perks: ["Diamond aura", "All-access VIP", "Legendary status"], color: "#00F5FF", icon: Diamond },
];

function useCountUp(target: number, active = true) {
  const [value, setValue] = useState(0);
  const reduce = useReducedMotion();
  useEffect(() => {
    if (!active) return;
    if (reduce) { setValue(target); return; }
    let frame = 0;
    const start = performance.now();
    const dur = 1800;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      setValue(Math.floor(eased * target));
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, active, reduce]);
  return value;
}

function JackpotCounter() {
  const [base, setBase] = useState(12_847_293);
  useEffect(() => {
    const id = setInterval(() => setBase((b) => b + Math.floor(Math.random() * 37) + 3), 1200);
    return () => clearInterval(id);
  }, []);
  return (
    <div id="jackpot" className="glass-panel neon-border rounded-2xl px-5 py-4 sm:px-6">
      <p className="text-[11px] font-bold uppercase tracking-[0.28em] text-[#00F5FF]">Simulated Jackpot · Illustrative</p>
      <p className="mt-1 font-display text-3xl font-extrabold tabular-nums text-[#FFD700] sm:text-4xl">
        ${base.toLocaleString()}<span className="text-[#FF00A8]">.00</span>
      </p>
      <p className="mt-1 text-xs text-[var(--text-muted)]">Simulated credits only • No real-money value</p>
    </div>
  );
}

function NeonButton({ children, variant = "primary", onClick, href, className = "" }: { children: React.ReactNode; variant?: "primary" | "ghost"; onClick?: () => void; href?: string; className?: string }) {
  const base = "inline-flex items-center justify-center gap-2 rounded-xl px-6 py-3 font-display text-sm font-bold tracking-wide transition-all duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#00F5FF]";
  const styles = variant === "primary"
    ? "bg-[linear-gradient(135deg,#FF00A8,#8B35FF)] text-white shadow-[0_0_24px_rgba(255,0,168,.35)] hover:shadow-[0_0_36px_rgba(255,0,168,.55)] hover:-translate-y-0.5"
    : "glass-panel text-white hover:border-[#00F5FF]/60 hover:shadow-[0_0_24px_rgba(0,245,255,.2)] hover:-translate-y-0.5";
  if (href) return <a href={href} className={`${base} ${styles} ${className}`}>{children}</a>;
  return <button type="button" onClick={onClick} className={`${base} ${styles} ${className}`}>{children}</button>;
}

function SectionHeading({ eyebrow, title, body, align = "center" }: { eyebrow: string; title: string; body: string; align?: "center" | "left" }) {
  return (
    <div className={align === "center" ? "mx-auto max-w-3xl text-center" : "max-w-3xl"}>
      <p className="text-[11px] font-bold uppercase tracking-[0.32em] text-[#00F5FF]">{eyebrow}</p>
      <h2 className="mt-3 font-display text-3xl font-extrabold tracking-tight text-white sm:text-5xl">{title}</h2>
      <p className="mt-4 text-base leading-relaxed text-[var(--text-muted)] sm:text-lg">{body}</p>
    </div>
  );
}

export function LandingScreen() {
  const navigate = useNavigate();
  const reduce = useReducedMotion();
  const [menuOpen, setMenuOpen] = useState(false);
  const [demoCredits, setDemoCredits] = useState(5000);
  const [toast, setToast] = useState("");
  const toastTimer = useRef<number | null>(null);
  const players = useCountUp(24891, true);

  useEffect(() => () => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
  }, []);

  // One timer, replaced on every message: rapid clicks cannot clear a newer
  // toast early, and the live region stays mounted for screen readers.
  const notify = (msg: string) => {
    setToast(msg);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setToast("");
      toastTimer.current = null;
    }, 2400);
  };
  const claimDemo = () => {
    setDemoCredits((c) => c + 500);
    notify("+500 demo credits added. Simulated only.");
  };
  const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: reduce ? "auto" : "smooth" });
  const promoAction = (action: (typeof PROMOS)[number]["action"]) => {
    switch (action) {
      case "claim": claimDemo(); break;
      case "jackpot": scrollTo("jackpot"); break;
      case "vip": scrollTo("vip"); break;
      case "slots": navigate("/games/slot"); break;
      default: notify("Daily rewards are not available in this demo yet."); break;
    }
  };

  const fadeUp = { hidden: { opacity: 0, y: reduce ? 0 : 24 }, show: { opacity: 1, y: 0, transition: { duration: 0.55 } } };

  return (
    <div data-theme="dark" className="min-h-full bg-[#07070D] text-white">
      <div role="status" aria-live="polite" aria-atomic="true" className="pointer-events-none fixed inset-x-4 top-4 z-[70] flex justify-end">
        {toast ? (
          <div className="glass-panel neon-border-cyan rounded-xl px-4 py-3 text-sm font-semibold text-[#00F5FF] shadow-lg">
            {toast}
          </div>
        ) : null}
      </div>

      {/* NAV */}
      <header className="fixed inset-x-0 top-0 z-50 border-b border-white/10 bg-[#07070D]/65 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6">
          <a href="#home" className="flex items-center gap-3">
            <span className="relative grid h-10 w-10 place-items-center rounded-xl bg-[linear-gradient(135deg,#FF00A8,#8B35FF)] shadow-[0_0_24px_rgba(255,0,168,.45)]">
              <Dice5 size={20} />
              <span className="absolute inset-0 rounded-xl ring-1 ring-white/30" />
            </span>
            <div className="leading-none">
              <div className="font-display text-lg font-extrabold tracking-[0.08em]">NEON<span className="text-[#FFD700]">VEGAS</span></div>
              <div className="text-[10px] tracking-[0.28em] text-[#00F5FF]">CASINO 2077</div>
            </div>
          </a>
          <nav className="hidden items-center gap-6 lg:flex">
            {NAV.map((item) => (
              <a key={item.label} href={item.href} className="group relative text-xs font-bold tracking-[0.2em] text-white/80 hover:text-white">
                {item.label}
                <span className="absolute -bottom-2 left-0 h-[2px] w-0 bg-[linear-gradient(90deg,#FF00A8,#00F5FF)] transition-all duration-300 group-hover:w-full" />
              </a>
            ))}
          </nav>
          <div className="hidden items-center gap-3 lg:flex">
            <div className="glass-panel rounded-xl px-3 py-2 text-xs font-bold text-[#FFD700]"><Wallet size={14} className="mr-1 inline" />{demoCredits.toLocaleString()} DEMO</div>
            <button onClick={() => navigate("/login")} className="rounded-xl px-4 py-2 text-sm font-bold text-white/85 hover:text-white">LOGIN</button>
            <NeonButton onClick={() => navigate("/register")} className="!px-4 !py-2">SIGN UP</NeonButton>
          </div>
          <button
            className="lg:hidden glass-panel rounded-lg p-2"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="Toggle menu"
            aria-expanded={menuOpen}
            aria-controls="landing-mobile-menu"
          >
            {menuOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
        {menuOpen && (
          <div id="landing-mobile-menu" className="glass-panel mx-4 mb-4 grid gap-2 rounded-2xl p-4 lg:hidden">
            {NAV.map((item) => <a key={item.label} href={item.href} onClick={() => setMenuOpen(false)} className="rounded-lg px-3 py-2 text-sm font-bold tracking-wider hover:bg-white/5">{item.label}</a>)}
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button onClick={() => navigate("/login")} className="glass-panel rounded-xl px-4 py-2 text-sm font-bold">LOGIN</button>
              <NeonButton onClick={() => navigate("/register")} className="!px-4 !py-2">SIGN UP</NeonButton>
            </div>
          </div>
        )}
      </header>

      {/* HERO */}
      <section id="home" className="relative overflow-hidden bg-cyber-city pt-28 sm:pt-32">
        <div className="absolute inset-0 cyber-grid opacity-40" />
        <div className="scanlines absolute inset-0" />
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <div className="absolute -left-20 top-20 h-72 w-72 rounded-full bg-[#FF00A8]/20 blur-[120px] animate-pulse-glow" />
          <div className="absolute right-0 top-0 h-96 w-96 rounded-full bg-[#8B35FF]/25 blur-[130px]" />
          <div className="absolute bottom-0 left-1/3 h-72 w-72 rounded-full bg-[#00F5FF]/15 blur-[120px] animate-pulse-glow" />
          {/* skyline silhouette */}
          <svg className="absolute inset-x-0 bottom-0 h-[38%] w-full opacity-70" viewBox="0 0 1440 320" preserveAspectRatio="none">
            <defs>
              <linearGradient id="skyG" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="#190D2E" stopOpacity="0.2" />
                <stop offset="100%" stopColor="#07070D" stopOpacity="1" />
              </linearGradient>
            </defs>
            <path fill="url(#skyG)" d="M0,288L40,272L40,224L80,224L80,160L120,160L120,256L180,256L180,128L220,128L220,96L260,96L260,240L320,240L320,144L360,144L360,80L420,80L420,256L480,256L480,112L520,112L520,64L560,64L560,208L620,208L620,136L680,136L680,48L740,48L740,224L800,224L800,152L860,152L860,88L920,88L920,240L980,240L980,120L1040,120L1040,72L1100,72L1100,256L1160,256L1160,144L1220,144L1220,96L1280,96L1280,272L1340,272L1340,176L1400,176L1400,288L1440,288L1440,320L0,320Z" />
            <g stroke="#00F5FF" strokeOpacity="0.18" strokeWidth="1">
              {Array.from({ length: 30 }).map((_, i) => <line key={i} x1={i * 48} y1="0" x2={i * 48} y2="320" />)}
            </g>
          </svg>
          {/* flying vehicles */}
          <motion.div className="absolute left-[10%] top-[24%] h-[2px] w-24 bg-gradient-to-r from-transparent via-[#FF00A8] to-transparent" animate={reduce ? {} : { x: [0, 180, 0], opacity: [0.2, 1, 0.2] }} transition={{ duration: 8, repeat: Infinity }} />
          <motion.div className="absolute right-[15%] top-[34%] h-[2px] w-20 bg-gradient-to-r from-transparent via-[#00F5FF] to-transparent" animate={reduce ? {} : { x: [0, -140, 0], opacity: [0.2, 1, 0.2] }} transition={{ duration: 7, repeat: Infinity, delay: 1 }} />
        </div>

        <div className="relative mx-auto grid max-w-7xl gap-12 px-4 pb-20 sm:px-6 lg:grid-cols-[1.05fr_.95fr] lg:pb-28 lg:pt-8">
          <motion.div variants={fadeUp} initial="hidden" animate="show" className="max-w-3xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-[#FF00A8]/40 bg-[#FF00A8]/10 px-4 py-2 text-[11px] font-bold uppercase tracking-[0.25em] text-[#FF00A8]">
              <Sparkles size={14} /> Futuristic Las Vegas District
            </div>
            <h1 className="mt-6 font-display text-5xl font-extrabold leading-[0.95] tracking-tight sm:text-7xl">
              <span className="block text-white">THE FUTURE</span>
              <span className="block bg-[linear-gradient(135deg,#FF00A8_0%,#8B35FF_45%,#00F5FF_100%)] bg-clip-text text-transparent neon-text-pink">OF LUCK.</span>
            </h1>
            <p className="mt-6 max-w-2xl text-lg leading-relaxed text-white/75 sm:text-xl">
              Welcome to the city where neon never fades and every moment feels legendary.
            </p>
            <div className="mt-8 flex flex-col gap-4 sm:flex-row">
              <NeonButton onClick={() => navigate("/register")} className="sm:min-w-[220px]">CREATE DEMO ACCOUNT <ArrowRight size={17} /></NeonButton>
              <NeonButton variant="ghost" href="#games" className="sm:min-w-[220px]">EXPLORE THE GAMES <ChevronRight size={17} /></NeonButton>
            </div>
            <div className="mt-8 flex flex-wrap items-center gap-4 text-xs font-semibold text-white/70">
              <span className="flex items-center gap-2"><Shield size={15} className="text-[#00F5FF]" /> Simulated demo credits</span>
              <span className="flex items-center gap-2"><BadgeCheck size={15} className="text-[#22C55E]" /> No real-money gambling</span>
              <span className="flex items-center gap-2"><Users size={15} className="text-[#FFD700]" /> {players.toLocaleString()} simulated players (illustrative)</span>
            </div>
            <div className="mt-10 max-w-md"><JackpotCounter /></div>
          </motion.div>

          <motion.div initial={{ opacity: 0, scale: reduce ? 1 : 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.7, delay: 0.15 }} className="relative">
            <div className="glass-panel neon-border relative overflow-hidden rounded-[28px] p-6 sm:p-8">
              <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,_rgba(255,0,168,.18),_transparent_55%),radial-gradient(circle_at_bottom_right,_rgba(0,245,255,.12),_transparent_45%)]" />
              <div className="relative">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-[0.25em] text-[#FFD700]">Illustrative Console</p>
                    <h3 className="mt-1 font-display text-2xl font-bold">Neon Control Deck</h3>
                  </div>
                  <span className="rounded-full border border-[#22C55E]/40 bg-[#22C55E]/10 px-3 py-1 text-[11px] font-bold text-[#22C55E]">DEMO MODE</span>
                </div>
                <div className="mt-6 grid gap-4 sm:grid-cols-2">
                  {[{ l: "Demo Balance", v: `${demoCredits.toLocaleString()} CR`, c: "#FFD700" }, { l: "Luck Index (sample)", v: "97.4%", c: "#00F5FF" }, { l: "Active Tables (sample)", v: "128", c: "#FF00A8" }, { l: "VIP Status (preview)", v: "GOLD CLASS", c: "#8B35FF" }].map((s) => (
                    <div key={s.l} className="rounded-2xl border border-white/10 bg-black/20 p-4">
                      <p className="text-[11px] uppercase tracking-[0.2em] text-white/55">{s.l}</p>
                      <p className="mt-2 font-display text-xl font-bold" style={{ color: s.c }}>{s.v}</p>
                    </div>
                  ))}
                </div>
                <div className="mt-6 rounded-2xl border border-[#00F5FF]/20 bg-black/25 p-4">
                  <div className="flex items-center justify-between text-xs text-white/60"><span>Neon Energy (illustrative)</span><span className="text-[#00F5FF]">SYNCED</span></div>
                  <div className="mt-3 h-3 overflow-hidden rounded-full bg-white/10">
                    <motion.div
                      className="h-full rounded-full bg-[linear-gradient(90deg,#FF00A8,#8B35FF,#00F5FF)]"
                      initial={reduce ? false : { width: "20%" }}
                      animate={{ width: "86%" }}
                      transition={{ duration: reduce ? 0 : 1.6, ease: "easeOut" }}
                    />
                  </div>
                </div>
                <div className="mt-6 flex flex-wrap gap-3">
                  <NeonButton onClick={claimDemo} className="!px-4 !py-2.5 !text-xs"><Gift size={15} /> CLAIM DEMO CREDITS</NeonButton>
                  <NeonButton variant="ghost" href="#games" className="!px-4 !py-2.5 !text-xs"><Play size={15} /> PLAY DEMO</NeonButton>
                </div>
              </div>
            </div>
          </motion.div>
        </div>
      </section>

      {/* GAMES */}
      <section id="games" className="relative py-20 sm:py-28">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,_rgba(139,53,255,.12),_transparent_60%)]" />
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <SectionHeading eyebrow="Gaming Lobby" title="Choose Your Arena" body="Step into immersive, futuristic game rooms built like neon arcade machines. Every game below is a fictional demo experience with simulated credits only." />
          <div className="mt-12 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
            {GAMES.map((game, i) => (
              <motion.article key={game.title} initial={{ opacity: 0, y: reduce ? 0 : 24 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: "-40px" }} transition={{ duration: 0.45, delay: i * 0.05 }} whileHover={reduce ? {} : { y: -6 }} className="group glass-panel relative overflow-hidden rounded-3xl p-6">
                <div className="absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100" style={{ background: `radial-gradient(circle at top, ${game.color}22, transparent 55%)` }} />
                <div className="absolute inset-x-0 top-0 h-px" style={{ background: `linear-gradient(90deg,transparent,${game.color},transparent)` }} />
                <div className="relative">
                  <div className="flex items-start justify-between gap-4">
                    <div className="grid h-14 w-14 place-items-center rounded-2xl border border-white/10 bg-black/30 shadow-[0_0_24px_rgba(0,0,0,.25)]" style={{ color: game.color, boxShadow: `0 0 24px ${game.color}30` }}>
                      <game.icon size={28} />
                    </div>
                    <span className="rounded-full border px-3 py-1 text-[10px] font-bold tracking-[0.2em]" style={{ borderColor: `${game.color}55`, color: game.color, background: `${game.color}12` }}>{game.tag}</span>
                  </div>
                  <h3 className="mt-5 font-display text-xl font-extrabold tracking-tight text-white">{game.title}</h3>
                  <p className="mt-3 min-h-[72px] text-sm leading-relaxed text-[var(--text-muted)]">{game.desc}</p>
                  <div className="mt-5 flex items-center justify-between">
                    <div className="flex gap-1">{[0,1,2,3,4].map((s) => <span key={s} className="h-1.5 w-6 rounded-full" style={{ background: s < 4 ? game.color : 'rgba(255,255,255,.12)' }} />)}</div>
                    <button
                      onClick={() => {
                        if (game.route) navigate(game.route);
                        else notify(`${game.title} is a visual preview in this demo. Simulated credits only.`);
                      }}
                      className="inline-flex items-center gap-2 rounded-xl border px-4 py-2 text-xs font-bold tracking-wider transition hover:text-black"
                      style={{ borderColor: `${game.color}66`, color: game.color }}
                      onMouseEnter={(e) => { e.currentTarget.style.background = game.color; e.currentTarget.style.color = '#07070D'; }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = game.color; }}
                    >
                      <Play size={14} /> {game.route ? "PLAY DEMO" : "PREVIEW"}
                    </button>
                  </div>
                </div>
              </motion.article>
            ))}
          </div>
        </div>
      </section>

      {/* PROMOTIONS */}
      <section id="promotions" className="relative overflow-hidden py-20 sm:py-28">
        <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(25,13,46,.25),transparent_30%,transparent_70%,rgba(25,13,46,.25))]" />
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <SectionHeading eyebrow="Cyberpunk Promotions" title="Holographic Rewards" body="Digital promotions designed like neon posters from a futuristic casino district. All rewards are demo-only and carry no real-money value." />
          <div className="mt-12 grid gap-5 lg:grid-cols-2">
            {PROMOS.map((promo, i) => (
              <motion.div key={promo.title} initial={{ opacity: 0, x: reduce ? 0 : (i % 2 === 0 ? -20 : 20) }} whileInView={{ opacity: 1, x: 0 }} viewport={{ once: true }} transition={{ duration: 0.45 }} className="glass-panel group relative overflow-hidden rounded-3xl p-6 sm:p-7">
                <div className="absolute -right-12 -top-12 h-36 w-36 rounded-full blur-3xl transition-opacity group-hover:opacity-100 opacity-60" style={{ background: promo.accent }} />
                <div className="absolute inset-0 border border-white/5 rounded-3xl" />
                <div className="relative flex flex-col gap-5 sm:flex-row sm:items-start">
                  <div className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl" style={{ background: `${promo.accent}18`, color: promo.accent, boxShadow: `0 0 24px ${promo.accent}22` }}><promo.icon size={28} /></div>
                  <div className="flex-1">
                    <p className="text-[11px] font-bold tracking-[0.28em]" style={{ color: promo.accent }}>LIMITED PROTOCOL</p>
                    <h3 className="mt-2 font-display text-2xl font-extrabold">{promo.title}</h3>
                    <p className="mt-3 text-sm leading-relaxed text-[var(--text-muted)]">{promo.body}</p>
                    <button onClick={() => promoAction(promo.action)} className="mt-5 inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold tracking-wider text-[#07070D] transition hover:-translate-y-0.5" style={{ background: promo.accent, boxShadow: `0 0 24px ${promo.accent}44` }}>
                      {promo.cta} <ArrowRight size={14} />
                    </button>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* VIP */}
      <section id="vip" className="relative py-20 sm:py-28">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(255,215,0,.08),_transparent_45%),radial-gradient(ellipse_at_bottom,_rgba(139,53,255,.12),_transparent_50%)]" />
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <SectionHeading eyebrow="The Elite District" title="VIP CLUB" body="An exclusive futuristic membership area for Night City legends. Premium aesthetics, elite status, and simulated VIP privileges." />
          <div className="mt-12 grid gap-5 md:grid-cols-2 xl:grid-cols-4">
            {TIERS.map((tier, i) => (
              <motion.div key={tier.name} initial={{ opacity: 0, y: reduce ? 0 : 24 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ duration: 0.45, delay: i * 0.06 }} className="glass-panel group relative overflow-hidden rounded-3xl p-6">
                <div className="absolute inset-x-0 top-0 h-1" style={{ background: `linear-gradient(90deg,transparent,${tier.color},transparent)` }} />
                <div className="grid h-14 w-14 place-items-center rounded-2xl bg-black/25" style={{ color: tier.color, boxShadow: `0 0 30px ${tier.color}22` }}><tier.icon size={28} /></div>
                <h3 className="mt-5 font-display text-lg font-extrabold tracking-wide" style={{ color: tier.color }}>{tier.name}</h3>
                <p className="mt-1 text-sm text-white/60">{tier.price}</p>
                <ul className="mt-5 space-y-3">
                  {tier.perks.map((perk) => (
                    <li key={perk} className="flex items-start gap-2 text-sm text-[var(--text-muted)]"><span className="mt-1 h-1.5 w-1.5 rounded-full" style={{ background: tier.color }} />{perk}</li>
                  ))}
                </ul>
                <button onClick={() => notify(`${tier.name} preview unlocked (demo).`)} className="mt-6 w-full rounded-xl border px-4 py-2.5 text-xs font-bold tracking-wider transition hover:-translate-y-0.5" style={{ borderColor: `${tier.color}55`, color: tier.color }}>
                  VIEW TIER
                </button>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* ABOUT / FOOTER CTA */}
      <section id="about" className="relative overflow-hidden py-20 sm:py-24">
        <div className="absolute inset-0 bg-[linear-gradient(135deg,rgba(255,0,168,.12),rgba(7,7,13,.2),rgba(0,245,255,.1))]" />
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
          <div className="glass-panel neon-border overflow-hidden rounded-[32px] p-8 sm:p-12">
            <div className="grid gap-10 lg:grid-cols-[1.1fr_.9fr] lg:items-center">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.32em] text-[#FFD700]">The Experience</p>
                <h2 className="mt-3 font-display text-3xl font-extrabold sm:text-5xl">A luxurious, dark, immersive, high-tech casino city.</h2>
                <p className="mt-5 max-w-2xl text-base leading-relaxed text-[var(--text-muted)]">
                  NeonVegas combines the glamour of Las Vegas with the atmosphere of Cyberpunk 2077. Explore futuristic game rooms, holographic rewards, and elite VIP districts — all in a premium demo experience with simulated credits only.
                </p>
                <div className="mt-7 flex flex-wrap gap-3">
                  <NeonButton onClick={() => navigate("/register")}>CREATE ACCOUNT <ArrowRight size={16} /></NeonButton>
                  <NeonButton variant="ghost" onClick={() => navigate("/login")}>SIGN IN</NeonButton>
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                {[{ i: Shield, t: "Demo Only", d: "Fictional games and simulated credits. No real-money gambling." }, { i: Zap, t: "Instant Feel", d: "Smooth animations, responsive UI, and cinematic interactions." }, { i: Trophy, t: "Premium Design", d: "Luxury Vegas glamor meets dark cyberpunk energy." }, { i: Wallet, t: "Ready to Play", d: "Jump into the Neon City with one click." }].map((f) => (
                  <div key={f.t} className="rounded-2xl border border-white/10 bg-black/20 p-4">
                    <f.i size={20} style={{ color: "#00F5FF" }} />
                    <div className="mt-3 font-display font-bold">{f.t}</div>
                    <div className="mt-1 text-sm text-[var(--text-muted)]">{f.d}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      <footer className="border-t border-white/10 px-4 py-8 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="font-display text-lg font-extrabold tracking-[0.08em]">NEON<span className="text-[#FFD700]">VEGAS</span></div>
            <div className="mt-1 text-xs text-[var(--text-muted)]">© 2077 NeonVegas Demo. Fictional experience. No real-money gambling, deposits, withdrawals, or payment processing.</div>
          </div>
          <div className="flex flex-wrap gap-4 text-xs font-semibold text-white/65">
            <a href="#games" className="hover:text-[#00F5FF]">Games</a>
            <a href="#promotions" className="hover:text-[#00F5FF]">Rewards</a>
            <a href="#vip" className="hover:text-[#00F5FF]">VIP</a>
            <Link to="/legal/terms" className="hover:text-[#00F5FF]">Terms</Link>
            <Link to="/legal/privacy" className="hover:text-[#00F5FF]">Privacy</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}

/**
 * Keeps the existing behavior: authenticated sessions go to the real app home;
 * anonymous visitors see the new Cyberpunk Vegas landing.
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
