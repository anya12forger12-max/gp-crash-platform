/**
 * Original, code-authored NEO-2077 environment art.
 *
 * These are not stock images or placeholders: the skyline and casino portal are
 * deterministic SVG scenes built from the same palette tokens as the app. They
 * are presentation-only, carry no text or fabricated live data, and animate
 * with CSS so reduced-motion and low-power settings remain honest.
 */
import { useEffect, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { useReducedMotion } from "../../lib/reduced-motion.js";

const FAR_TOWERS = [
  [12, 390, 74], [92, 330, 58], [158, 470, 66], [232, 290, 52], [292, 410, 72],
  [372, 350, 64], [444, 520, 82], [534, 300, 56], [598, 440, 70], [676, 370, 62],
  [746, 500, 78], [832, 320, 58], [898, 430, 68], [974, 360, 64], [1046, 540, 86],
  [1140, 310, 58], [1206, 460, 74], [1288, 380, 66], [1362, 490, 80], [1450, 340, 62],
  [1520, 420, 70],
] as const;

const MID_TOWERS = [
  { x: 40, y: 250, w: 116, h: 510, tint: "cyan" },
  { x: 178, y: 180, w: 138, h: 580, tint: "purple" },
  { x: 338, y: 300, w: 104, h: 460, tint: "gold" },
  { x: 462, y: 132, w: 152, h: 628, tint: "cyan" },
  { x: 640, y: 270, w: 112, h: 490, tint: "pink" },
  { x: 772, y: 206, w: 134, h: 554, tint: "cyan" },
  { x: 928, y: 160, w: 150, h: 600, tint: "purple" },
  { x: 1100, y: 292, w: 108, h: 468, tint: "gold" },
  { x: 1232, y: 224, w: 140, h: 536, tint: "pink" },
  { x: 1396, y: 174, w: 132, h: 586, tint: "cyan" },
] as const;

const TOWER_TINT = {
  cyan: "var(--cyan)",
  purple: "var(--purple)",
  pink: "var(--pink)",
  gold: "var(--gold)",
} as const;

const WINDOWS = [
  [62, 286, 6, 3], [82, 286, 6, 3], [102, 286, 6, 3], [62, 316, 6, 3], [102, 316, 6, 3],
  [204, 218, 7, 3], [230, 218, 7, 3], [256, 218, 7, 3], [282, 218, 7, 3], [204, 252, 7, 3],
  [256, 252, 7, 3], [204, 286, 7, 3], [282, 286, 7, 3],
  [360, 336, 6, 3], [386, 336, 6, 3], [412, 336, 6, 3], [360, 370, 6, 3], [412, 370, 6, 3],
  [492, 178, 7, 3], [522, 178, 7, 3], [552, 178, 7, 3], [582, 178, 7, 3], [492, 214, 7, 3],
  [552, 214, 7, 3], [492, 250, 7, 3], [582, 250, 7, 3],
  [666, 304, 6, 3], [692, 304, 6, 3], [718, 304, 6, 3], [666, 338, 6, 3], [718, 338, 6, 3],
  [800, 240, 7, 3], [828, 240, 7, 3], [856, 240, 7, 3], [884, 240, 7, 3], [800, 276, 7, 3],
  [856, 276, 7, 3], [800, 312, 7, 3], [884, 312, 7, 3],
  [954, 196, 7, 3], [984, 196, 7, 3], [1014, 196, 7, 3], [1044, 196, 7, 3], [954, 232, 7, 3],
  [1014, 232, 7, 3], [954, 268, 7, 3], [1044, 268, 7, 3],
  [1122, 326, 6, 3], [1148, 326, 6, 3], [1174, 326, 6, 3], [1122, 360, 6, 3], [1174, 360, 6, 3],
  [1256, 258, 7, 3], [1284, 258, 7, 3], [1312, 258, 7, 3], [1340, 258, 7, 3], [1256, 294, 7, 3],
  [1312, 294, 7, 3], [1256, 330, 7, 3], [1340, 330, 7, 3],
  [1420, 210, 7, 3], [1450, 210, 7, 3], [1480, 210, 7, 3], [1510, 210, 7, 3], [1420, 246, 7, 3],
  [1480, 246, 7, 3], [1420, 282, 7, 3], [1510, 282, 7, 3],
] as const;

const VEHICLES = [
  { x: 80, y: 158, scale: 1, delay: 0, duration: 22 },
  { x: 940, y: 96, scale: 0.7, delay: -9, duration: 28 },
  { x: 380, y: 118, scale: 0.5, delay: -16, duration: 34 },
] as const;

/** Layered skyline: architecture, abstract holograms, wet street, air traffic. */
export function CinematicCity() {
  const reduce = useReducedMotion();
  const ref = useRef<SVGSVGElement>(null);

  // Restrained, one-rAF parallax. Touch input and reduced motion are skipped;
  // the scene remains legible when the effect is absent.
  useEffect(() => {
    if (reduce) return;
    let frame: number | null = null;
    let pointerX = 0;

    const apply = () => {
      frame = null;
      const el = ref.current;
      if (!el) return;
      const scroll = Math.min(Math.max(window.scrollY, 0), 600);
      el.style.setProperty("--city-far-y", `${(scroll * 0.012).toFixed(1)}px`);
      el.style.setProperty("--city-mid-x", `${(pointerX * 0.35).toFixed(1)}px`);
      el.style.setProperty("--city-mid-y", `${(-scroll * 0.025).toFixed(1)}px`);
      el.style.setProperty("--city-holo-x", `${(pointerX * 0.8).toFixed(1)}px`);
      el.style.setProperty("--city-holo-y", `${(-scroll * 0.05).toFixed(1)}px`);
      el.style.setProperty("--city-gate-x", `${(pointerX * 0.5).toFixed(1)}px`);
      el.style.setProperty("--city-gate-y", `${(-scroll * 0.035).toFixed(1)}px`);
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(apply);
    };
    const onPointer = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      pointerX = (event.clientX / Math.max(window.innerWidth, 1) - 0.5) * 18;
      schedule();
    };
    const onScroll = () => schedule();

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pointermove", onPointer, { passive: true });
    apply();
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pointermove", onPointer);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [reduce]);

  return (
    <svg
      ref={ref}
      aria-hidden
      className="cinematic-city"
      viewBox="0 0 1600 900"
      preserveAspectRatio="xMidYMid slice"
      focusable="false"
    >
      <defs>
        <radialGradient id="city-horizon" cx="52%" cy="78%" r="62%">
          <stop offset="0%" stopColor="var(--cyan)" stopOpacity="0.42" />
          <stop offset="42%" stopColor="var(--purple)" stopOpacity="0.16" />
          <stop offset="100%" stopColor="var(--bg)" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="city-halo" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--pink)" stopOpacity="0.5" />
          <stop offset="100%" stopColor="var(--pink)" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="city-tower" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#142238" stopOpacity="0.92" />
          <stop offset="100%" stopColor="#060a12" stopOpacity="0.98" />
        </linearGradient>
        <linearGradient id="city-street" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--cyan)" stopOpacity="0.24" />
          <stop offset="100%" stopColor="var(--bg)" stopOpacity="0.9" />
        </linearGradient>
        <linearGradient id="city-reflect" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="var(--cyan)" stopOpacity="0" />
          <stop offset="48%" stopColor="var(--pink)" stopOpacity="0.5" />
          <stop offset="100%" stopColor="var(--cyan)" stopOpacity="0" />
        </linearGradient>
        <filter id="city-glow" x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="7" result="blur" />
          <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
        <filter id="city-haze" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="22" />
        </filter>
        <linearGradient id="city-air" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="var(--gold)" stopOpacity="0" />
          <stop offset="100%" stopColor="var(--gold)" stopOpacity="0.7" />
        </linearGradient>
      </defs>

      <rect width="1600" height="900" fill="url(#city-horizon)" opacity="0.75" />
      <ellipse cx="810" cy="690" rx="520" ry="150" fill="url(#city-halo)" opacity="0.42" filter="url(#city-haze)" />

      <g className="cinematic-city__far" fill="#080d17" opacity="0.82">
        {FAR_TOWERS.map(([x, y, w], i) => (
          <rect key={`far-${x}-${i}`} x={x} y={900 - y} width={w} height={y} rx="2" />
        ))}
      </g>

      <g className="cinematic-city__towers">
        {MID_TOWERS.map((tower, i) => (
          <g key={`mid-${tower.x}`}>
            <rect x={tower.x} y={tower.y} width={tower.w} height={tower.h} rx="4" fill="url(#city-tower)" />
            <rect
              x={tower.x} y={tower.y} width={tower.w} height="3"
              fill={TOWER_TINT[tower.tint]} opacity="0.85" filter="url(#city-glow)"
            />
            <rect
              x={tower.x + tower.w - 3} y={tower.y + 16} width="2" height={tower.h - 32}
              fill={TOWER_TINT[tower.tint]} opacity="0.5"
            />
            {i % 3 === 0 ? (
              <path
                d={`M${tower.x + tower.w / 2} ${tower.y - 44} L${tower.x + tower.w / 2} ${tower.y - 4}`}
                stroke={TOWER_TINT[tower.tint]} strokeWidth="2" opacity="0.7"
              />
            ) : null}
          </g>
        ))}
      </g>

      <g fill="var(--gold)" opacity="0.6">
        {WINDOWS.map(([x, y, w, h], i) => (
          <rect key={`win-${x}-${y}-${i}`} x={x} y={y} width={w} height={h} rx="1" opacity={i % 4 === 0 ? 0.95 : 0.45} />
        ))}
      </g>

      {/* Abstract holograms: geometry only, no readable text or invented brand copy. */}
      <g className="cinematic-city__holograms" filter="url(#city-glow)">
        <g opacity="0.75">
          <rect x="212" y="370" width="118" height="72" rx="8" fill="none" stroke="var(--cyan)" strokeWidth="2" />
          <circle cx="248" cy="406" r="17" fill="none" stroke="var(--cyan)" strokeWidth="2" />
          <path d="M276 392h38M276 406h30M276 420h36" stroke="var(--pink)" strokeWidth="2" />
        </g>
        <g opacity="0.7">
          <rect x="966" y="300" width="134" height="84" rx="8" fill="none" stroke="var(--pink)" strokeWidth="2" />
          <path d="M1000 356l18-32 18 32z" fill="none" stroke="var(--cyan)" strokeWidth="2" />
          <path d="M1048 324h38M1048 340h30M1048 356h36" stroke="var(--gold)" strokeWidth="2" />
        </g>
        <g opacity="0.65">
          <rect x="1338" y="332" width="116" height="70" rx="8" fill="none" stroke="var(--gold)" strokeWidth="2" />
          <circle cx="1396" cy="367" r="20" fill="none" stroke="var(--gold)" strokeWidth="2" />
          <path d="M1378 367h36M1396 349v36" stroke="var(--pink)" strokeWidth="1.5" />
        </g>
      </g>

      {/* Casino spine: the district's lit destination, centred but never a logo. */}
      <g className="cinematic-city__casino">
        <path d="M672 760V470q128-118 256 0v290z" fill="#0b1220" stroke="var(--gold)" strokeOpacity="0.5" strokeWidth="2" />
        <path d="M716 760V508q84-78 168 0v252" fill="none" stroke="var(--cyan)" strokeOpacity="0.45" strokeWidth="2" />
        <path d="M800 386v-62M770 344l30-30 30 30" fill="none" stroke="var(--gold)" strokeWidth="3" filter="url(#city-glow)" />
        <circle cx="800" cy="470" r="34" fill="none" stroke="var(--pink)" strokeOpacity="0.7" strokeWidth="2" />
        <path d="M780 470h40M800 450v40" stroke="var(--cyan)" strokeOpacity="0.8" strokeWidth="2" />
      </g>

      <path d="M0 760h1600v140H0z" fill="url(#city-street)" />
      <path d="M0 760h1600" stroke="var(--cyan)" strokeOpacity="0.35" strokeWidth="2" />
      <g opacity="0.55" filter="url(#city-glow)">
        <path d="M120 792h1360" stroke="url(#city-reflect)" strokeWidth="3" />
        <path d="M260 830h1080" stroke="url(#city-reflect)" strokeWidth="2" />
        <path d="M420 866h760" stroke="url(#city-reflect)" strokeWidth="2" />
        <path d="M800 766v134" stroke="var(--pink)" strokeOpacity="0.3" strokeWidth="2" />
      </g>

      <g className="cinematic-city__traffic">
        {VEHICLES.map((v, i) => (
          <g key={`vehicle-${i}`} transform={`translate(${v.x} ${v.y}) scale(${v.scale})`}>
            <g
              className="cinematic-city__vehicle"
              style={{
                "--vehicle-delay": `${v.delay}s`,
                "--vehicle-duration": `${v.duration}s`,
              } as CSSProperties}
            >
              <path d="M-120 0h92" stroke="url(#city-air)" strokeWidth="2" opacity="0.7" />
              <rect x="-28" y="-4" width="56" height="8" rx="4" fill="#111c2d" stroke="var(--gold)" strokeOpacity="0.7" />
              <circle cx="26" cy="0" r="3" fill="var(--gold)" filter="url(#city-glow)" />
            </g>
          </g>
        ))}
      </g>

      <ellipse cx="800" cy="716" rx="760" ry="92" fill="var(--cyan)" opacity="0.06" filter="url(#city-haze)" />
    </svg>
  );
}

