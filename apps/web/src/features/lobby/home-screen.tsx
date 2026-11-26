import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import {
  Button,
  Money,
  Stat,
  Badge,
  SectionTitle,
  Skeleton,
  ErrorState,
  Multiplier,
  MaskedName,
  ProgressBar,
  Avatar,
} from "@gp/ui";
import {
  Rocket,
  Wallet,
  Gift,
  Trophy,
  Zap,
  History,
  Radio,
  CalendarClock,
  ArrowUpRight,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Bell,
  UserRound,
} from "lucide-react";
import { LeaderboardScreen } from "../leaderboard/leaderboard-screen.js";
import { CinematicScene, Reveal, sceneForGame, type CinematicSceneKey } from "../../components/cinematic/index.js";
import {
  HolographicPanel,
  NeonIndicator,
  SpatialCard,
  SpatialDashboardWidget,
} from "../../components/spatial/index.js";
import type { RootState, AppDispatch } from "../../app/store.js";
import { balanceUpdated } from "../../app/store.js";
import { endpoints } from "../../api/client.js";

interface Game {
  code: string;
  name: string;
  enabled: boolean;
  online?: number;
}

interface RecentGame {
  code: string;
  name: string;
  at: string;
  payout: string;
}

const ART: Record<string, { emoji: string; gradient: string; tag: string }> = {
  crash: { emoji: "🚀", gradient: "linear-gradient(135deg, #ff5f6d, #e5383b 55%, #b5227a)", tag: "Original" },
  mines: { emoji: "💣", gradient: "linear-gradient(135deg, #f59e0b, #ef4444)", tag: "Classic" },
  roulette: { emoji: "🎡", gradient: "linear-gradient(135deg, #a855f7, #3b82f6)", tag: "Table" },
  blackjack: { emoji: "🃏", gradient: "linear-gradient(135deg, #ef4444, #f59e0b)", tag: "Table" },
  poker: { emoji: "♠️", gradient: "linear-gradient(135deg, #334155, #e5383b)", tag: "Table" },
  slot: { emoji: "🎰", gradient: "linear-gradient(135deg, #22c55e, #3b82f6)", tag: "Slots" },
  slots: { emoji: "🎰", gradient: "linear-gradient(135deg, #22c55e, #3b82f6)", tag: "Slots" },
};

/** Streaming-style shelves: each row is its own original animated world. */
const LOBBY_ROWS: Array<{ scene: CinematicSceneKey; title: string; eyebrow: string; tint: string }> = [
  { scene: "crash", title: "Featured Experiences", eyebrow: "Now playing", tint: "#FF1744" },
  { scene: "slots", title: "Neon Slots", eyebrow: "Fast spins", tint: "#FF00A8" },
  { scene: "roulette", title: "Roulette Arena", eyebrow: "The wheel", tint: "#00F5FF" },
  { scene: "blackjack", title: "Blackjack Lounge", eyebrow: "Beat the dealer", tint: "#8B35FF" },
  { scene: "poker", title: "Poker District", eyebrow: "Read the table", tint: "#FFD700" },
  { scene: "vip", title: "Exclusive VIP Experiences", eyebrow: "Members only", tint: "#FFD700" },
  { scene: "lobby", title: "More on the floor", eyebrow: "Explore", tint: "#00F5FF" },
];

