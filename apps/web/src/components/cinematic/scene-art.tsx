import { useId } from "react";

export const CINEMATIC_SCENES = [
  "vegas",
  "lobby",
  "crash",
  "slots",
  "roulette",
  "blackjack",
  "poker",
  "vip",
  "baccarat",
  "wheel",
  "rewards",
  "promotions",
] as const;

export type CinematicSceneKey = (typeof CINEMATIC_SCENES)[number];

export const SCENE_LABELS: Record<CinematicSceneKey, string> = {
  vegas: "Futuristic Las Vegas skyline in the rain",
  lobby: "Cinematic neon casino floor",
  crash: "High-altitude neon flight corridor",
  slots: "Illuminated slot machine arcade",
  roulette: "Luxury roulette table under spotlights",
  blackjack: "Futuristic blackjack salon",
  poker: "High-stakes poker room",
  vip: "Exclusive futuristic VIP lounge",
  baccarat: "Sophisticated baccarat salon",
  wheel: "Holographic lucky wheel stage",
  rewards: "Holographic rewards chamber",
  promotions: "Cinematic promotional marquee",
};

const SCENE_TINT: Record<CinematicSceneKey, [string, string]> = {
  vegas: ["var(--brand-pink)", "var(--brand-cyan)"],
  lobby: ["var(--brand-purple)", "var(--brand-cyan)"],
  crash: ["var(--danger)", "var(--brand-gold)"],
  slots: ["var(--brand-pink)", "var(--brand-gold)"],
  roulette: ["var(--brand-cyan)", "var(--success)"],
  blackjack: ["var(--brand-purple)", "var(--brand-cyan)"],
  poker: ["var(--brand-gold)", "var(--brand-purple)"],
  vip: ["var(--brand-gold)", "var(--brand-pink)"],
  baccarat: ["var(--brand-gold)", "var(--brand-purple)"],
  wheel: ["var(--brand-cyan)", "var(--brand-pink)"],
  rewards: ["var(--brand-cyan)", "var(--brand-gold)"],
  promotions: ["var(--brand-pink)", "var(--brand-purple)"],
};

/** Maps game codes from GET /v1/games to a scene. Unknown games get the floor. */
export function sceneForGame(code: string): CinematicSceneKey {
  const key = code.toLowerCase();
  if (key.includes("crash") || key.includes("aviator")) return "crash";
  if (key.includes("slot")) return "slots";
  if (key.includes("roulette")) return "roulette";
  if (key.includes("blackjack")) return "blackjack";
  if (key.includes("poker")) return "poker";
  if (key.includes("baccarat")) return "baccarat";
  if (key.includes("wheel") || key.includes("lucky")) return "wheel";
  return "lobby";
}

function Skyline({ fill, glow }: { fill: string; glow: string }) {
  return (
    <>
      <path
        fill={fill}
        d="M0 626V470h86v86h54V334h72v222h58V406h96v140h62V286h74v260h70V370h88v180h64V318h76v232h62V418h82v132h58V344h82v206h74V392h90v234h64V300h86v326z"
      />
      <g fill={glow} opacity="0.75">
        {Array.from({ length: 46 }).map((_, i) => (
          <rect key={i} x={(i * 71) % 1580} y={350 + ((i * 53) % 220)} width="5" height="12" rx="1" />
        ))}
      </g>
      <g stroke={glow} strokeWidth="2" opacity="0.45">
        <path d="M170 334v-86m0 0h64m-64 0-30-34m30 34 48-40" fill="none" />
        <path d="M1090 300v-104m0 0h72m-72 0-34-32m34 32 52-46" fill="none" />
      </g>
    </>
  );
}

function Rain() {
  return (
    <g className="cine-rain" stroke="var(--brand-cyan)" strokeWidth="1" opacity="0.24">
      {Array.from({ length: 38 }).map((_, i) => (
        <line
          key={i}
          x1={(i * 97) % 1600}
          y1={(i * 61) % 720}
          x2={(i * 97) % 1600 - 14}
          y2={(i * 61) % 720 + 86}
        />
      ))}
    </g>
  );
}

