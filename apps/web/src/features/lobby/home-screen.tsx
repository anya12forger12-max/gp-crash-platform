import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { Money, Badge, ProgressBar, Avatar, Multiplier, MaskedName } from "@gp/ui";
import {
  Rocket,
  Wallet,
  Gift,
  Trophy,
  History,
  Radio,
  CalendarClock,
  ArrowUpRight,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { LeaderboardScreen } from "../leaderboard/leaderboard-screen.js";
import type { RootState, AppDispatch } from "../../app/store.js";
import { balanceUpdated, favoriteToggled } from "../../app/store.js";
import { endpoints } from "../../api/client.js";
import {
  ART,
  ArtImage,
  DemoCreditNote,
  GameTile,
  PageFrame,
  Reveal,
  SceneBackdrop,
  SectionHeading,
  StatePanel,
  StatTile,
  Surface,
} from "../../components/visual-system.js";

interface Game {
  code: string;
  name: string;
  enabled: boolean;
  online?: number;
}

const greeting = () => {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
};

export function HomeScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const { balance, currency, user, online } = useSelector((s: RootState) => s.session);
  const favorites = useSelector((s: RootState) => s.preferences.favorites);
  const feedWins = useSelector((s: RootState) => s.feed.wins);
  const crashStatus = useSelector((s: RootState) => s.session.crash.status);
  const crashNextIn = useSelector((s: RootState) => s.session.crash.nextRoundIn);
  const navigate = useNavigate();
  const [games, setGames] = useState<Game[] | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Returning to the lobby always clears a previous route-transition state.
  useEffect(() => setOpening(null), []);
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
        // The game service answers the shared list envelope `{ items: [...] }`;
        // reading it as an array crashed the lobby on its first render.
        setGames(g.items);
        dispatch(balanceUpdated(b.balance));
        if (vip) setVipStatus({ tier: { name: vip.tier.name }, percentToNext: vip.percentToNext });

        // "Bets today" and "Biggest win" come from the player's own bet history
        // for the current local window — never a made-up figure.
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

  const username = user?.username ?? "Player";

  return (
    <PageFrame>
      {/* Balance hero — the first screen reads as a luxury casino environment. */}
      <Reveal>
        <section className="relative overflow-hidden rounded-[var(--radius-xl)] border border-[var(--hairline)] bg-[var(--surface)] shadow-lg">
          <SceneBackdrop artwork={ART.casino} scrim="left" />
          <div className="relative flex min-h-[320px] flex-col justify-between gap-8 p-5 sm:min-h-[360px] sm:p-8 lg:p-10">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <Avatar name={username} size={46} />
                <div className="min-w-0">
                  <p className="text-[var(--text-xs)] font-semibold uppercase tracking-[0.16em] text-[var(--text-muted)]">
                    {greeting()},
                  </p>
                  <p className="truncate font-display text-[var(--text-lg)] font-bold text-[var(--text)]">{username}</p>
                </div>
              </div>
              {online ? <Badge tone="success" pulse>Live</Badge> : <Badge tone="warning">Offline</Badge>}
            </div>

            <div className="max-w-xl">
              <p className="eyebrow flex items-center gap-2">
                <ShieldCheck size={13} aria-hidden /> Your balance
              </p>
              <Money
                value={balance}
                currency={currency}
                size="xl"
                sign="none"
                className="!mt-3 block font-display !text-[var(--text-4xl)] font-bold !text-[var(--text)] tabular-nums"
              />
              <DemoCreditNote className="mt-2" />
              <div className="mt-6 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => navigate("/wallet/deposit/crypto")}
                  className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-chip)] bg-[var(--grad-gold)] px-5 font-display text-[var(--text-sm)] font-bold text-[#241a06] shadow-md transition-transform duration-press hover:-translate-y-0.5 active:translate-y-0"
                >
                  <Gift size={16} /> Add demo credits
                </button>
                <button
                  type="button"
                  onClick={() => navigate("/wallet/withdraw")}
                  className="glass inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-chip)] px-5 font-display text-[var(--text-sm)] font-bold text-[var(--text)] transition-colors hover:border-[var(--cyan)]"
                >
                  <Wallet size={16} /> Withdraw
                </button>
              </div>
            </div>
          </div>
        </section>
      </Reveal>

      {/* Real figures only; an unavailable feed simply omits its tile. */}
      {stats ? (
        <Reveal delay={0.06}>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile
              label="Bets today"
              value={<span className="tabular-nums">{stats.betsToday}</span>}
              hint="From your local activity log"
              icon={<TrendingUp size={18} />}
            />
            <StatTile
              label="Biggest win"
              value={stats.biggestWin !== "0" ? <Money value={stats.biggestWin} size="sm" sign="none" /> : "—"}
              hint="Largest payout recorded today"
              icon={<Trophy size={18} />}
              tone="gold"
            />
            <StatTile
              label="VIP tier"
              value={vipStatus?.tier.name ?? user?.vipTier ?? "Bronze"}
              hint={vipStatus ? `${Math.round(vipStatus.percentToNext)}% to next tier` : "Progress appears after your first wager"}
              icon={<Sparkles size={18} />}
              tone="purple"
            />
            <StatTile
              label="Connection"
              value={online ? "Live" : "Offline"}
              hint={online ? "Game updates stream instantly" : "Actions pause until reconnected"}
              icon={<Radio size={18} />}
              tone={online ? "green" : "pink"}
            />
          </div>
        </Reveal>
      ) : null}

      {/* Featured game with its own environment. */}
      <Reveal delay={0.1}>
        <section aria-label="Featured game" className="group relative overflow-hidden rounded-[var(--radius-xl)] border border-[var(--hairline)] bg-[var(--surface)] shadow-md">
          <div aria-hidden className="absolute inset-0">
            <ArtImage artwork={ART.crash} />
            <div className="absolute inset-0 bg-gradient-to-r from-[var(--bg)] via-[color-mix(in_srgb,var(--bg)_82%,transparent)] to-transparent" />
          </div>
          <div className="relative flex min-h-[280px] flex-col justify-between gap-6 p-5 sm:p-8">
            <div>
              <Badge tone="live" pulse className="mb-4 w-fit">
                {crashStatus === "running" ? "Round live" : "Next round soon"}
              </Badge>
              <p className="eyebrow">Featured experience</p>
              <h2 className="display-title mt-2 text-[var(--text-3xl)] text-[var(--text)] sm:text-[var(--text-4xl)]">
                Neon Crash
              </h2>
              <p className="mt-2 max-w-md text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
                Ride the curve, set an auto cash-out, and watch the climb in real time.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[var(--text-xs)] font-semibold text-[var(--text-muted)]">
                {crashStatus === "running"
                  ? "Betting is open now"
                  : crashNextIn
                    ? `Next round in ${crashNextIn.toFixed(1)}s`
                    : "Queue your next stake"}
              </span>
              <button
                type="button"
                onClick={() => navigate("/crash")}
                className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-chip)] bg-[var(--cyan)] px-5 font-display text-[var(--text-sm)] font-bold text-[#04141a] shadow-[0_0_24px_color-mix(in_srgb,var(--cyan)_35%,transparent)] transition-transform duration-press hover:-translate-y-0.5 active:translate-y-0"
              >
                <Rocket size={16} /> Play now <ArrowUpRight size={15} />
              </button>
            </div>
          </div>
        </section>
      </Reveal>

      {/* Game library — artwork is unique per game; unavailable games stay visible
          but cannot be opened. */}
      <Reveal delay={0.14}>
        <section>
          <SectionHeading
            eyebrow="The floor"
            title="Choose your game"
            action={error ? <Badge tone="danger">Unavailable</Badge> : <Badge tone="info">{games?.length ?? 0} titles</Badge>}
          />
          {error ? (
            <StatePanel kind="error" title="The game list is unavailable" message={error} onRetry={() => window.location.reload()} />
          ) : !games ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="skeleton-shimmer h-48 rounded-[var(--radius-card)]" aria-hidden />
              ))}
            </div>
          ) : games.length === 0 ? (
            <StatePanel kind="empty" title="No games are listed" message="The catalog will appear here when the game service provides it." />
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {games.map((g) => (
                <GameTile
                  key={g.code}
                  code={g.code}
                  name={g.name}
                  enabled={g.enabled}
                  busy={opening === g.code}
                  favorite={favorites.includes(g.code)}
                  onFavoriteToggle={() => dispatch(favoriteToggled(g.code))}
                  onClick={() => {
                    setOpening(g.code);
                    navigate(g.code === "crash" ? "/crash" : `/games/${g.code}`);
                  }}
                  featured={g.code === "crash"}
                />
              ))}
            </div>
          )}
        </section>
      </Reveal>

      <Reveal delay={0.18}>
        <section>
          <SectionHeading eyebrow="Shortcuts" title="Pick up where you left off" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {[
              { to: "/command", icon: Sparkles, label: "Command center", sub: "Your live overview", tone: "var(--purple)" },
              { to: "/discover", icon: Gift, label: "Discover", sub: "Browse the library", tone: "var(--cyan)" },
              { to: "/history", icon: History, label: "History", sub: "Your recorded bets", tone: "var(--gold)" },
            ].map((q) => (
              <button
                key={q.label}
                type="button"
                onClick={() => navigate(q.to)}
                className="glass flex min-h-20 items-center gap-3 rounded-[var(--radius-card)] p-4 text-left transition-all duration-press hover:-translate-y-0.5 hover:border-[var(--cyan)]"
              >
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[var(--surface-2)]" style={{ color: q.tone }}>
                  <q.icon size={20} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-display text-[var(--text-sm)] font-bold text-[var(--text)]">{q.label}</span>
                  <span className="block text-[var(--text-xs)] text-[var(--text-muted)]">{q.sub}</span>
                </span>
                <ArrowUpRight size={16} className="shrink-0 text-[var(--text-muted)]" />
              </button>
            ))}
          </div>
        </section>
      </Reveal>

      <Reveal delay={0.22}>
        <section>
          <SectionHeading
            eyebrow="From the floor"
            title="Recent cash-outs"
            action={<Badge tone="live" pulse>Simulated feed</Badge>}
          />
          {feedWins.length === 0 ? (
            <Surface className="flex items-center gap-3 p-4">
              <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[color-mix(in_srgb,var(--cyan)_12%,transparent)] text-[var(--cyan)]">
                <Sparkles size={18} />
              </span>
              <p className="text-[var(--text-sm)] text-[var(--text-muted)]">
                No cash-outs yet. Real-time activity appears here as the feed delivers it.
              </p>
            </Surface>
          ) : (
            <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
              {feedWins.slice(0, 20).map((w, i) => (
                <div key={`${i}-${w.at}`} className="glass flex shrink-0 items-center gap-2 rounded-[var(--radius-chip)] px-3 py-2">
                  <Avatar name={w.username} size={24} />
                  <span className="text-[var(--text-xs)] font-semibold"><MaskedName name={w.username} /></span>
                  {w.multiplier ? <Multiplier value={Number(w.multiplier)} size="sm" /> : null}
                  <Money value={w.payout ?? "0"} size="sm" sign="none" />
                </div>
              ))}
            </div>
          )}
        </section>
      </Reveal>

      <Reveal delay={0.26}>
        <section className="grid gap-4 lg:grid-cols-2">
          <Surface className="relative overflow-hidden p-5">
            <div aria-hidden className="absolute -right-16 -top-16 h-48 w-48 rounded-full bg-[var(--gold)] opacity-10 blur-3xl" />
            <div className="relative">
              <SectionHeading eyebrow="Loyalty" title="Your VIP progress" />
              <div className="flex items-center justify-between text-[var(--text-sm)]">
                <span className="flex items-center gap-2 text-[var(--text-muted)]">
                  <Trophy size={16} className="text-[var(--gold)]" /> Current tier
                </span>
                <span className="font-display font-bold text-[var(--gold)]">{vipStatus?.tier.name ?? user?.vipTier ?? "Bronze"}</span>
              </div>
              {vipStatus ? (
                <div className="mt-4">
                  <ProgressBar percent={vipStatus.percentToNext} label="Progress to next VIP tier" />
                </div>
              ) : (
                <p className="mt-3 text-[var(--text-xs)] text-[var(--text-muted)]">
                  Tier progress is available after your first wager.
                </p>
              )}
              <button
                type="button"
                onClick={() => navigate("/vip")}
                className="mt-5 inline-flex min-h-11 items-center gap-2 text-[var(--text-sm)] font-bold text-[var(--cyan)]"
              >
                Explore VIP lounge <ArrowUpRight size={15} />
              </button>
            </div>
          </Surface>

          <Surface className="p-5">
            <SectionHeading
              eyebrow="Top players"
              title="Leaderboard"
              action={
                <button type="button" onClick={() => navigate("/leaderboard")} className="min-h-11 px-2 text-[var(--text-sm)] font-bold text-[var(--cyan)]">
                  View all
                </button>
              }
            />
            <LeaderboardScreen compact />
          </Surface>
        </section>
      </Reveal>

      <Reveal delay={0.3}>
        <button
          type="button"
          onClick={() => navigate("/crash")}
          className="group flex min-h-14 w-full items-center justify-center gap-2 rounded-[var(--radius-lg)] bg-[var(--grad-brand)] font-display text-[var(--text-lg)] font-bold text-white shadow-glow transition-transform duration-press hover:-translate-y-0.5 active:translate-y-0"
        >
          <CalendarClock size={19} /> Enter the crash round
          <ArrowUpRight size={17} className="transition-transform group-hover:translate-x-0.5" />
        </button>
      </Reveal>
    </PageFrame>
  );
}
