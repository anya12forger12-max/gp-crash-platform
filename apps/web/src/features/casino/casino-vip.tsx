import { Badge } from "@gp/ui";
import { Crown } from "lucide-react";
import { VIP_TIERS } from "./mock.js";

/**
 * VipsSection — the exclusive club: gold and diamond tier cards.
 */
export function VipsSection({ onJoinClub }: { onJoinClub: () => void }) {
  return (
    <section id="vip" className="px-3 py-10">
      <div className="mx-auto max-w-6xl">
        <div className="gp-aurora overflow-hidden rounded-[var(--radius-card)] border border-[color-mix(in_srgb,var(--casino-gold)_32%,transparent)] bg-[linear-gradient(160deg, rgba(24,29,42,0.9), rgba(11,8,20,0.95))] p-6 text-center sm:p-10">
          <p className="text-[var(--text-xs)] font-black uppercase tracking-[0.55em] text-[var(--casino-gold-bright)]">✦ Exclusive ✦</p>
          <h2 className="casino-gold-text mt-3 text-[1.9rem] font-black uppercase sm:text-[2.6rem]">The VIP Club</h2>
          <p className="mx-auto mt-4 max-w-2xl text-[var(--text-sm)] text-[var(--text-muted)]">
            One membership, every table in the house. Tier progression runs on simulated play credit in this
            demo build; the full loyalty ladder ships with the live platform.
          </p>

          <div className="gp-stagger mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {VIP_TIERS.map((tier) => (
              <div
                key={tier.name}
                className="gp-lift rounded-[var(--radius-card)] border p-4 text-left"
                style={{
                  background: `linear-gradient(165deg, color-mix(in srgb, ${tier.color} 16%, var(--surface)) 0%, var(--surface) 55%)`,
                  borderColor: `color-mix(in srgb, ${tier.color} 44%, var(--border))`,
                }}
              >
                <div className="flex items-center justify-between">
                  <span className="text-3xl" aria-hidden>
                    {tier.emoji}
                  </span>
                  <Badge tone="warning">{tier.name}</Badge>
                </div>
                <h3 className="mt-3 text-[var(--text-lg)] font-bold text-[var(--text)]">{tier.headline}</h3>
                <p className="mt-1 text-[var(--text-sm)] font-black text-[var(--casino-gold)] tabular-nums">{tier.price}</p>
                <ul className="mt-3 flex flex-col gap-2">
                  {tier.benefits.map((b) => (
                    <li key={b} className="flex items-start gap-2 text-[var(--text-xs)] text-[var(--text-muted)]">
                      <span aria-hidden className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: tier.color }} />
                      {b}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>

          <button
            type="button"
            className="gp-lift mt-8 inline-flex min-h-12 items-center gap-2 rounded-[var(--radius-card)] px-8 font-bold text-[var(--text-base)] text-white"
            style={{ background: "linear-gradient(135deg, var(--casino-gold-bright) 0%, var(--casino-gold) 45%, var(--casino-gold-deep) 100%)", boxShadow: "0 12px 36px color-mix(in srgb, var(--casino-gold) 42%, transparent)" }}
            onClick={onJoinClub}
          >
            <Crown size={18} /> Join the Club
          </button>
        </div>
      </div>
    </section>
  );
}
