import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import {
  Button,
  Card,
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
  BrandBadge,
  BrandDivider,
  BrandFrame,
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
  UserRound,
  CircleDot,
  Spade,
  Club,
  Dice5,
  Gamepad2,
  type LucideIcon,
} from "lucide-react";
import { LeaderboardScreen } from "../leaderboard/leaderboard-screen.js";
import { TopWinsPanel } from "../crash/top-wins-panel.js";
import type { RootState, AppDispatch } from "../../app/store.js";
import { balanceUpdated } from "../../app/store.js";
import { endpoints } from "../../api/client.js";
import { StaggerGroup, StaggerItem, TiltCard } from "../../motion/index.js";

interface Game {
  code: string;
  name: string;
  enabled: boolean;
  online?: number;
}

const ART: Record<string, { icon: LucideIcon; gradient: string; tag: string; scene: string }> = {
  crash: { icon: Rocket, gradient: "var(--grad-signature)", tag: "Original", scene: "crash" },
  mines: { icon: Dice5, gradient: "linear-gradient(135deg, var(--brand-gold), var(--brand-pink))", tag: "Classic", scene: "slots" },
  roulette: { icon: CircleDot, gradient: "linear-gradient(135deg, var(--brand-purple), var(--brand-blue))", tag: "Table", scene: "roulette" },
  blackjack: { icon: Spade, gradient: "linear-gradient(135deg, var(--brand-pink), var(--brand-gold))", tag: "Table", scene: "blackjack" },
  poker: { icon: Club, gradient: "linear-gradient(135deg, var(--brand-graphite), var(--brand-pink))", tag: "Table", scene: "poker" },
  slot: { icon: Gamepad2, gradient: "linear-gradient(135deg, var(--success), var(--brand-blue))", tag: "Slots", scene: "slots" },
  slots: { icon: Gamepad2, gradient: "linear-gradient(135deg, var(--success), var(--brand-blue))", tag: "Slots", scene: "slots" },
};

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
  const crashStatus = useSelector((s: RootState) => s.session.crash.status);
  const crashNextIn = useSelector((s: RootState) => s.session.crash.nextRoundIn);
  const navigate = useNavigate();
  const [games, setGames] = useState<Game[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<{ betsToday: number; biggestWin: string } | null>(null);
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
    <div className="flex flex-col gap-5 p-3 sm:p-4">
      {/* greeting */}
      <div className="flex flex-wrap items-center gap-3 motion-enter">
        <Avatar name={user?.username ?? "Player"} size={44} />
        <div className="min-w-0 flex-1">
          <p className="text-[var(--text-xs)] font-semibold text-[var(--text-muted)]">{greeting()},</p>
          <p className="truncate font-display text-[var(--text-lg)] font-extrabold">{user?.username ?? "Player"}</p>
          <p className="text-[10px] font-bold uppercase tracking-[var(--tracking-label)] text-[var(--cyan)]">Welcome to the empire</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <BrandBadge accent="cyan"><ShieldCheck size={13} /> Prism session</BrandBadge>
          {online ? <Badge tone="success" pulse>Live</Badge> : <Badge tone="warning">Offline</Badge>}
          <button
            type="button"
            onClick={() => navigate("/profile")}
            data-cursor="profile"
            className="flex min-h-11 items-center gap-1.5 rounded-xl border border-[var(--hairline)] bg-[var(--glass)] px-3 text-[var(--text-xs)] font-bold text-[var(--text-muted)] transition-colors hover:text-[var(--cyan)]"
          >
            <UserRound size={13} /> Profile
          </button>
        </div>
      </div>

      {/* balance hero */}
      <BrandFrame
        accent="gold"
        className="motion-enter p-5 sm:p-6"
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
            <p className="mt-1 text-[var(--text-xs)] text-[var(--text-muted)]">Canonical to 8 decimals · no rounding</p>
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
        <BrandDivider label="Prism standard" />
      </BrandFrame>

      {stats ? (
        <div className="grid grid-cols-2 gap-2 motion-enter" style={{ animationDelay: "100ms" }}>
          <Stat icon="◆" label="Bets today" value={<span className="tabular-nums">{stats.betsToday}</span>} />
          <Stat
            icon="◇"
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

      {/* featured game */}
      <section className="motion-enter" style={{ animationDelay: "140ms" }}>
        <SectionTitle eyebrow="Featured">Play the original</SectionTitle>
        <TiltCard cursorLabel="play" maxDegrees={4} className="relative">
          <BrandFrame accent="pink" className="overflow-hidden" data-scene="crash">
          <button
            type="button"
            onClick={() => navigate("/crash")}
            data-cursor="play"
            data-magnetic
            className="group relative w-full overflow-hidden rounded-[var(--radius-xl)] p-5 text-left shadow-md transition-all duration-press hover:-translate-y-0.5 hover:shadow-lg"
            style={{ background: "var(--grad-hero)" }}
          >
            <div aria-hidden className="pointer-events-none absolute inset-0 bg-[var(--grad-surface)] opacity-70" />
            <div className="relative flex items-center justify-between gap-3">
              <div>
                <Badge tone="live" pulse className="mb-3">
                  {crashStatus === "running" ? "Round live" : "Next round soon"}
                </Badge>
                <h3 className="font-display text-[var(--text-2xl)] font-extrabold leading-tight">Aviator Crash</h3>
                <p className="mt-1 max-w-xs text-[var(--text-sm)] text-[var(--text-muted)]">
                  Ride the curve, set an auto cash-out, and beat the plane.
                </p>
              </div>
              <span aria-hidden className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-[var(--grad-brand)] text-[var(--brand-text)] shadow-glow transition-transform group-hover:scale-110">
                <Rocket size={26} />
              </span>
            </div>
            <div className="relative mt-5 flex items-center justify-between">
              <span className="text-[var(--text-xs)] font-semibold text-[var(--text-muted)]">
                {crashStatus === "running" ? "Betting open now" : crashNextIn ? `Next round in ${crashNextIn.toFixed(1)}s` : "Queue your next stake"}
              </span>
              <span className="flex items-center gap-1 font-display text-[var(--text-sm)] font-bold text-[var(--cyan)]">
                Play now <ArrowUpRight size={16} />
              </span>
            </div>
          </button>
          </BrandFrame>
        </TiltCard>
      </section>

      {/* games */}
      <section className="motion-enter" style={{ animationDelay: "180ms" }}>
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
          <StaggerGroup className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {games.map((g) => {
              const art = ART[g.code] ?? { icon: Gamepad2, gradient: "var(--grad-signature)", tag: "Game", scene: "slots" };
              const Icon = art.icon;
              const live = g.enabled;
              return (
                <StaggerItem key={g.code}>
                <button
                  data-scene={art.scene}
                  data-cursor={live ? "play" : "soon"}
                  type="button"
                  disabled={!live}
                  onClick={() => navigate(g.code === "crash" ? "/crash" : `/games/${g.code}`)}
                  className="group relative overflow-hidden rounded-[var(--radius-card)] border border-[var(--hairline)] bg-[var(--surface)] p-3 text-left shadow-sm transition-all duration-press hover:-translate-y-1 hover:border-[color-mix(in_srgb,var(--primary)_50%,transparent)] hover:shadow-md active:scale-[0.98] disabled:opacity-50"
                >
                  <div
                    className="relative mb-3 grid h-20 place-items-center overflow-hidden rounded-lg"
                    style={{ background: art.gradient }}
                    aria-hidden
                  >
                    <Icon aria-hidden className="absolute -bottom-6 -right-4 h-24 w-24 opacity-20" strokeWidth={1.2} />
                    <Icon aria-hidden className="relative h-12 w-12 text-[var(--brand-text)] drop-shadow-lg transition-transform group-hover:scale-110" />
                    <span className="absolute left-2 top-2 rounded-full bg-[color-mix(in_srgb,var(--brand-void)_60%,transparent)] px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-[var(--brand-text)] backdrop-blur-sm">
                      {art.tag}
                    </span>
                  </div>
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
                </button>
                </StaggerItem>
              );
            })}
          </StaggerGroup>
        )}
      </section>

      {/* quick nav */}
      <section className="motion-enter" style={{ animationDelay: "220ms" }}>
        <SectionTitle eyebrow="Shortcuts">Quick nav</SectionTitle>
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
              data-cursor="jump"
              className="glass flex min-h-16 flex-col items-center justify-center gap-1 rounded-[var(--radius-card)] p-2 transition-all hover:-translate-y-0.5 hover:border-[var(--primary)]"
            >
              <q.icon size={18} style={{ color: q.tint }} />
              <span className="text-[var(--text-sm)] font-bold">{q.label}</span>
              <span className="text-[var(--text-xs)] text-[var(--text-muted)]">{q.sub}</span>
            </button>
          ))}
        </div>
      </section>

      {/* live wins */}
      <section className="motion-enter" style={{ animationDelay: "260ms" }}>
        <SectionTitle eyebrow="From the floor" action={<Badge tone="live" pulse>Live</Badge>}>
          Live wins
        </SectionTitle>
        {feedWins.length === 0 ? (
          <Card className="p-4 text-[var(--text-sm)] text-[var(--text-muted)]">
            <div className="flex items-center gap-3">
              <span aria-hidden className="grid h-10 w-10 place-items-center rounded-xl bg-[var(--surface-2)]">
                <Sparkles size={18} />
              </span>
              No wins yet — cash-outs appear here in real time.
            </div>
          </Card>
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

      {/* Aviator Top tab: a REST feed of the biggest single wins */}
      <section className="motion-enter" style={{ animationDelay: "280ms" }}>
        <SectionTitle eyebrow="Aviator Top" action={<Badge tone="warning">Day / Month / Year</Badge>}>
          Top wins
        </SectionTitle>
        <Card className="shadow-md">
          <TopWinsPanel />
        </Card>
      </section>

      {/* vip */}
      <section className="motion-enter" style={{ animationDelay: "300ms" }}>
        <SectionTitle eyebrow="Loyalty">Your progress</SectionTitle>
        <Card className="p-4">
          <div className="flex items-center justify-between text-[var(--text-sm)]">
            <span className="flex items-center gap-2 text-[var(--text-muted)]">
              <Trophy size={16} className="text-[var(--warning)]" /> VIP tier
            </span>
            <span className="font-display font-bold text-[var(--warning)]">{vipStatus?.tier.name ?? user?.vipTier ?? "Bronze"}</span>
          </div>
          {vipStatus ? (
            <div className="mt-3">
              <ProgressBar percent={vipStatus.percentToNext} label="Progress to next VIP tier" />
            </div>
          ) : (
            <p className="mt-3 text-[var(--text-xs)] text-[var(--text-muted)]">
              Tier progress is available after your first wager.
            </p>
          )}
          <p className="mt-2 text-[var(--text-xs)] text-[var(--text-muted)]">
            Wager to level up and unlock rakeback on every round.
          </p>
        </Card>
      </section>

      <section className="motion-enter" style={{ animationDelay: "340ms" }}>
        <SectionTitle eyebrow="Top players">Leaderboard</SectionTitle>
        <LeaderboardScreen compact />
      </section>

      <button
        type="button"
        onClick={() => navigate("/crash")}
        data-cursor="play"
        className="group flex min-h-14 items-center justify-center gap-2 rounded-[var(--radius-lg)] bg-[var(--grad-brand)] font-display text-[var(--text-lg)] font-extrabold text-[var(--brand-text)] shadow-glow transition-transform hover:-translate-y-0.5 active:translate-y-0"
      >
        <Rocket size={19} /> Play Crash <ArrowUpRight size={17} className="transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
      </button>
    </div>
  );
}
