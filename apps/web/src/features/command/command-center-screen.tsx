import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSelector } from "react-redux";
import { Avatar, Badge, Button, EmptyState, ErrorState, Money, Skeleton } from "@gp/ui";
import { toDecimal, toMoney } from "@gp/shared-types/money";
import {
  ArrowRight,
  Bell,
  Compass,
  Gift,
  ShieldCheck,
  Sparkles,
  Wallet as WalletIcon,
} from "lucide-react";
import type { RootState } from "../../app/store.js";
import { endpoints, type UserProfile, type WalletBalance } from "../../api/client.js";
import {
  AnimatedNumber,
  HoloBars,
  HoloHeading,
  HoloPanel,
  HoloProgress,
  HoloTimeline,
  StatusChip,
  type HoloBarDatum,
  type HoloEvent,
} from "../../components/holo-viz.js";
import { gameRoute, normalizeCode, playedGameCodes, type CatalogGame } from "../discover/game-catalog.js";
import { commandById } from "./command-registry.js";
import { notificationCategory } from "./notification-category.js";

type VipStatus = Awaited<ReturnType<typeof endpoints.vipStatus>>;
type Bet = Awaited<ReturnType<typeof endpoints.historyBets>>["items"][number];

interface DashboardData {
  profile: UserProfile | null;
  balance: WalletBalance | null;
  vip: VipStatus | null;
  bets: Bet[];
  games: CatalogGame[];
}

const FEED_NAMES = ["profile", "balance", "VIP status", "bet history", "game catalog"] as const;

/**
 * Personal command dashboard.
 *
 * Every widget below is fed by the authenticated player's own server records,
 * the existing Redux slices, or choices the player made in this UI. A failed
 * request produces a visible, named gap -- never a plausible-looking number.
 */