const GATE_LIGHTS = [
  [214, 432], [246, 432], [278, 432], [954, 432], [986, 432], [1018, 432],
] as const;

/** Interactive casino threshold: CSS perspective only, skipped on touch/reduced motion. */
export function CinematicEntrance({ className = "" }: { className?: string }) {
  const reduce = useReducedMotion();
  const frame = useRef<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
  }, []);

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (reduce || event.pointerType === "touch") return;
    const el = ref.current;
    if (!el) return;
    const { clientX, clientY } = event;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const px = (clientX - rect.left) / rect.width - 0.5;
      const py = (clientY - rect.top) / rect.height - 0.5;
      el.style.setProperty("--gate-y", `${(px * 7).toFixed(2)}deg`);
      el.style.setProperty("--gate-x", `${(-py * 5).toFixed(2)}deg`);
    });
  };

  const reset = () => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    const el = ref.current;
    if (!el) return;
    el.style.setProperty("--gate-x", "0deg");
    el.style.setProperty("--gate-y", "0deg");
  };

  return (
    <div
      ref={ref}
      className={`cinematic-entrance ${className}`}
      onPointerMove={onPointerMove}
      onPointerLeave={reset}
      onPointerCancel={reset}
    >
      <svg
        aria-hidden
        className="cinematic-entrance__art"
        viewBox="0 0 1200 760"
        preserveAspectRatio="xMidYMid meet"
        focusable="false"
      >
        <defs>
          <linearGradient id="gate-arch" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#17243a" />
            <stop offset="100%" stopColor="#070b13" />
          </linearGradient>
          <linearGradient id="gate-floor" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--cyan)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--bg)" stopOpacity="0.96" />
          </linearGradient>
          <radialGradient id="gate-aura" cx="50%" cy="48%" r="50%">
            <stop offset="0%" stopColor="var(--gold)" stopOpacity="0.3" />
            <stop offset="100%" stopColor="var(--gold)" stopOpacity="0" />
          </radialGradient>
          <filter id="gate-glow" x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="6" result="blur" />
            <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>

        <ellipse cx="600" cy="386" rx="404" ry="330" fill="url(#gate-aura)" />
        <path d="M92 700V208q0-70 70-70h68v562z" fill="url(#gate-arch)" stroke="var(--hairline)" />
        <path d="M1108 700V208q0-70-70-70h-68v562z" fill="url(#gate-arch)" stroke="var(--hairline)" />
        <path d="M230 700V306q0-150 370-176 370 26 370 176v394z" fill="#080d16" stroke="var(--gold)" strokeOpacity="0.55" strokeWidth="3" />
        <path d="M282 700V330q0-112 318-134 318 22 318 134v370" fill="none" stroke="var(--cyan)" strokeOpacity="0.36" strokeWidth="2" />
        <path d="M338 700V362q0-78 262-98 262 20 262 98v338" fill="none" stroke="var(--pink)" strokeOpacity="0.3" strokeWidth="2" />

        <g className="cinematic-entrance__sign" filter="url(#gate-glow)">
          <path d="M600 218l88 50v100l-88 50-88-50V268z" fill="none" stroke="var(--gold)" strokeWidth="3" />
          <circle cx="600" cy="318" r="30" fill="none" stroke="var(--cyan)" strokeWidth="2.5" />
          <path d="M578 318h44M600 296v44" stroke="var(--pink)" strokeWidth="2" />
          <path d="M600 206v-34M548 229l-18-28M652 229l18-28" stroke="var(--gold)" strokeWidth="2" opacity="0.75" />
        </g>

        <g opacity="0.9">
          {GATE_LIGHTS.map(([x, y]) => (
            <circle key={`gate-${x}`} cx={x} cy={y} r="5" fill="var(--cyan)" filter="url(#gate-glow)" />
          ))}
        </g>

        <g fill="none" stroke="var(--gold)" strokeOpacity="0.55">
          <rect x="122" y="300" width="86" height="290" rx="12" />
          <path d="M146 344h38M146 372h38M146 400h24" stroke="var(--cyan)" strokeOpacity="0.7" />
          <rect x="992" y="300" width="86" height="290" rx="12" />
          <path d="M1016 344h38M1016 372h38M1016 400h24" stroke="var(--pink)" strokeOpacity="0.7" />
        </g>

        <path d="M0 700h1200v60H0z" fill="url(#gate-floor)" />
        <g opacity="0.5" filter="url(#gate-glow)">
          <path d="M300 716h600" stroke="var(--cyan)" strokeWidth="2" />
          <path d="M382 736h436" stroke="var(--pink)" strokeWidth="2" />
          <path d="M600 700v60" stroke="var(--gold)" strokeWidth="2" />
        </g>
        <path d="M0 700h1200" stroke="var(--cyan)" strokeOpacity="0.4" strokeWidth="2" />
      </svg>
    </div>
  );
}