function Reflections({ glow }: { glow: string }) {
  return (
    <g opacity="0.24" stroke={glow} strokeWidth="3">
      {Array.from({ length: 12 }).map((_, i) => (
        <line key={i} x1={40 + i * 132} y1="690" x2={10 + i * 132} y2="900" />
      ))}
    </g>
  );
}

function VegasScene({ glow }: { glow: string }) {
  return (
    <>
      <Skyline fill="var(--brand-obsidian)" glow={glow} />
      <g className="cine-drift">
        <path d="M-80 250h160" stroke="var(--brand-pink)" strokeWidth="3" opacity="0.85" />
        <path d="M1180 190h140" stroke="var(--brand-cyan)" strokeWidth="3" opacity="0.75" />
        <path d="M760 330h110" stroke="var(--brand-gold)" strokeWidth="2" opacity="0.7" />
      </g>
      <g className="cine-pulse">
        <rect x="1240" y="372" width="138" height="64" rx="8" fill="var(--brand-obsidian)" stroke={glow} strokeWidth="2" />
        <text x="1309" y="411" textAnchor="middle" fill="var(--brand-cyan)" fontSize="20" fontFamily="Space Grotesk, sans-serif" letterSpacing="3">NEON</text>
        <rect x="230" y="410" width="104" height="54" rx="6" fill="var(--brand-obsidian)" stroke="var(--brand-pink)" strokeWidth="2" />
        <text x="282" y="443" textAnchor="middle" fill="var(--brand-pink)" fontSize="16" fontFamily="Space Grotesk, sans-serif" letterSpacing="2">CASINO</text>
      </g>
      <path d="M560 626v-92a120 120 0 0 1 240 0v92" fill="none" stroke="var(--brand-gold)" strokeWidth="5" opacity="0.6" />
      <Rain />
      <Reflections glow={glow} />
    </>
  );
}

function LobbyScene({ glow }: { glow: string }) {
  return (
    <>
      <g stroke={glow} strokeWidth="2" opacity="0.3">
        {Array.from({ length: 11 }).map((_, i) => (
          <line key={i} x1={800} y1="540" x2={i * 160} y2="900" />
        ))}
        {[590, 650, 720, 800, 890].map((y) => (
          <line key={y} x1="0" y1={y} x2="1600" y2={y} />
        ))}
      </g>
      {[180, 520, 860, 1200].map((x, i) => (
        <g key={x}>
          <rect x={x} y={360 + (i % 2) * 20} width="220" height="280" rx="16" fill="var(--brand-obsidian)" stroke={glow} strokeWidth="2" opacity="0.8" />
          <rect x={x + 26} y={400 + (i % 2) * 20} width="168" height="92" rx="8" fill="var(--brand-obsidian)" />
          <circle cx={x + 110} cy={470 + (i % 2) * 20} r="26" fill="none" stroke="var(--brand-gold)" strokeWidth="4" opacity="0.8" />
          <rect x={x + 60} y={540 + (i % 2) * 20} width="100" height="10" rx="5" fill={i % 2 ? "var(--brand-cyan)" : "var(--brand-pink)"} opacity="0.7" className="cine-pulse" />
        </g>
      ))}
      <g className="cine-pulse" opacity="0.7">
        <circle cx="800" cy="180" r="86" fill="none" stroke="var(--brand-gold)" strokeWidth="4" />
        <circle cx="800" cy="180" r="54" fill="none" stroke="var(--brand-cyan)" strokeWidth="2" />
      </g>
    </>
  );
}

function CrashScene({ glow }: { glow: string }) {
  return (
    <>
      <g stroke="var(--danger)" strokeWidth="2" opacity="0.35">
        {Array.from({ length: 16 }).map((_, i) => (
          <line key={i} x1={i * 100} y1="900" x2={i * 100 + 160} y2="420" />
        ))}
      </g>
      <path d="M-40 720C280 690 520 600 760 430S1240 200 1680 120" fill="none" stroke={glow} strokeWidth="6" opacity="0.85" className="cine-drift" />
      <path d="M-40 720C280 690 520 600 760 430S1240 200 1680 120L1680 900H-40Z" fill="var(--danger)" opacity="0.06" />
      <g className="cine-drift">
        <g transform="translate(760 430) rotate(-28)">
          <path d="M-58 0 44-18 20 0 44 18Z" fill="var(--brand-text)" />
          <path d="M-58 0-20-8-20 8Z" fill="var(--danger)" />
        </g>
      </g>
      <g fill="var(--brand-gold)" opacity="0.8">
        {Array.from({ length: 9 }).map((_, i) => (
          <circle key={i} cx={240 + i * 150} cy={610 - i * 52} r={i % 2 ? 2 : 3} className="cine-pulse" />
        ))}
      </g>
    </>
  );
}