export function CommandCenterScreen() {
  const navigate = useNavigate();
  const { user, online, currency } = useSelector((s: RootState) => s.session);
  const favorites = useSelector((s: RootState) => s.preferences.favorites);
  const muted = useSelector((s: RootState) => s.preferences.mutedCategories);
  const notifications = useSelector((s: RootState) => s.notification.items);
  const recentCommands = useSelector((s: RootState) => s.preferences.recentCommands);

  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string[]>([]);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let stop = false;
    setLoading(true);
    setFailed([]);
    const load = async () => {
      const [profile, balance, vip, bets, games] = await Promise.allSettled([
        endpoints.profile(),
        endpoints.balance(),
        endpoints.vipStatus(),
        endpoints.historyBets({ limit: 100 }),
        endpoints.games(),
      ]);
      if (stop) return;
      const missing = [profile, balance, vip, bets, games].flatMap((result, i) => {
        if (result.status !== "rejected") return [];
        const name = FEED_NAMES[i];
        return name ? [name] : [];
      });
      setFailed(missing);
      setData({
        profile: profile.status === "fulfilled" ? profile.value.profile : null,
        balance: balance.status === "fulfilled" ? balance.value : null,
        vip: vip.status === "fulfilled" ? vip.value : null,
        bets: bets.status === "fulfilled" ? bets.value.items : [],
        games: games.status === "fulfilled" ? games.value.items : [],
      });
      setLoading(false);
    };
    void load();
    return () => {
      stop = true;
    };
  }, [reloadKey]);

  const bets = useMemo(() => data?.bets ?? [], [data]);
  const todayStart = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);
  const todaysBets = bets.filter((bet) => {
    const at = new Date(bet.placedAt);
    return !Number.isNaN(at.getTime()) && at >= todayStart;
  });
  const paidBets = bets.filter((bet) => toDecimal(bet.payout).gt(0));
  const biggestPayout = paidBets.reduce(
    (best, bet) => (toDecimal(bet.payout).gt(toDecimal(best)) ? bet.payout : best),
    "0",
  );
  const totalStaked = bets.reduce((sum, bet) => toMoney(toDecimal(sum).plus(toDecimal(bet.amount))), "0");

  const bars: HoloBarDatum[] = useMemo(() => {
    const counts = new Map<string, number>();
    for (const bet of bets) {
      const key = normalizeCode(bet.game ?? "");
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([label, value]) => ({ label, value }));
  }, [bets]);

  const timeline: HoloEvent[] = useMemo(() => {
    const betEvents: HoloEvent[] = bets.slice(0, 6).map((bet) => ({
      id: `bet-${bet.betId}`,
      time: bet.placedAt,
      title: `${bet.game || "Game"} · ${bet.status}`,
      detail: `${toDecimal(bet.amount).toString()} demo credits staked · payout ${toDecimal(bet.payout).toString()}`,
      tone: toDecimal(bet.payout).gt(0) ? "success" : "neutral",
    }));
    const noteEvents: HoloEvent[] = notifications
      .filter((n) => !muted.includes(notificationCategory(n.type)))
      .slice(0, 4)
      .map((n) => ({
        id: `note-${n.id}`,
        time: n.at,
        title: n.title,
        detail: n.body,
        tone: "neutral" as const,
      }));
    return [...betEvents, ...noteEvents]
      .sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime())
      .slice(0, 8);
  }, [bets, notifications, muted]);

  const played = useMemo(() => new Set(playedGameCodes(bets)), [bets]);
  const recommendations = (data?.games ?? [])
    .filter((game) => game.enabled && !played.has(normalizeCode(game.code)))
    .slice(0, 3);
  const recent = recentCommands
    .map((id) => commandById(id))
    .filter((command): command is NonNullable<ReturnType<typeof commandById>> => Boolean(command))
    .slice(0, 4);
  const visibleUnread = notifications.filter(
    (n) => !n.read && !muted.includes(notificationCategory(n.type)),
  ).length;
  const allFailed = failed.length === FEED_NAMES.length;

  if (loading && !data) {
    return (
      <div className="grid gap-3 p-3 sm:grid-cols-2 sm:p-4">
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-40" />)}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-3 sm:p-4">
      <div className="animate-fade-up">
        <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.22em] text-[var(--info)]">
          <Sparkles size={13} aria-hidden /> Command center · local intelligence
        </p>
        <div className="mt-2 flex items-center gap-3">
          <Avatar name={data?.profile?.username ?? user?.username ?? "Player"} size={48} />
          <div className="min-w-0">
            <h1 className="truncate font-display text-[var(--text-xl)] font-extrabold text-[var(--text)]">
              Welcome back, {data?.profile?.username ?? user?.username ?? "Player"}
            </h1>
            <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
              Direct commands, real records, no simulated results.
            </p>
          </div>
        </div>
      </div>

      {allFailed ? (
        <HoloPanel>
          <ErrorState
            message="Live data is unavailable. Nothing below has been filled in with invented values."
            onRetry={() => setReloadKey((n) => n + 1)}
          />
        </HoloPanel>
      ) : null}
      {failed.length > 0 && !allFailed ? (
        <div role="status" className="glass rounded-xl border border-[var(--warning)]/30 px-3 py-2 text-[var(--text-xs)] text-[var(--text-muted)]">
          Could not load: {failed.join(", ")}. Those widgets show an empty state instead of a guess.{" "}
          <button type="button" onClick={() => setReloadKey((n) => n + 1)} className="font-bold text-[var(--primary)] underline">
            Retry
          </button>
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        {/* Balance animation is a presentation effect only: the exact 8dp
            string from the wallet service is rendered by Money, never a float. */}
        <HoloPanel accent="var(--warning)" scan className="animate-fade-up">
          <HoloHeading eyebrow="Wallet · simulated environment" title="Demo credit balance" />
          <div className="animate-pulse-glow">
            <Money
              value={data?.balance?.balance ?? "0"}
              currency={data?.balance?.currency ?? currency}
              size="xl"
              sign="none"
              className="font-display !text-[var(--text-3xl)] font-extrabold"
            />
          </div>
          <p className="mt-1 text-[var(--text-xs)] text-[var(--text-muted)]">
            Demo credits only · not real money · exact to 8 decimals
          </p>
          <div className="mt-4 flex gap-2">
            <Button size="sm" onClick={() => navigate("/wallet")} className="flex-1">
              <WalletIcon size={15} /> Wallet
            </Button>
            <Button size="sm" variant="ghost" onClick={() => navigate("/history")} className="flex-1">
              Activity
            </Button>
          </div>
        </HoloPanel>

        <HoloPanel accent="var(--primary)" className="animate-fade-up">
          <HoloHeading eyebrow="Your recorded activity" title="Game statistics" />
          <div className="grid grid-cols-3 gap-2">
            <StatLike label="Bets today" value={<AnimatedNumber value={todaysBets.length} />} />
            <StatLike label="Recorded bets" value={<AnimatedNumber value={bets.length} />} />
            <StatLike label="Favorites" value={<AnimatedNumber value={favorites.length} />} />
          </div>
          <p className="mt-3 text-[var(--text-xs)] text-[var(--text-muted)]">
            Total staked (recorded): <Money value={totalStaked} currency="demo credits" sign="none" size="sm" />
          </p>
          <p className="mt-1 text-[var(--text-xs)] text-[var(--text-muted)]">
            Largest recorded payout: <Money value={biggestPayout} currency="demo credits" sign="none" size="sm" />
          </p>
          <div className="mt-3">
            <HoloBars data={bars} label="Bets per game from your recorded history" />
          </div>
        </HoloPanel>

        <HoloPanel accent="var(--info)" className="animate-fade-up">
          <HoloHeading eyebrow="Live + local" title="Activity timeline" />
          <HoloTimeline
            events={timeline}
            emptyMessage="No recorded bets or visible notifications yet. Nothing has been invented."
          />
        </HoloPanel>

        <HoloPanel accent="var(--success)" className="animate-fade-up">
          <HoloHeading
            eyebrow="Loyalty · simulated rewards"
            title="VIP & rewards progress"
            action={
              <button type="button" onClick={() => navigate("/rewards")} className="text-[var(--primary)]" aria-label="Open rewards">
                <ArrowRight size={17} />
              </button>
            }
          />
          {data?.vip ? (
            <>
              <div className="mb-3 flex items-center justify-between gap-2">
                <Badge tone="warning">{data.vip.tier.name}</Badge>
                <span className="text-[var(--text-xs)] text-[var(--text-muted)]">
                  {data.vip.nextTier ? `Next: ${data.vip.nextTier.name}` : "Highest tier reached"}
                </span>
              </div>
              <HoloProgress
                percent={data.vip.percentToNext}
                label="Progress to next tier (server value)"
                note="Based on your recorded wagering, not a simulated progress bar."
              />
              <div className="mt-3 grid grid-cols-2 gap-2">
                <StatLike label="Rakeback accrued" value={<Money value={data.vip.rakebackAccrued} size="sm" sign="none" />} />
                <StatLike label="Loyalty coins" value={<Money value={data.vip.loyaltyCoins} size="sm" sign="none" />} />
              </div>
            </>
          ) : (
            <EmptyState icon="🎁" title="VIP data unavailable" message="The VIP service did not answer. No progress is shown." />
          )}
        </HoloPanel>

        <HoloPanel accent="var(--accent-2)" className="animate-fade-up">
          <HoloHeading eyebrow="Derived from real records" title="Milestones" />
          <ul className="flex flex-col gap-2">
            {[
              { label: "First recorded bet", reached: bets.length >= 1 },
              { label: "10 recorded bets", reached: bets.length >= 10 },
              { label: "50 recorded bets", reached: bets.length >= 50 },
              { label: "A payout above zero", reached: paidBets.length >= 1 },
            ].map((m) => (
              <li key={m.label} className="flex items-center gap-2 text-[var(--text-sm)]">
                <span aria-hidden className={`grid h-5 w-5 place-items-center rounded-full text-[10px] ${m.reached ? "bg-[var(--success)] text-[var(--bg)]" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>
                  {m.reached ? "✓" : "·"}
                </span>
                <span className={m.reached ? "text-[var(--text)]" : "text-[var(--text-muted)]"}>{m.label}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[var(--text-xs)] text-[var(--text-muted)]">
            These check your own bet history; they are not server-issued achievements.
          </p>
        </HoloPanel>

        <HoloPanel accent="var(--info)" className="animate-fade-up">
          <HoloHeading eyebrow="System status" title="Environment" />
          <div className="flex flex-wrap gap-2">
            <StatusChip label={online ? "Connected" : "Offline"} healthy={online} />
            <StatusChip label={failed.length === 0 ? "Data synced" : "Partial data"} healthy={failed.length === 0} />
            <StatusChip label={`${visibleUnread} visible unread`} healthy={visibleUnread === 0} />
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => navigate("/notifications")}>
              <Bell size={15} /> Notifications
            </Button>
            <Button size="sm" variant="ghost" onClick={() => navigate("/profile")}>
              <ShieldCheck size={15} /> Identity
            </Button>
          </div>
          {recent.length > 0 ? (
            <p className="mt-3 text-[var(--text-xs)] text-[var(--text-muted)]">
              Recent commands: {recent.map((c) => c.label).join(" · ")}
            </p>
          ) : null}
        </HoloPanel>
      </div>

      <HoloPanel accent="var(--primary)" className="animate-fade-up">
        <HoloHeading
          eyebrow="Recommendations"
          title="Games you have not played yet"
          action={
            <button type="button" onClick={() => navigate("/discover")} className="text-[var(--primary)]" aria-label="Open game discovery">
              <ArrowRight size={17} />
            </button>
          }
        />
        {recommendations.length === 0 ? (
          <EmptyState
            icon="🎮"
            title={data ? "No unplayed games" : "Catalog unavailable"}
            message={data ? "You have played every enabled game in the catalog, or the catalog is empty." : "The game catalog did not answer."}
          />
        ) : (
          <div className="grid gap-2 sm:grid-cols-3">
            {recommendations.map((game) => (
              <GameSuggestion key={game.code} game={game} onOpen={() => {
                const route = gameRoute(game.code);
                if (route) navigate(route);
              }} />
            ))}
          </div>
        )}
        <p className="mt-3 text-[var(--text-xs)] text-[var(--text-muted)]">
          Suggestions are enabled games absent from your recorded history. Entertainment only — no outcome is predicted.
        </p>
      </HoloPanel>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          { label: "Discover", icon: Compass, route: "/discover" },
          { label: "Rewards", icon: Gift, route: "/rewards" },
          { label: "Promotions", icon: Sparkles, route: "/promotions" },
          { label: "VIP lounge", icon: ShieldCheck, route: "/vip" },
        ].map(({ label, icon: Icon, route }) => (
          <Button key={route} variant="ghost" onClick={() => navigate(route)} className="min-h-12">
            <Icon size={16} /> {label}
          </Button>
        ))}
      </div>
    </div>
  );
}

function StatLike({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-[var(--hairline)] bg-[var(--surface-2)]/60 p-2">
      <p className="truncate text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">{label}</p>
      <div className="mt-1 text-[var(--text-sm)] font-bold text-[var(--text)]">{value}</div>
    </div>
  );
}

function GameSuggestion({ game, onOpen }: { game: CatalogGame; onOpen: () => void }) {
  const route = gameRoute(game.code);
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={!route}
      className="flex min-h-12 items-center gap-2 rounded-xl border border-[var(--hairline)] bg-[var(--glass)] px-3 text-left transition-colors enabled:hover:border-[var(--primary)] disabled:opacity-50"
    >
      <span className="min-w-0 flex-1 truncate text-[var(--text-sm)] font-semibold text-[var(--text)]">{game.name}</span>
      {route ? <ArrowRight size={15} className="shrink-0 text-[var(--primary)]" aria-hidden /> : <span className="text-[10px] text-[var(--text-muted)]">not in this build</span>}
    </button>
  );
}