function sceneForLobbyGame(code: string): CinematicSceneKey {
  // Mines is an arcade release in this catalogue; it belongs with the reels.
  if (code.toLowerCase() === "mines") return "slots";
  return sceneForGame(code);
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
  const feedWins = useSelector((s: RootState) => s.feed.wins);
  const notifications = useSelector((s: RootState) => s.notification.items);
  const unreadCount = useSelector((s: RootState) => s.notification.unreadCount);
  const crashStatus = useSelector((s: RootState) => s.session.crash.status);
  const crashNextIn = useSelector((s: RootState) => s.session.crash.nextRoundIn);
  const navigate = useNavigate();
  const displayName = user?.fullName?.trim() || user?.username || "Player";
  const [games, setGames] = useState<Game[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<{
    betsToday: number;
    biggestWin: string;
    recentGames: RecentGame[];
  } | null>(null);
  const [vipStatus, setVipStatus] = useState<{
    tier: { name: string };
    nextTier: { name: string } | null;
    percentToNext: number;
    rakebackAccrued: string;
    loyaltyCoins: string;
  } | null>(null);

  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const [g, b, vip, recentBets] = await Promise.all([
          endpoints.games(),
          endpoints.balance(),
          endpoints.vipStatus().catch(() => null),
          // Recent games must not be limited to "today": a player returning
          // after a few days still sees the last games they actually played.
          endpoints.historyBets({ limit: 100 }).catch(() => null),
        ]);
        if (stop) return;
        // the game service answers the shared list envelope `{ items: [...] }`;
        // reading it as an array crashed the lobby on its first render
        setGames(g.items);
        dispatch(balanceUpdated(b.balance));
        if (vip) {
          setVipStatus({
            tier: { name: vip.tier.name },
            nextTier: vip.nextTier ? { name: vip.nextTier.name } : null,
            percentToNext: vip.percentToNext,
            rakebackAccrued: vip.rakebackAccrued,
            loyaltyCoins: vip.loyaltyCoins,
          });
        }
        // the lobby's "Bets today" / "Biggest win" figures come from the player's
        // own bet history for the current local window -- never a made-up zero
        const from = new Date();
        from.setHours(0, 0, 0, 0);
        const to = new Date();
        const mine = await endpoints
          .historyBets({ from: from.toISOString(), to: to.toISOString(), limit: 100 })
          .catch(() => null);
        if (stop) return;
        if (!mine) return; // the panel reports unavailable; it never invents activity

        const todays = mine.items.filter((bet) => new Date(bet.placedAt) >= from);
        const gameNames = new Map(g.items.map((game) => [game.code, game.name]));
        const seen = new Set<string>();
        const recentGames = (recentBets?.items ?? mine.items)
          .slice()
          .sort((left, right) => Date.parse(right.placedAt) - Date.parse(left.placedAt))
          .filter((bet) => {
            if (seen.has(bet.game)) return false;
            seen.add(bet.game);
            return true;
          })
          .slice(0, 3)
          .map((bet) => ({
            code: bet.game,
            name: gameNames.get(bet.game) ?? bet.game,
            at: bet.placedAt,
            payout: bet.payout,
          }));
        setStats({
          betsToday: todays.length,
          biggestWin: todays.reduce((best, bet) => (Number(bet.payout) > Number(best) ? bet.payout : best), "0"),
          recentGames,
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
    <div className="flex flex-col gap-5 p-3 sm:p-4">
      {/* greeting */}
      <div className="flex flex-wrap items-center gap-3 animate-fade-up">
        <Avatar name={displayName} size={44} />
        <div className="min-w-0 flex-1">
          <p className="text-[var(--text-xs)] font-semibold text-[var(--text-muted)]">{greeting()},</p>
          <p className="truncate font-display text-[var(--text-lg)] font-extrabold">{displayName}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {user?.emailVerifiedAt ? <Badge tone="success">Verified</Badge> : null}
          {online ? <Badge tone="success" pulse>Live</Badge> : <Badge tone="warning">Offline</Badge>}
          <button
            type="button"
            onClick={() => navigate("/profile")}
            className="flex min-h-11 items-center gap-1.5 rounded-xl border border-[var(--hairline)] bg-[var(--glass)] px-3 text-[var(--text-xs)] font-bold text-[var(--text-muted)] transition-colors hover:text-[var(--cyan)]"
          >
            <UserRound size={13} /> Profile
          </button>
        </div>
      </div>

      {/* balance hero */}
      <HolographicPanel
        tone="gold"
        className="animate-fade-up overflow-hidden p-5 sm:p-6"
        style={{ animationDelay: "60ms", background: "var(--grad-hero)" }}
      >
        <div aria-hidden className="pointer-events-none absolute -right-10 -top-16 h-56 w-56 rounded-full bg-[var(--primary)] opacity-20 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute bottom-[-70px] left-[20%] h-40 w-40 rounded-full bg-[var(--accent-2)] opacity-20 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="flex items-center gap-1.5 text-[var(--text-xs)] font-bold uppercase tracking-[0.18em] text-[var(--text-muted)]">
              <ShieldCheck size={13} className="text-[var(--success)]" /> Demo credits
            </p>
            <div className="mt-2">
              <Money value={balance} currency={currency} size="xl" sign="none" className="font-display !text-[var(--text-3xl)] font-extrabold" />
            </div>
            <p className="mt-1 text-[var(--text-xs)] text-[var(--text-muted)]">Playable balance · canonical to 8 decimals · no rounding</p>
          </div>
          <span aria-hidden className="grid h-12 w-12 place-items-center rounded-2xl bg-[var(--glass)] text-[var(--warning)] ring-1 ring-[var(--hairline)]">
            <TrendingUp size={22} />
          </span>
        </div>
        <div className="relative mt-5 flex gap-2">
          <Button variant="success" onClick={() => navigate("/wallet/deposit/crypto")} className="flex-1">
            <Gift size={16} /> Deposit
          </Button>
          <Button variant="ghost" onClick={() => navigate("/wallet/withdraw")} className="flex-1">
            <Wallet size={16} /> Withdraw
          </Button>
        </div>
      </HolographicPanel>

      {stats ? (
        <div className="grid grid-cols-2 gap-2 animate-fade-up" style={{ animationDelay: "100ms" }}>
          <Stat icon="🎯" label="Bets today" value={<span className="tabular-nums">{stats.betsToday}</span>} />
          <Stat
            icon="🏆"
            label="Biggest win"
            value={
              stats.biggestWin !== "0" ? (
                <Money value={stats.biggestWin} size="sm" sign="none" />
              ) : (
                <span className="tabular-nums">—</span>
              )
            }
          />
        </div>
      ) : null}

      {/* recent games */}
      <section className="animate-fade-up" style={{ animationDelay: "120ms" }}>
        <SectionTitle
          eyebrow="Your activity"
          action={
            <button
              type="button"
              onClick={() => navigate("/history")}
              className="flex items-center gap-1 text-[var(--text-xs)] font-bold text-[var(--cyan)] hover:underline"
            >
              History <ArrowUpRight size={13} />
            </button>
          }
        >
          Recent games
        </SectionTitle>
        <HolographicPanel className="p-4">
          {!stats ? (
            <p className="text-[var(--text-sm)] text-[var(--text-muted)]">
              Recent games are unavailable right now.
            </p>
          ) : stats.recentGames.length === 0 ? (
            <div className="flex items-center gap-3 text-[var(--text-sm)] text-[var(--text-muted)]">
              <span aria-hidden className="grid h-10 w-10 place-items-center rounded-xl bg-[var(--surface-2)]">
                <History size={18} />
              </span>
              No games yet — your last plays appear here.
            </div>
          ) : (
            <ul className="flex flex-col divide-y divide-[var(--border)]">
              {stats.recentGames.map((game) => (
                <li key={game.code} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
                  <NeonIndicator active tone="cyan" />
                  <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[var(--surface-2)] text-xl">
                    {ART[game.code]?.emoji ?? "🎲"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[var(--text-sm)] font-bold">{game.name}</p>
                    <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
                      {new Date(game.at).toLocaleString()}
                    </p>
                  </div>
                  <Money value={game.payout} size="sm" sign="none" />
                </li>
              ))}
            </ul>
          )}
        </HolographicPanel>
      </section>

      {/* featured experience — a cinematic poster with camera-like hover lighting */}
      <section className="animate-fade-up" style={{ animationDelay: "140ms" }}>
        <SectionTitle eyebrow="Featured">Play the original</SectionTitle>
        <SpatialCard depth={5} className="h-full">
        <button
          type="button"
          onClick={() => navigate("/crash")}
          className="group relative w-full overflow-hidden rounded-[var(--radius-xl)] border border-[var(--hairline)] text-left shadow-md transition-all duration-press hover:shadow-lg"
        >
          <div className="absolute inset-0" aria-hidden>
            <CinematicScene scene="crash" decorative />
            <div className="absolute inset-0 bg-[linear-gradient(90deg,rgba(7,7,13,.96),rgba(7,7,13,.66)_52%,rgba(7,7,13,.24))]" />
            <div className="absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100 group-focus-within:opacity-100" style={{ background: "radial-gradient(circle at 80% 45%, rgba(255,23,68,.38), transparent 62%)" }} />
          </div>
          <div className="relative p-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <Badge tone="live" pulse className="mb-3">
                  {crashStatus === "running" ? "Round live" : "Next round soon"}
                </Badge>
                <h3 className="font-display text-[var(--text-2xl)] font-extrabold leading-tight">Aviator Crash</h3>
                <p className="mt-1 max-w-xs text-[var(--text-sm)] text-[var(--text-muted)]">
                  Ride the curve, set an auto cash-out, and beat the plane.
                </p>
              </div>
              <span aria-hidden className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-brand text-white shadow-glow transition-transform group-hover:scale-110">
                <Rocket size={26} />
              </span>
            </div>
            <div className="mt-5 flex items-center justify-between">
              <span className="text-[var(--text-xs)] font-semibold text-[var(--text-muted)]">
                {crashStatus === "running" ? "Betting open now" : crashNextIn ? `Next round in ${crashNextIn.toFixed(1)}s` : "Queue your next stake"}
              </span>
              <span className="flex items-center gap-1 font-display text-[var(--text-sm)] font-bold text-[var(--primary)]">
                Play now <ArrowUpRight size={16} />
              </span>
            </div>
          </div>
        </button>
        </SpatialCard>
      </section>

      {/* games — streaming-lobby shelves, each with its own moving artwork */}
      <section className="animate-fade-up" style={{ animationDelay: "180ms" }}>
        <SectionTitle eyebrow="The floor" action={online ? <Badge tone="live" pulse>Live</Badge> : <Badge tone="warning">Offline</Badge>}>
          Games
        </SectionTitle>
        {error ? (
          <ErrorState message={error} onRetry={() => window.location.reload()} />
        ) : !games ? (
          <div className="grid grid-cols-2 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-36" />
            ))}
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            {LOBBY_ROWS.map((row) => {
              const inRow = games.filter((g) => sceneForLobbyGame(g.code) === row.scene);
              // VIP is always available: it is backed by the real VIP status
              // endpoint, not by an invented game. Other empty shelves stay hidden.
              if (row.scene !== "vip" && inRow.length === 0) return null;
              return (
                <Reveal key={row.scene}>
                  <div className="mb-2 flex items-baseline justify-between gap-2">
                    <h3 className="font-display text-[var(--text-base)] font-extrabold tracking-wide">{row.title}</h3>
                    <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--text-muted)]">{row.eyebrow}</span>
                  </div>
                  <div className="no-scrollbar -mx-1 flex gap-3 overflow-x-auto px-1 pb-2">
                    {row.scene === "vip" ? (
                      <SpatialCard depth={4} className="w-40 shrink-0">
                      <button
                        type="button"
                        onClick={() => navigate("/vip")}
                        className="group relative w-full overflow-hidden rounded-[var(--radius-card)] border border-[var(--hairline)] bg-[var(--surface)] text-left shadow-sm transition-all duration-press hover:border-[color-mix(in_srgb,var(--warning)_55%,transparent)] hover:shadow-md"
                      >
                        <div className="relative h-24 overflow-hidden" aria-hidden>
                          <CinematicScene scene="vip" decorative />
                          <div className="absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100" style={{ background: "radial-gradient(circle at 50% 100%, rgba(255,215,0,.4), transparent 70%)" }} />
                        </div>
                        <div className="p-3">
                          <p className="truncate font-display text-[var(--text-base)] font-bold">VIP Lounge</p>
                          <p className="mt-1 text-[var(--text-xs)] font-semibold text-[var(--text-muted)]">Exclusive access</p>
                        </div>
                      </button>
                      </SpatialCard>
                    ) : null}
                    {inRow.map((g) => {
                      const live = g.enabled;
                      return (
                        <SpatialCard
                          key={g.code}
                          depth={live ? 5 : 0}
                          glow={live}
                          className="w-40 shrink-0"
                        >
                        <button
                          type="button"
                          disabled={!live}
                          onClick={() => navigate(g.code === "crash" ? "/crash" : `/games/${g.code}`)}
                          className="group relative w-full overflow-hidden rounded-[var(--radius-card)] border border-[var(--hairline)] bg-[var(--surface)] text-left shadow-sm transition-all duration-press hover:border-[color-mix(in_srgb,var(--primary)_50%,transparent)] hover:shadow-md active:scale-[0.98] disabled:opacity-50"
                        >
                          <div className="cine-preview relative h-24 overflow-hidden" aria-hidden>
                            <div className="absolute inset-0">
                              <CinematicScene scene={row.scene} decorative />
                            </div>
                            <div
                              className="absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100 group-focus-within:opacity-100"
                              style={{ background: `radial-gradient(circle at 50% 100%, ${row.tint}66, transparent 70%)` }}
                            />
                          </div>
                          <div className="p-3">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-display text-[var(--text-base)] font-bold text-[var(--text)]">{g.name}</span>
                              {live ? (
                                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[color-mix(in_srgb,var(--success)_18%,transparent)] text-[var(--success)]">
                                  <Zap size={14} fill="currentColor" />
                                </span>
                              ) : (
                                <span className="text-[10px] font-semibold text-[var(--text-muted)]">Soon</span>
                              )}
                            </div>
                            <span className="mt-1 block text-[var(--text-xs)] font-semibold text-[var(--text-muted)]">
                              {live ? "Play now" : "Coming soon"}
                            </span>
                          </div>
                        </button>
                        </SpatialCard>
                      );
                    })}
                  </div>
                </Reveal>
              );
            })}
          </div>
        )}
      </section>

      {/* quick nav */}
      <section className="animate-fade-up" style={{ animationDelay: "220ms" }}>
        <SpatialDashboardWidget
          title="Quick nav"
          eyebrow="Shortcuts"
          tone="violet"
        >
          <div className="grid grid-cols-3 gap-2">
            {[
              { to: "/crash", icon: Radio, label: "Live now", sub: crashStatus === "running" ? "LIVE" : "Waiting", tint: "var(--success)" },
              { to: "/crash", icon: CalendarClock, label: "Upcoming", sub: crashNextIn ? `${crashNextIn.toFixed(1)}s` : "Next round", tint: "var(--info)" },
              { to: "/history", icon: History, label: "History", sub: "Your bets", tint: "var(--warning)" },
            ].map((q) => (
              <button
                key={q.label}
                type="button"
                onClick={() => navigate(q.to)}
                className="holo-panel holo-panel--cyan holo-panel--raised flex min-h-16 flex-col items-center justify-center gap-1 rounded-[var(--radius-card)] p-2 transition-all hover:border-[var(--primary)]"
              >
                <q.icon size={18} style={{ color: q.tint }} />
                <span className="text-[var(--text-sm)] font-bold">{q.label}</span>
                <span className="text-[var(--text-xs)] text-[var(--text-muted)]">{q.sub}</span>
              </button>
            ))}
          </div>
        </SpatialDashboardWidget>
      </section>

      {/* notifications */}
      <section className="animate-fade-up" style={{ animationDelay: "240ms" }}>
        <SectionTitle
          eyebrow="Activity"
          action={unreadCount > 0 ? <Badge tone="warning">{unreadCount} new</Badge> : null}
        >
          Notifications
        </SectionTitle>
        <HolographicPanel className="p-4">
          {notifications.length === 0 ? (
            <div className="flex items-center gap-3 text-[var(--text-sm)] text-[var(--text-muted)]">
              <span aria-hidden className="grid h-10 w-10 place-items-center rounded-xl bg-[var(--surface-2)]">
                <Bell size={18} />
              </span>
              No notifications yet — game and wallet updates appear here.
            </div>
          ) : (
            <ul className="flex flex-col divide-y divide-[var(--border)]">
              {notifications.slice(0, 3).map((n) => (
                <li key={n.id} className="flex items-start gap-3 py-2 first:pt-0">
                  <span aria-hidden className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[var(--surface-2)] text-[var(--cyan)]">
                    <Bell size={14} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[var(--text-sm)] font-bold">{n.title}</p>
                    <p className="truncate text-[var(--text-xs)] text-[var(--text-muted)]">{n.body}</p>
                  </div>
                  {!n.read ? <span aria-label="Unread" className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[var(--cyan)]" /> : null}
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            onClick={() => navigate("/notifications")}
            className="mt-3 flex min-h-11 items-center gap-1 text-[var(--text-xs)] font-bold text-[var(--cyan)] hover:underline"
          >
            View all notifications <ArrowUpRight size={13} />
          </button>
        </HolographicPanel>
      </section>

      {/* live wins */}
      <section className="animate-fade-up" style={{ animationDelay: "260ms" }}>
        <SectionTitle eyebrow="From the floor" action={<Badge tone="live" pulse>Live</Badge>}>
          Live wins
        </SectionTitle>
        {feedWins.length === 0 ? (
          <HolographicPanel tone="violet" className="p-4 text-[var(--text-sm)] text-[var(--text-muted)]">
            <div className="flex items-center gap-3">
              <span aria-hidden className="grid h-10 w-10 place-items-center rounded-xl bg-[var(--surface-2)]">
                <Sparkles size={18} />
              </span>
              No wins yet — cash-outs appear here in real time.
            </div>
          </HolographicPanel>
        ) : (
          <div className="no-scrollbar -mx-3 flex gap-2 overflow-x-auto px-3 pb-1">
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

      {/* rewards */}
      <section className="animate-fade-up" style={{ animationDelay: "300ms" }}>
        <SectionTitle eyebrow="Loyalty">Rewards</SectionTitle>
        <HolographicPanel tone="gold" className="p-4">
          <div className="flex items-center justify-between text-[var(--text-sm)]">
            <span className="flex items-center gap-2 text-[var(--text-muted)]">
              <Trophy size={16} className="text-[var(--warning)]" /> VIP tier
            </span>
            <span className="font-display font-bold text-[var(--warning)]">{vipStatus?.tier.name ?? user?.vipTier ?? "Bronze"}</span>
          </div>
          {vipStatus ? (
            <>
              <div className="mt-3">
                <ProgressBar percent={vipStatus.percentToNext} label="Progress to next VIP tier" />
              </div>
              <p className="mt-2 text-[var(--text-xs)] text-[var(--text-muted)]">
                {vipStatus.nextTier ? `Next tier: ${vipStatus.nextTier.name}` : "Top tier reached"}
              </p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Stat
                  icon="💰"
                  label="Rakeback accrued"
                  value={<Money value={vipStatus.rakebackAccrued} size="sm" sign="none" />}
                />
                <Stat
                  icon="🪙"
                  label="Loyalty coins"
                  value={<span className="tabular-nums">{vipStatus.loyaltyCoins}</span>}
                />
              </div>
            </>
          ) : (
            <p className="mt-3 text-[var(--text-xs)] text-[var(--text-muted)]">
              Tier progress is available after your first wager.
            </p>
          )}
          <p className="mt-2 text-[var(--text-xs)] text-[var(--text-muted)]">
            Wager to level up and unlock rakeback on every round.
          </p>
        </HolographicPanel>
      </section>

      <section className="animate-fade-up" style={{ animationDelay: "340ms" }}>
        <SectionTitle eyebrow="Top players">Leaderboard</SectionTitle>
        <LeaderboardScreen compact />
      </section>

      <button
        type="button"
        onClick={() => navigate("/crash")}
        className="group flex min-h-14 items-center justify-center gap-2 rounded-[var(--radius-lg)] bg-brand font-display text-[var(--text-lg)] font-extrabold text-white shadow-glow transition-transform hover:-translate-y-0.5 active:translate-y-0"
      >
        <Rocket size={19} /> Play Crash <ArrowUpRight size={17} className="transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
      </button>
    </div>
  );
}
