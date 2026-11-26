import { useId, type CSSProperties, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Dice5, LockKeyhole } from "lucide-react";

/** Small, reusable mark — the auth screen must not compete with a huge logo. */
export function AuthBrand({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <span
        aria-hidden
        className={`grid place-items-center rounded-xl bg-[var(--grad-brand)] text-white shadow-[0_0_22px_rgba(255,0,168,.35)] ${
          compact ? "h-9 w-9" : "h-11 w-11"
        }`}
      >
        <Dice5 size={compact ? 18 : 21} />
      </span>
      <span className="leading-none">
        <span className={`block font-display font-extrabold tracking-[0.08em] ${compact ? "text-base" : "text-lg"}`}>
          NEON<span className="text-[var(--warning)]">VEGAS</span>
        </span>
        <span className="mt-1 block text-[9px] tracking-[0.3em] text-[var(--cyan)]">CASINO 2077</span>
      </span>
    </div>
  );
}

/**
 * Cinematic city plate. It is vector rather than a bitmap so it stays crisp on
 * retina displays and adds no download weight. The composition keeps the right
 * half dark and quiet — the form is the focal point, not the artwork.
 */
function CinematicCity() {
  const rawId = useId();
  const id = rawId.replace(/[^a-zA-Z0-9_-]/g, "");
  const sky = `${id}-sky`;
  const street = `${id}-street`;
  const glow = `${id}-glow`;
  const glass = `${id}-glass`;

  return (
    <svg className="absolute inset-0 h-full w-full" viewBox="0 0 900 1200" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <defs>
        <linearGradient id={sky} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#100a24" />
          <stop offset="42%" stopColor="#0b0a1c" />
          <stop offset="100%" stopColor="#04040a" />
        </linearGradient>
        <linearGradient id={street} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#160d2b" />
          <stop offset="100%" stopColor="#030309" />
        </linearGradient>
        <linearGradient id={glass} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#8b35ff" stopOpacity="0.42" />
          <stop offset="55%" stopColor="#00f5ff" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#ff00a8" stopOpacity="0.32" />
        </linearGradient>
        <filter id={glow} x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="16" />
        </filter>
      </defs>

      <rect width="900" height="1200" fill={`url(#${sky})`} />

      {/* atmospheric haze above the skyline */}
      <ellipse cx="260" cy="360" rx="420" ry="230" fill="#8b35ff" opacity="0.16" filter={`url(#${glow})`} />
      <ellipse cx="740" cy="240" rx="300" ry="180" fill="#00f5ff" opacity="0.12" filter={`url(#${glow})`} />
      <ellipse cx="500" cy="620" rx="520" ry="180" fill="#ff00a8" opacity="0.08" filter={`url(#${glow})`} />

      {/* distant skyline */}
      <g opacity="0.55">
        {([
          [0, 520, 90, 680], [96, 590, 66, 610], [168, 470, 104, 730], [280, 560, 72, 640],
          [360, 410, 120, 790], [490, 520, 80, 680], [580, 460, 100, 740], [690, 550, 74, 650],
          [770, 430, 130, 770],
        ] as const).map(([x, y, w, h], i) => (
          <g key={i}>
            <rect x={x} y={y} width={w} height={h} fill="#0c0a1c" />
            <rect x={x + 6} y={y + 12} width={Math.max(w - 12, 8)} height={h - 12} fill={`url(#${glass})`} opacity="0.22" />
            {Array.from({ length: 9 }).map((_, row) => (
              <line
                key={row}
                x1={x + 8}
                x2={x + w - 8}
                y1={y + 34 + row * 56}
                y2={y + 34 + row * 56}
                stroke={i % 2 === 0 ? "#00f5ff" : "#ff00a8"}
                strokeOpacity="0.16"
                strokeWidth="2"
              />
            ))}
          </g>
        ))}
      </g>

      {/* holographic casino signage — abstract light, never readable text */}
      <g filter={`url(#${glow})`} opacity="0.75">
        <rect x="110" y="300" width="180" height="92" rx="18" fill="none" stroke="#ff00a8" strokeWidth="4" strokeOpacity="0.55" />
        <rect x="566" y="250" width="220" height="120" rx="24" fill="none" stroke="#00f5ff" strokeWidth="4" strokeOpacity="0.45" />
        <circle cx="690" cy="310" r="38" fill="none" stroke="#8b35ff" strokeWidth="5" strokeOpacity="0.6" />
        <path d="M150 360 C210 318, 250 382, 286 336" fill="none" stroke="#00f5ff" strokeWidth="6" strokeOpacity="0.4" />
        <path d="M600 330 L650 292 L700 330 L750 292" fill="none" stroke="#ff00a8" strokeWidth="6" strokeOpacity="0.35" />
      </g>

      {/* rain-slick street and its reflections */}
      <rect y="900" width="900" height="300" fill={`url(#${street})`} />
      <g opacity="0.32">
        <path d="M450 900 L60 1200" stroke="#00f5ff" strokeWidth="2" strokeOpacity="0.35" />
        <path d="M450 900 L840 1200" stroke="#ff00a8" strokeWidth="2" strokeOpacity="0.3" />
        <path d="M450 900 L250 1200" stroke="#8b35ff" strokeWidth="1.5" strokeOpacity="0.35" />
        <path d="M450 900 L650 1200" stroke="#8b35ff" strokeWidth="1.5" strokeOpacity="0.35" />
        <ellipse cx="260" cy="1030" rx="120" ry="14" fill="#ff00a8" opacity="0.12" />
        <ellipse cx="680" cy="1090" rx="150" ry="16" fill="#00f5ff" opacity="0.1" />
      </g>

      {/* rain — static geometry, animated only as a whole in CSS */}
      <g className="auth-rain" stroke="#d8d4ff" strokeOpacity="0.18" strokeWidth="1.4">
        {Array.from({ length: 42 }).map((_, i) => (
          <line key={i} x1={(i * 47) % 900} y1={(i * 83) % 860} x2={(i * 47) % 900 - 8} y2={(i * 83) % 860 + 26} />
        ))}
      </g>
    </svg>
  );
}

