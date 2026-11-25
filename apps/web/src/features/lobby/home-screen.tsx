import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { Button, Card, Money, Stat, Badge, SectionTitle, Skeleton, ErrorState, Multiplier, MaskedName, ProgressBar, Chip } from "@gp/ui";
import { Rocket, Wallet, Gift, Trophy, Zap, History, Radio, CalendarClock } from "lucide-react";
import { LeaderboardScreen } from "../leaderboard/leaderboard-screen.js";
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
  blackjack: { emoji: "🃏", gradient: "linear-gradient(135deg, var(--danger), var(--warning))" },
  poker: { emoji: "♠️", gradient: "linear-gradient(135deg, var(--text), var(--primary))" },
  slot: { emoji: "🎰", gradient: "linear-gradient(135deg, var(--success), var(--info))" },
  slots: { emoji: "🎰", gradient: "linear-gradient(135deg, var(--success), var(--info))" },
};

export function HomeScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const { balance, currency, user, online } = useSelector((s: RootState) => s.session);
  const feedWins = useSelector((s: RootState) => s.feed.wins);
  const crashStatus = useSelector((s: RootState) => s.session.crash.status);
  const crashNextIn = useSelector((s: RootState) => s.session.crash.nextRoundIn);
  const navigate = useNavigate();
  const [games, setGames] = useState<Game[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<{ betsToday: number; biggestWin: string } | null>(null);
  const [vipStatus, setVipStatus] = useState<{ tier: { name: string }; percentToNext: number } | null>(null);

  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const [g, b, vip] = await Promise.all([
          endpoints.games(),
          endpoints.balance(),
          endpoints.vipStatus().catch(() => null),
        ]);
        if (stop) return;
        // the game service answers the shared list envelope `{ items: [...] }`;
        // reading it as an array crashed the lobby on its first render
        setGames(g.items);
        dispatch(balanceUpdated(b.balance));
        if (vip) setVipStatus({ tier: { name: vip.tier.name }, percentToNext: vip.percentToNext });
        // the lobby's "Bets today" / "Biggest win" figures come from the player's
        // own bet history for the current local window -- never a made-up zero
        const from = new Date();
        from.setHours(0, 0, 0, 0);
        const to = new Date();
        const mine = await endpoints
          .historyBets({ from: from.toISOString(), to: to.toISOString(), limit: 200 })
          .catch(() => null);
        if (stop || !mine) return;
        const todays = mine.items.filter((bet) => new Date(bet.placedAt) >= from);
        setStats({
          betsToday: todays.length,
          biggestWin: todays.reduce((best, bet) => (Number(bet.payout) > Number(best) ? bet.payout : best), "0"),
        });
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
    <div className="gp-enter flex flex-col gap-4 p-3">
      {/* hero balance */}
      <Card
        className="cp-card gp-aurora gp-sheen gp-panel relative overflow-hidden p-4"
        style={{ background: "linear-gradient(135deg, color-mix(in srgb, var(--primary) 22%, var(--surface)), var(--surface))" }}
      >
        <div aria-hidden className="gp-logo pointer-events-none absolute -right-6 -top-6 text-8xl opacity-15">
          🪙
        </div>
        <p className="text-[var(--text-xs)] font-semibold uppercase tracking-widest text-[var(--text-muted)]">
          Total balance
        </p>
        <div className="mt-1 flex items-baseline gap-2">
          <Money value={balance} currency={currency} size="xl" sign="none" />
        </div>
        <div className="mt-3 flex gap-2">
          <Button variant="success" onClick={() => navigate("/wallet/deposit/crypto")} className="cp-btn gp-glow-success flex-1">
            <Gift size={16} /> Deposit
          </Button>
          <Button variant="ghost" onClick={() => navigate("/wallet/withdraw")} className="flex-1">
            <Wallet size={16} /> Withdraw
          </Button>
        </div>
      </Card>

      {stats ? (
        <div className="grid grid-cols-2 gap-2">
          <Stat icon="🎯" label="Bets today" value={<span className="tabular-nums">{stats.betsToday}</span>} />
          <Stat icon="🏆" label="Biggest win" value={stats.biggestWin !== "0" ? <Money value={stats.biggestWin} size="sm" sign="none" /> : <span className="tabular-nums">—</span>} />
        </div>
      ) : null}

      <section>
        <SectionTitle action={online ? <Badge tone="live" pulse>Live</Badge> : <Badge tone="warning">Offline</Badge>}>
          <span className="cp-glitch">Games</span>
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
          <div className="gp-stagger grid grid-cols-2 gap-3">
            {games.map((g) => {
              const art = ART[g.code] ?? { emoji: "🎲", gradient: "linear-gradient(135deg, var(--info), var(--mult-mid))" };
              const live = g.enabled;
              return (
                <button
                  key={g.code}
                  type="button"
                  disabled={!live}
                  onClick={() => navigate(g.code === "crash" ? "/crash" : `/games/${g.code}`)}
                  className="gp-lift group relative overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] p-3 text-left transition-transform active:scale-[0.98] disabled:opacity-50"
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
        <SectionTitle>Quick nav</SectionTitle>
        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => navigate("/crash")}
            className="gp-lift flex min-h-16 flex-col items-center justify-center gap-1 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-2 text-[var(--text-sm)] font-semibold"
          >
            <Radio size={18} className="text-[var(--success)]" /> Live Now
            <span className="text-[var(--text-xs)] text-[var(--text-muted)]">{crashStatus === "running" ? "LIVE" : "Waiting"}</span>
          </button>
          <button
            type="button"
            onClick={() => navigate("/crash")}
            className="gp-lift flex min-h-16 flex-col items-center justify-center gap-1 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-2 text-[var(--text-sm)] font-semibold"
          >
            <CalendarClock size={18} className="text-[var(--info)]" /> Upcoming
            <span className="text-[var(--text-xs)] text-[var(--text-muted)]">{crashNextIn ? `${crashNextIn.toFixed(1)}s` : "Next round"}</span>
          </button>
          <button
            type="button"
            onClick={() => navigate("/history")}
            className="gp-lift flex min-h-16 flex-col items-center justify-center gap-1 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-2 text-[var(--text-sm)] font-semibold"
          >
            <History size={18} className="text-[var(--warning)]" /> Bet History
          </button>
        </div>
      </section>

      <section>
        <SectionTitle action={<Badge tone="live" pulse>Live Wins</Badge>}>Live wins</SectionTitle>
        {feedWins.length === 0 ? (
          <Card className="p-3 text-[var(--text-sm)] text-[var(--text-muted)]">No wins yet — cash-outs appear here in real time.</Card>
        ) : (
          <div className="no-scrollbar -mx-3 flex gap-2 overflow-x-auto px-3">
            {feedWins.slice(0, 20).map((w, i) => (
              <Chip key={`${i}-${w.at}`} className="gp-fade flex items-center gap-2">
                <MaskedName name={w.username} />
                {w.multiplier ? <Multiplier value={Number(w.multiplier)} size="sm" /> : null}
                <Money value={w.payout ?? "0"} size="sm" sign="none" />
              </Chip>
            ))}
          </div>
        )}
      </section>

      <section>
        <SectionTitle>Your progress</SectionTitle>
        <Card className="gp-panel flex flex-col gap-2 p-3">
          <div className="flex items-center justify-between text-[var(--text-sm)]">
            <span className="text-[var(--text-muted)]">VIP tier</span>
            <span className="font-bold text-[var(--warning)]">{vipStatus?.tier.name ?? user?.vipTier ?? "Bronze"}</span>
          </div>
          <ProgressBar percent={vipStatus?.percentToNext ?? 18} />
          <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
            <Trophy size={12} className="mr-1 inline" />
            Wager to level up and unlock rakeback
          </p>
        </Card>
      </section>

      <section>
        <SectionTitle>Leaderboard preview</SectionTitle>
        <LeaderboardScreen compact />
      </section>

      <button
        type="button"
        onClick={() => navigate("/crash")}
        className="gp-lift gp-glow-primary flex min-h-[var(--tap-min)] items-center justify-center gap-2 rounded-[var(--radius-card)] text-[var(--text-base)] font-bold text-white"
        style={{ background: "linear-gradient(135deg, var(--primary), var(--mult-high))" }}
      >
        <Rocket size={18} /> Play Crash
      </button>
    </div>
  );
}
