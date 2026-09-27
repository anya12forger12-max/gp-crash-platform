import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { Button, Card, Money, Stat, Badge, SectionTitle, Skeleton, ErrorState } from "@gp/ui";
import { Rocket, Wallet, Gift, Trophy, Zap } from "lucide-react";
import type { RootState, AppDispatch } from "../../app/store.js";
import { balanceUpdated } from "../../app/store.js";
import { endpoints } from "../../api/client.js";

interface Game {
  code: string;
  name: string;
  enabled: boolean;
  online?: number;
}

const ART: Record<string, { emoji: string; gradient: string }> = {
  crash: { emoji: "🚀", gradient: "linear-gradient(135deg, var(--primary), var(--mult-high))" },
  mines: { emoji: "💣", gradient: "linear-gradient(135deg, var(--warning), var(--danger))" },
  roulette: { emoji: "🎡", gradient: "linear-gradient(135deg, var(--mult-mid), var(--info))" },
  slots: { emoji: "🎰", gradient: "linear-gradient(135deg, var(--success), var(--info))" },
};

export function HomeScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const { balance, currency, user, online } = useSelector((s: RootState) => s.session);
  const navigate = useNavigate();
  const [games, setGames] = useState<Game[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const [g, b] = await Promise.all([endpoints.games(), endpoints.balance()]);
        if (stop) return;
        setGames(g);
        dispatch(balanceUpdated(b.balance));
      } catch (e) {
        if (!stop) setError(e instanceof Error ? e.message : "Could not load the lobby");
      }
    };
    void load();
    return () => {
      stop = true;
    };
  }, [dispatch]);

  return (
    <div className="flex flex-col gap-4 p-3">
      {/* hero balance */}
      <Card
        className="relative overflow-hidden p-4"
        style={{ background: "linear-gradient(135deg, color-mix(in srgb, var(--primary) 22%, var(--surface)), var(--surface))" }}
      >
        <div aria-hidden className="pointer-events-none absolute -right-6 -top-6 text-8xl opacity-15">
          🪙
        </div>
        <p className="text-[var(--text-xs)] font-semibold uppercase tracking-widest text-[var(--text-muted)]">
          Total balance
        </p>
        <div className="mt-1 flex items-baseline gap-2">
          <Money value={balance} currency={currency} size="xl" sign="none" />
        </div>
        <div className="mt-3 flex gap-2">
          <Button variant="success" onClick={() => navigate("/wallet/deposit/crypto")} className="flex-1">
            <Gift size={16} /> Deposit
          </Button>
          <Button variant="ghost" onClick={() => navigate("/wallet/withdraw")} className="flex-1">
            <Wallet size={16} /> Withdraw
          </Button>
        </div>
      </Card>

      <div className="grid grid-cols-2 gap-2">
        <Stat icon="🎯" label="Bets today" value={<span className="tabular-nums">0</span>} />
        <Stat icon="🏆" label="Biggest win" value={<Money value="0" size="sm" sign="none" />} />
      </div>

      <section>
        <SectionTitle action={online ? <Badge tone="live" pulse>Live</Badge> : <Badge tone="warning">Offline</Badge>}>
          Games
        </SectionTitle>
        {error ? (
          <ErrorState message={error} onRetry={() => window.location.reload()} />
        ) : !games ? (
          <div className="grid grid-cols-2 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-28" />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            {games.map((g) => {
              const art = ART[g.code] ?? { emoji: "🎲", gradient: "linear-gradient(135deg, var(--info), var(--mult-mid))" };
              const live = g.enabled;
              return (
                <button
                  key={g.code}
                  type="button"
                  disabled={!live}
                  onClick={() => navigate(g.code === "crash" ? "/crash" : `/games/${g.code}`)}
                  className="group relative overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] p-3 text-left transition-transform active:scale-[0.98] disabled:opacity-50"
                >
                  <div className="absolute inset-0 opacity-25" style={{ background: art.gradient }} aria-hidden />
                  <div className="relative flex flex-col gap-1">
                    <span aria-hidden className="text-3xl">
                      {art.emoji}
                    </span>
                    <span className="text-[var(--text-base)] font-bold text-[var(--text)]">{g.name}</span>
                    {live ? (
                      <span className="flex items-center gap-1 text-[var(--text-xs)] font-semibold text-[var(--success)]">
                        <Zap size={12} /> Play now
                      </span>
                    ) : (
                      <span className="text-[var(--text-xs)] text-[var(--text-muted)]">Coming soon</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section>
        <SectionTitle>Your progress</SectionTitle>
        <Card className="flex flex-col gap-2 p-3">
          <div className="flex items-center justify-between text-[var(--text-sm)]">
            <span className="text-[var(--text-muted)]">VIP tier</span>
            <span className="font-bold text-[var(--warning)]">{user?.vipTier ?? "Bronze"}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
            <div className="h-full w-[18%]" style={{ background: "linear-gradient(90deg, var(--warning), var(--primary))" }} />
          </div>
          <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
            <Trophy size={12} className="mr-1 inline" />
            Wager to level up and unlock rakeback
          </p>
        </Card>
      </section>

      <button
        type="button"
        onClick={() => navigate("/crash")}
        className="flex min-h-[var(--tap-min)] items-center justify-center gap-2 rounded-[var(--radius-card)] text-[var(--text-base)] font-bold text-white"
        style={{ background: "linear-gradient(135deg, var(--primary), var(--mult-high))" }}
      >
        <Rocket size={18} /> Play Crash
      </button>
    </div>
  );
}