const STATUS = [
  { label: "CITY STATUS", value: "ONLINE", color: "var(--success)" },
  { label: "NETWORK", value: "CONNECTED", color: "var(--cyan)" },
  { label: "DISTRICT", value: "NEON EMPIRE", color: "var(--warning)" },
] as const;

const PARTICLES = [
  [8, 22, 0, 13], [18, 68, 2.4, 16], [27, 41, 5.1, 12], [35, 82, 1.2, 15],
  [44, 17, 7.3, 14], [52, 61, 3.6, 17], [61, 34, 9.1, 12], [69, 76, 4.8, 15],
  [78, 27, 6.7, 13], [86, 55, 0.9, 16], [92, 88, 8.2, 14], [13, 48, 10.5, 15],
] as const;

export function AuthShell({
  eyebrow = "SECURE ACCESS",
  title,
  subtitle,
  children,
  footer,
}: {
  eyebrow?: string;
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const reduce = useReducedMotion();

  return (
    <div className="relative min-h-[100dvh] overflow-hidden bg-[#050509] text-[var(--text)]">
      {/* mobile atmosphere: the city is optional here, the form stays readable */}
      <div aria-hidden className="pointer-events-none absolute inset-0 lg:hidden">
        <div className="absolute inset-0 bg-[radial-gradient(90%_55%_at_10%_0%,rgba(139,53,255,.25),transparent_65%),radial-gradient(70%_45%_at_100%_100%,rgba(0,245,255,.13),transparent_60%)]" />
        <div className="cyber-grid absolute inset-0 opacity-20" />
      </div>

      <div className="relative mx-auto grid min-h-[100dvh] w-full max-w-[1600px] lg:grid-cols-[minmax(0,1.05fr)_minmax(460px,.95fr)]">
        {/* LEFT — cinematic experience */}
        <aside className="relative hidden min-h-[100dvh] overflow-hidden border-r border-white/5 lg:block">
          <div aria-hidden className="absolute inset-0">
            <CinematicCity />
            <div className="absolute inset-0 bg-[linear-gradient(90deg,rgba(5,5,9,.32),rgba(5,5,9,.58)_60%,rgba(5,5,9,.88))]" />
            <div className="cyber-grid absolute inset-0 opacity-15" />
            <div className="scanlines absolute inset-0" />
            <div className="auth-fog absolute -left-24 top-1/3 h-72 w-[36rem] rounded-full bg-[var(--accent-2)]/20 blur-[110px]" />
            {PARTICLES.map(([left, top, delay, duration], i) => (
              <span
                key={i}
                className="auth-particle"
                style={{ left: `${left}%`, top: `${top}%`, animationDelay: `${delay}s`, animationDuration: `${duration}s` } as CSSProperties}
              />
            ))}
          </div>

          <div className="relative z-10 flex min-h-[100dvh] flex-col justify-between px-10 py-9 xl:px-14 xl:py-12">
            <AuthBrand />

            <div className="max-w-xl">
              <p className="text-[11px] font-bold uppercase tracking-[0.34em] text-[var(--cyan)]">
                District 07 · Private access
              </p>
              <h2 className="mt-5 font-display text-[clamp(2.7rem,4.6vw,4.6rem)] font-extrabold leading-[0.96] tracking-tight">
                ENTER THE
                <br />
                <span className="bg-[linear-gradient(120deg,var(--primary),var(--accent-2)_52%,var(--cyan))] bg-clip-text text-transparent">
                  NEON EMPIRE
                </span>
              </h2>
              <p className="mt-6 max-w-md text-base leading-relaxed text-[var(--text-muted)] sm:text-lg">
                Your next experience begins beyond the ordinary.
              </p>

              <dl className="mt-10 grid gap-3 sm:grid-cols-3">
                {STATUS.map((item) => (
                  <div key={item.label} className="rounded-2xl border border-white/5 bg-black/25 px-3 py-3 backdrop-blur-md">
                    <dt className="text-[9px] font-bold tracking-[0.22em] text-[var(--text-muted)]">{item.label}</dt>
                    <dd className="mt-1.5 flex items-center gap-2 text-[11px] font-bold tracking-wider text-[var(--text)]">
                      <span
                        aria-hidden
                        className={`h-1.5 w-1.5 rounded-full ${reduce ? "" : "animate-pulse-glow"}`}
                        style={{ background: item.color, boxShadow: `0 0 10px ${item.color}` }}
                      />
                      {item.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>

            <p className="text-[11px] tracking-wide text-white/40">18+ only · Play responsibly · Encrypted session</p>
          </div>
        </aside>

        {/* RIGHT — authentication panel */}
        <main className="relative flex min-h-[100dvh] items-center justify-center px-4 py-8 sm:px-8 lg:px-10 xl:px-16">
          <motion.section
            initial={reduce ? false : { opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: reduce ? 0 : 0.42, ease: [0.16, 1, 0.3, 1] }}
            className="w-full max-w-[440px]"
          >
            <div className="mb-8 lg:hidden">
              <AuthBrand compact />
            </div>

            <p className="text-[10px] font-bold uppercase tracking-[0.32em] text-[var(--cyan)]">{eyebrow}</p>
            <h1 className="mt-3 font-display text-[clamp(2rem,5vw,2.75rem)] font-extrabold leading-[1.02] tracking-tight">
              {title}
            </h1>
            <p className="mt-3 text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)] sm:text-[var(--text-base)]">
              {subtitle}
            </p>

            <div className="auth-panel glass-panel mt-7 rounded-[26px] p-5 shadow-[0_28px_90px_rgba(0,0,0,.55)] sm:p-7">
              <div className="flex flex-col gap-4">{children}</div>
            </div>

            {footer ? (
              <div className="auth-shell__footer mt-6 text-center text-[var(--text-sm)] text-[var(--text-muted)]">{footer}</div>
            ) : null}

            <p className="mt-8 flex items-center justify-center gap-1.5 text-center text-[11px] text-white/35">
              <LockKeyhole size={12} className="text-[var(--success)]" />
              secured by neonvegas · session encrypted in transit
            </p>
          </motion.section>
        </main>
      </div>
    </div>
  );
}