function SlotsScene({ glow }: { glow: string }) {
  const symbols = ["7", "★", "◆", "♣", "◉"];
  return (
    <>
      {[280, 670, 1060].map((x, reel) => (
        <g key={x}>
          <rect x={x - 120} y="220" width="240" height="500" rx="24" fill="var(--brand-void)" stroke={glow} strokeWidth="4" />
          <rect x={x - 88} y="260" width="176" height="390" rx="12" fill="var(--brand-void)" />
          {symbols.map((symbol, i) => (
            <g key={symbol} className={i === reel ? "cine-pulse" : undefined}>
              <rect x={x - 64} y={286 + i * 72} width="128" height="58" rx="10" fill="var(--brand-void)" opacity={i === reel ? 1 : 0.45} />
              <text x={x} y={326 + i * 72} textAnchor="middle" fill={i === reel ? "var(--brand-gold)" : "var(--brand-text-muted)"} fontSize="34" fontFamily="Space Grotesk, sans-serif">{symbol}</text>
            </g>
          ))}
        </g>
      ))}
      <rect x="600" y="760" width="400" height="26" rx="13" fill="var(--brand-pink)" className="cine-pulse" opacity="0.6" />
    </>
  );
}

function RouletteScene() {
  return (
    <>
      <ellipse cx="800" cy="610" rx="620" ry="250" fill="var(--brand-obsidian)" stroke="var(--brand-cyan)" strokeWidth="4" opacity="0.9" />
      <ellipse cx="800" cy="610" rx="470" ry="180" fill="var(--brand-obsidian)" stroke="var(--success)" strokeWidth="2" />
      <g className="cine-orbit">
        <g transform="translate(800 600)">
          <circle r="168" fill="var(--brand-obsidian)" stroke="var(--brand-gold)" strokeWidth="6" />
          {Array.from({ length: 18 }).map((_, i) => (
            <line key={i} x1="0" y1="-160" x2="0" y2="160" stroke={i % 2 ? "var(--danger)" : "var(--brand-text)"} strokeWidth="8" opacity="0.34" transform={`rotate(${i * 20})`} />
          ))}
          <circle r="58" fill="var(--brand-obsidian)" stroke="var(--brand-cyan)" strokeWidth="3" />
          <circle r="14" fill="var(--brand-gold)" />
        </g>
      </g>
      <g stroke="var(--brand-gold)" strokeWidth="2" opacity="0.6">
        <path d="M470 160 620 470M1130 160 980 470" />
      </g>
    </>
  );
}

function Cards({ y, tilt = 0 }: { y: number; tilt?: number }) {
  return (
    <g transform={`rotate(${tilt} 800 ${y})`}>
      {[-140, -50, 40, 130].map((dx, i) => (
        <g key={dx} transform={`translate(${800 + dx} ${y})`}>
          <rect x="-52" y="-72" width="104" height="144" rx="10" fill="var(--brand-text)" stroke="var(--brand-purple)" strokeWidth="3" />
          <text x="-34" y="-42" fill={i % 2 ? "var(--danger)" : "var(--brand-graphite)"} fontSize="26" fontFamily="Space Grotesk, sans-serif">{i % 2 ? "♥" : "♠"}</text>
          <text x="0" y="18" textAnchor="middle" fill="var(--brand-graphite)" fontSize="30" fontFamily="Space Grotesk, sans-serif">{["A", "K", "Q", "J"][i]}</text>
        </g>
      ))}
    </g>
  );
}

function BlackjackScene() {
  return (
    <>
      <ellipse cx="800" cy="660" rx="660" ry="250" fill="var(--brand-obsidian)" stroke="var(--brand-purple)" strokeWidth="4" />
      <Cards y={330} />
      <Cards y={620} tilt={3} />
      <g className="cine-pulse">
        {[520, 800, 1080].map((x) => (
          <g key={x} transform={`translate(${x} 800)`}>
            <circle r="44" fill="var(--brand-obsidian)" stroke="var(--brand-gold)" strokeWidth="5" />
            <circle r="24" fill="none" stroke="var(--brand-pink)" strokeWidth="5" strokeDasharray="8 8" />
          </g>
        ))}
      </g>
    </>
  );
}

