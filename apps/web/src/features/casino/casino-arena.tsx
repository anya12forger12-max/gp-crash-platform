import { Button } from "@gp/ui";
import { Badge, Card, SectionTitle, useTilt } from "@gp/ui";
import { Zap } from "lucide-react";
import { CASINO_GAMES, LIVE_WINS, PROMOS, type CasinoGame } from "./mock.js";

/**
 * LiveCasinoTicker — infinite marquee of fictional live wins.
 */
export function LiveCasinoTicker() {
  const items = [...LIVE_WINS, ...LIVE_WINS];
  return (
    <section id="live" className="border-y border-[var(--border)] bg-[var(--surface-2)] py-4">
      <p className="mb-3 px-3 text-center text-[var(--text-xs)] font-bold uppercase tracking-widest text-[var(--text-muted)]">
        Live from the floor
      </p>
      <div className="no-scrollbar overflow-hidden">
        <div className="casino-marquee flex w-max gap-3">
          {items.map((w, i) => (
            <div
              key={`${w.id}-${i}`}
              className="flex min-w-max items-center gap-2 rounded-[var(--radius-chip)] border border-[var(--border)] bg-[var(--surface)] px-4 py-2"
            >
              <span className="text-[var(--text-sm)] font-bold text-[var(--casino-ink)]">{w.player}</span>
              <span className="text-[var(--text-xs)] text-[var(--text-muted)]">cashed out @ {w.multiplier.toFixed(2)}x</span>
              <span className="text-[var(--text-sm)] font-black text-[var(--success)] tabular-nums">${w.payout}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/** One demo table. Tilt is desktop-only; touch users keep the flat card. */
function GameTile({ game, onDemo }: { game: CasinoGame; onDemo: (game: CasinoGame) => void }) {
  const ref = useTilt<HTMLDivElement>();
  return (
    <Card ref={ref} className="gp-tilt gp-holo group relative overflow-hidden rounded-[var(--radius-card)] p-0">
      <div className="relative flex h-36 items-center justify-center overflow-hidden">
        <div aria-hidden className="absolute inset-0 opacity-60 transition-transform duration-500 group-hover:scale-105" style={{ background: game.gradient }} />
        <span aria-hidden className="relative text-6xl drop-shadow-[0_8px_24px_rgba(0,0,0,0.6)] transition-transform duration-500 group-hover:scale-110 group-hover:-rotate-6">
          {game.emoji}
        </span>
      </div>
      <div className="p-4">
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-[var(--text-lg)] font-bold text-[var(--text)]">{game.name}</h3>
          <span className="rounded-[var(--radius-chip)] bg-[var(--surface-2)] px-2 py-0.5 text-[var(--text-xs)] font-bold text-[var(--text-muted)] tabular-nums">
            RTP {game.rtp}
          </span>
        </div>
        <p className="mt-1 text-[var(--text-sm)] text-[var(--text-muted)]">{game.tagline}</p>
        <p className="mt-2 text-[var(--text-xs)] leading-relaxed text-[var(--text-muted)]">{game.description}</p>
        <Button magnetic size="sm" className="mt-4 w-full" onClick={() => onDemo(game)}>
          <Zap size={14} /> Play Demo
        </Button>
      </div>
    </Card>
  );
}

/**
 * GamesGallery — the casino floor: neon-glow demo game cards with simulated
 * demo play. Demo play never touches real money or the backend.
 */
export function GamesGallery({ onDemo }: { onDemo: (game: CasinoGame) => void }) {
  return (
    <section id="games" className="px-3 py-10">
      <div className="mx-auto max-w-6xl">
        <SectionTitle
          action={
            <Badge tone="warning" className="gp-lift">
              Demo play only
            </Badge>
          }
        >
          The Floor
        </SectionTitle>
        <p className="mb-6 max-w-2xl text-[var(--text-sm)] text-[var(--text-muted)]">
          Six tables, one glittering house. Every card, reel and wheel below is a fictional demo table with
          simulated credits — no real-money gambling, deposits or withdrawals.
        </p>

        <div className="gp-stagger grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {CASINO_GAMES.map((g) => (
            <GameTile key={g.code} game={g} onDemo={onDemo} />
          ))}
        </div>
      </div>
    </section>
  );
}

/**
 * Promotions — gold-gradient / neon promo cards.
 */
export function Promotions() {
  return (
    <section id="promotions" className="border-t border-[var(--border)] bg-[var(--surface-2)] px-3 py-10">
      <div className="mx-auto max-w-6xl">
        <SectionTitle>Promotions</SectionTitle>
        <div className="gp-stagger grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {PROMOS.map((p) => (
            <Card key={p.id} className="gp-holo overflow-hidden rounded-[var(--radius-card)] p-4">
              <div aria-hidden className="h-20 rounded-[var(--radius-input)]" style={{ background: p.gradient }} />
              <div className="mt-4 flex items-center gap-3">
                <span className="text-2xl" aria-hidden>
                  {p.emoji}
                </span>
                <div>
                  <h3 className="text-[var(--text-base)] font-bold text-[var(--text)]">{p.title}</h3>
                  <span className="text-[var(--text-xs)] font-bold uppercase tracking-wider text-[var(--casino-gold)]">{p.tag}</span>
                </div>
              </div>
              <p className="mt-2 text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">{p.body}</p>
            </Card>
          ))}
        </div>
      </div>
    </section>
  );
}
