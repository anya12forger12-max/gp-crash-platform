import { useEffect, useState } from "react";
import { Button } from "@gp/ui";
import { Crown, Sparkles } from "lucide-react";
import { JACKPOT_POOL } from "./mock.js";

const PARTICLES = [
  { left: "8%", top: "22%", size: 7, delay: "0s" },
  { left: "18%", top: "68%", size: 5, delay: "-2.4s" },
  { left: "34%", top: "12%", size: 4, delay: "-1.1s" },
  { left: "55%", top: "76%", size: 8, delay: "-3.3s" },
  { left: "68%", top: "30%", size: 5, delay: "-0.7s" },
  { left: "84%", top: "60%", size: 6, delay: "-2.9s" },
];

function formatJackpot(amount: number): string {
  return amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Live-ish jackpot pool: a slow random walk, occasionally with a big hit. */
function useJackpot(): number {
  const [amount, setAmount] = useState(JACKPOT_POOL);

  useEffect(() => {
    const id = window.setInterval(() => {
      setAmount((prev) => {
        const hit = Math.random() < 0.16 ? Math.random() * 90000 + 4000 : (Math.random() - 0.46) * 40000;
        const next = Math.max(1250000, prev + hit);
        return Math.round(next * 100) / 100;
      });
    }, 1800);
    return () => window.clearInterval(id);
  }, []);

  return amount;
}

/**
 * CasinoHero — the midnight-lounge stage: neon sign, gold-gradient headline,
 * glass jackpot readout and the two stage CTAs.
 */
export function CasinoHero({ onExploreGames, onJoinClub }: { onExploreGames: () => void; onJoinClub: () => void }) {
  const jackpot = useJackpot();
  const jackpotText = formatJackpot(jackpot);

  return (
    <section id="top" className="relative overflow-hidden">
      <div aria-hidden className="casino-aurora" />
      {PARTICLES.map((p, i) => (
        <span
          key={i}
          aria-hidden
          className="casino-particle"
          style={{ left: p.left, top: p.top, width: p.size, height: p.size, animationDelay: p.delay }}
        />
      ))}

      <div className="relative mx-auto max-w-4xl px-3 pb-20 pt-16 text-center sm:pt-24">
        <p className="casino-neon text-[var(--text-xs)] font-black uppercase tracking-[0.55em] text-[var(--casino-gold-bright)]">
          ✦ The City of Lights ✦
        </p>

        <h1
          className="casino-gold-text mt-5 text-[2.5rem] font-black uppercase leading-[0.95] tracking-tight sm:text-[4rem] lg:text-[5.5rem]"
          style={{ filter: "drop-shadow(0 0 24px color-mix(in srgb, var(--casino-gold) 30%, transparent))" }}
        >
          Welcome to the City of Lights
        </h1>

        <p className="mx-auto mt-6 max-w-xl text-[var(--text-lg)] leading-relaxed text-[var(--casino-ink-soft)]">
          Experience the thrill. Enter the extraordinary.
        </p>

        <div className="casino-glass mx-auto mt-10 max-w-2xl rounded-[var(--radius-card)] p-5 text-left">
          <p className="text-[var(--text-xs)] font-bold uppercase tracking-widest text-[var(--text-muted)]">Current jackpot</p>
          <p className="casino-gold-text mt-2 text-[2rem] font-black tabular-nums sm:text-[2.75rem]">{jackpotText}</p>
          <div className="mt-4 flex items-center justify-between gap-3">
            <span className="text-[var(--text-xs)] text-[var(--text-muted)]">Across every table in the house</span>
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-chip)] bg-[color-mix(in_srgb,var(--success)_18%,transparent)] px-2.5 py-1 text-[var(--text-xs)] font-bold text-[var(--success)]">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--success)]" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--success)]" />
              </span>
              Live
            </span>
          </div>
        </div>

        <div className="mt-10 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Button
            size="lg"
            magnetic
            onClick={onExploreGames}
            className="h-14 rounded-[var(--radius-card)] px-8 uppercase tracking-[0.2em]"
            style={{
              background: "linear-gradient(135deg, var(--casino-gold-bright) 0%, var(--casino-gold) 45%, var(--casino-gold-deep) 100%)",
              color: "var(--casino-velvet)",
              boxShadow: "0 12px 36px color-mix(in srgb, var(--casino-gold) 42%, transparent)",
            }}
          >
            <Sparkles size={18} /> Explore Games
          </Button>
          <Button
            size="lg"
            variant="ghost"
            magnetic
            onClick={onJoinClub}
            className="h-14 rounded-[var(--radius-card)] px-8 uppercase tracking-[0.2em]"
            style={{ borderColor: "var(--casino-gold)", color: "var(--casino-gold-bright)", boxShadow: "0 0 26px color-mix(in srgb, var(--casino-gold) 30%, transparent)" }}
          >
            <Crown size={18} /> Join the Club
          </Button>
        </div>
      </div>
    </section>
  );
}