function PokerScene({ glow }: { glow: string }) {
  return (
    <>
      <ellipse cx="800" cy="640" rx="690" ry="270" fill="var(--brand-obsidian)" stroke={glow} strokeWidth="5" />
      <ellipse cx="800" cy="640" rx="560" ry="200" fill="var(--brand-obsidian)" stroke="var(--success)" strokeWidth="2" />
      {[-260, -100, 60, 220].map((dx, i) => (
        <g key={dx} transform={`translate(${800 + dx} 620)`}>
          <rect x="-48" y="-68" width="96" height="136" rx="9" fill="var(--brand-text)" stroke={i % 2 ? "var(--danger)" : "var(--brand-graphite)"} strokeWidth="3" />
          <text x="0" y="12" textAnchor="middle" fill="var(--brand-graphite)" fontSize="28" fontFamily="Space Grotesk, sans-serif">{["A", "10", "K", "Q"][i]}</text>
        </g>
      ))}
      {[180, 400, 620, 840, 1060, 1280].map((x, i) => (
        <g key={x} className="cine-pulse" transform={`translate(${x} ${i % 2 ? 330 : 900})`}>
          <ellipse rx="92" ry="34" fill="var(--brand-obsidian)" stroke={glow} strokeWidth="2" />
          <circle r="24" fill="var(--brand-obsidian)" stroke="var(--brand-gold)" strokeWidth="2" />
        </g>
      ))}
      <text x="800" y="500" textAnchor="middle" fill="var(--brand-gold)" fontSize="22" fontFamily="Space Grotesk, sans-serif" letterSpacing="4">HIGH STAKES</text>
    </>
  );
}

function VipScene({ glow }: { glow: string }) {
  return (
    <>
      <path d="M100 900V380a180 180 0 0 1 360 0v520M1140 900V380a180 180 0 0 1 360 0v520" fill="var(--brand-obsidian)" stroke={glow} strokeWidth="4" />
      <path d="M520 900V300h560v600" fill="var(--brand-obsidian)" stroke="var(--brand-gold)" strokeWidth="4" />
      <g className="cine-pulse">
        <circle cx="800" cy="430" r="120" fill="none" stroke="var(--brand-gold)" strokeWidth="5" />
        <circle cx="800" cy="430" r="84" fill="none" stroke="var(--brand-pink)" strokeWidth="3" />
        <text x="800" y="444" textAnchor="middle" fill="var(--brand-gold)" fontSize="48" fontFamily="Space Grotesk, sans-serif">VIP</text>
      </g>
      {[380, 640, 900, 1160].map((x, i) => (
        <g key={x} className="cine-drift">
          <line x1={x} y1="700" x2={x} y2="900" stroke="var(--brand-gold)" strokeWidth="3" />
          <circle cx={x} cy="700" r="18" fill={i % 2 ? "var(--brand-pink)" : "var(--brand-cyan)"} opacity="0.8" />
        </g>
      ))}
    </>
  );
}

function BaccaratScene({ glow }: { glow: string }) {
  return (
    <>
      <g stroke={glow} strokeWidth="3" opacity="0.42" fill="none">
        <path d="M180 900V420a620 620 0 0 1 1240 0v480" />
        <path d="M360 900V470a440 440 0 0 1 880 0v430" />
        <path d="M540 900V520a260 260 0 0 1 520 0v380" />
      </g>
      <ellipse cx="800" cy="690" rx="590" ry="210" fill="var(--brand-obsidian)" stroke="var(--brand-gold)" strokeWidth="5" />
      <ellipse cx="800" cy="690" rx="440" ry="140" fill="var(--brand-obsidian)" stroke="var(--brand-purple)" strokeWidth="2" />
      <g className="cine-pulse">
        {[-320, -190, -60, 70, 200, 330].map((dx, i) => (
          <g key={dx} transform={`translate(${800 + dx} ${640 + (i % 2) * 12}) rotate(${i * 3 - 8})`}>
            <rect x="-42" y="-62" width="84" height="124" rx="8" fill="var(--brand-text)" stroke={glow} strokeWidth="2" />
            <text x="-24" y="-34" fill={i % 2 ? "var(--danger)" : "var(--brand-graphite)"} fontSize="20" fontFamily="Space Grotesk, sans-serif">
              {i % 2 ? "♥" : "♠"}
            </text>
            <text x="0" y="16" textAnchor="middle" fill="var(--brand-graphite)" fontSize="24" fontFamily="Space Grotesk, sans-serif">
              {["A", "K", "Q", "J", "10", "9"][i]}
            </text>
          </g>
        ))}
      </g>
      {[480, 800, 1120].map((x) => (
        <g key={x} transform={`translate(${x} 786)`}>
          <circle r="34" fill="color-mix(in srgb, var(--brand-gold) 18%, var(--brand-void))" stroke="var(--brand-gold)" strokeWidth="5" />
          <circle r="18" fill="none" stroke="var(--brand-pink)" strokeWidth="4" strokeDasharray="6 6" />
        </g>
      ))}
    </>
  );
}

function WheelScene({ glow }: { glow: string }) {
  return (
    <>
      <g stroke="var(--brand-cyan)" strokeWidth="2" opacity="0.28">
        <path d="M800 0 160 620M800 0 1440 620M420 0 260 620M1180 0 1340 620" />
      </g>
      <g className="cine-orbit">
        <g transform="translate(800 500)">
          <circle r="300" fill="none" stroke={glow} strokeWidth="4" strokeDasharray="18 26" opacity="0.7" />
          <circle r="250" fill="var(--brand-void)" stroke="var(--brand-gold)" strokeWidth="8" />
          {Array.from({ length: 16 }).map((_, i) => (
            <path
              key={i}
              d="M0 0L-62 -238A250 250 0 0 1 62 -238Z"
              fill={i % 2 ? "var(--brand-pink)" : "var(--brand-cyan)"}
              opacity={i % 2 ? 0.42 : 0.34}
              transform={`rotate(${i * 22.5})`}
            />
          ))}
          <circle r="112" fill="var(--brand-void)" stroke="var(--brand-cyan)" strokeWidth="4" />
          <circle r="58" fill="none" stroke="var(--brand-gold)" strokeWidth="5" />
          {Array.from({ length: 8 }).map((_, i) => (
            <circle
              key={i}
              cx={Math.cos((i * Math.PI) / 4) * 176}
              cy={Math.sin((i * Math.PI) / 4) * 176}
              r="14"
              fill={i % 2 ? "var(--brand-gold)" : "var(--brand-pink)"}
              className="cine-pulse"
            />
          ))}
        </g>
      </g>
      <path d="M300 820h1000" stroke="var(--brand-gold)" strokeWidth="6" opacity="0.55" />
      <g className="cine-pulse" opacity="0.7">
        <circle cx="420" cy="820" r="24" fill="var(--brand-cyan)" />
        <circle cx="1180" cy="820" r="24" fill="var(--brand-pink)" />
      </g>
    </>
  );
}

function RewardsScene({ glow }: { glow: string }) {
  return (
    <>
      <g className="cine-orbit">
        <g transform="translate(800 470)">
          <circle r="240" fill="none" stroke="var(--brand-gold)" strokeWidth="3" strokeDasharray="14 22" opacity="0.75" />
          <circle r="170" fill="none" stroke={glow} strokeWidth="2" opacity="0.6" />
          <path d="M0-120 96-40 62 96H-62L-96-40Z" fill="var(--brand-void)" stroke="var(--brand-cyan)" strokeWidth="5" />
          <path d="M0-120 0 96M-96-40 96-40" stroke="var(--brand-gold)" strokeWidth="3" opacity="0.7" />
        </g>
      </g>
      {[260, 460, 1140, 1340].map((x, i) => (
        <g key={x} className="cine-pulse" transform={`translate(${x} ${300 + i * 130})`}>
          <circle r="46" fill="color-mix(in srgb, var(--brand-gold) 18%, var(--brand-void))" stroke="var(--brand-gold)" strokeWidth="5" />
          <text y="12" textAnchor="middle" fill="var(--brand-gold)" fontSize="34" fontFamily="Space Grotesk, sans-serif">₹</text>
        </g>
      ))}
    </>
  );
}

function PromotionsScene({ glow }: { glow: string }) {
  return (
    <>
      {[180, 620, 1060].map((x, i) => (
        <g key={x} className={i === 1 ? "cine-pulse" : undefined}>
          <rect x={x} y={260 + (i % 2) * 40} width="360" height="250" rx="18" fill="var(--brand-void)" stroke={glow} strokeWidth="4" />
          <rect x={x + 26} y={290 + (i % 2) * 40} width="308" height="132" rx="10" fill="var(--brand-void)" />
          <text x={x + 180} y={370 + (i % 2) * 40} textAnchor="middle" fill={i % 2 ? "var(--brand-cyan)" : "var(--brand-pink)"} fontSize="26" fontFamily="Space Grotesk, sans-serif" letterSpacing="3">
            {["BONUS", "DROPS", "EVENTS"][i]}
          </text>
          <line x1={x} y1={510 + (i % 2) * 40} x2={x + 360} y2={510 + (i % 2) * 40} stroke="var(--brand-gold)" strokeWidth="5" />
        </g>
      ))}
      <g stroke="var(--brand-cyan)" strokeWidth="2" opacity="0.4">
        <path d="M320 0 560 260M800 0 800 260M1280 0 1040 260" />
      </g>
    </>
  );
}

function SceneLayers({ scene, glow }: { scene: CinematicSceneKey; glow: string }) {
  switch (scene) {
    case "vegas": return <VegasScene glow={glow} />;
    case "lobby": return <LobbyScene glow={glow} />;
    case "crash": return <CrashScene glow={glow} />;
    case "slots": return <SlotsScene glow={glow} />;
    case "roulette": return <RouletteScene />;
    case "blackjack": return <BlackjackScene />;
    case "poker": return <PokerScene glow={glow} />;
    case "vip": return <VipScene glow={glow} />;
    case "baccarat": return <BaccaratScene glow={glow} />;
    case "wheel": return <WheelScene glow={glow} />;
    case "rewards": return <RewardsScene glow={glow} />;
    case "promotions": return <PromotionsScene glow={glow} />;
  }
}

/**
 * Original, dependency-free animated plate. It is sharp at 4K, weighs nothing
 * on mobile, and is the honest fallback when no licensed video is configured.
 */
export function SceneArt({ scene, className = "" }: { scene: CinematicSceneKey; className?: string }) {
  const uid = useId().replace(/:/g, "");
  const [first, second] = SCENE_TINT[scene];
  const skyId = `cine-sky-${uid}`;
  const glowId = `cine-glow-${uid}`;
  const floorId = `cine-floor-${uid}`;

  return (
    <svg
      className={`cine-art ${className}`}
      viewBox="0 0 1600 900"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={skyId} x1="0" x2="1" y1="0" y2="1">
          <stop offset="0%" stopColor="var(--brand-void)" />
          <stop offset="48%" stopColor={scene === "vegas" ? "var(--brand-void)" : "var(--brand-void)"} />
          <stop offset="100%" stopColor="var(--brand-void)" />
        </linearGradient>
        <linearGradient id={floorId} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={first} stopOpacity="0.18" />
          <stop offset="100%" stopColor="var(--brand-void)" stopOpacity="0.96" />
        </linearGradient>
        <filter id={glowId} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="8" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      <rect width="1600" height="900" fill={`url(#${skyId})`} />
      <g filter={`url(#${glowId})`} opacity="0.5">
        <circle cx="260" cy="200" r="180" fill={first} opacity="0.22" className="cine-drift" />
        <circle cx="1340" cy="260" r="220" fill={second} opacity="0.16" className="cine-drift" />
      </g>
      <g filter={`url(#${glowId})`}>
        <SceneLayers scene={scene} glow={second} />
      </g>
      <rect y="640" width="1600" height="260" fill={`url(#${floorId})`} />
      <g className="cine-scan" opacity="0.12">
        {Array.from({ length: 18 }).map((_, i) => (
          <line key={i} x1="0" y1={i * 52} x2="1600" y2={i * 52} stroke="var(--brand-cyan)" strokeWidth="1" />
        ))}
      </g>
    </svg>
  );
}
