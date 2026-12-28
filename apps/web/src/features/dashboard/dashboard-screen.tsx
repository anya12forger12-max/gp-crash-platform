import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useSelector } from "react-redux";
import { Input, Money, Button } from "@gp/ui";
import { Sparkles, UserRound, Wallet as WalletIcon, Bell, ShieldCheck, LifeBuoy, FileText } from "lucide-react";
import type { RootState } from "../../app/store.js";
import { FEATURE_REGISTRY, searchFeatures, type FeatureEntry } from "../../app/feature-registry.js";
import { endpoints } from "../../api/client.js";
import type { AppNotification } from "../../app/store.js";
import { PageFrame, PageIntro, ART } from "../../components/visual-system.js";
import { restartOnboarding } from "../onboarding/onboarding-screen.js";

type ProfileResult = Awaited<ReturnType<typeof endpoints.profile>>;
type BalanceResult = Awaited<ReturnType<typeof endpoints.balance>>;
type VipResult = Awaited<ReturnType<typeof endpoints.vipStatus>>;
type BetsResult = Awaited<ReturnType<typeof endpoints.historyBets>>;
type Bet = BetsResult["items"][number];

interface DashboardData {
  profile: ProfileResult["profile"] | null;
  balance: BalanceResult | null;
  vip: VipResult | null;
  bets: Bet[];
  failed: string[];
}

const FEED_NAMES = ["profile", "balance", "VIP status", "bet history"] as const;

/**
 * Main dashboard. Every widget is fed by real records: the session user,
 * the profile/balance/VIP endpoints and the player's bet history. A failed
 * request produces a named gap, never a plausible-looking number.
 */
export function DashboardScreen() {
  const navigate = useNavigate();
  const { user } = useSelector((s: RootState) => s.session);
  const notifications = useSelector((s: RootState) => s.notification.items);

  const [data, setData] = useState<DashboardData | null>(null);
  const [search, setSearch] = useState("");

  useEffect(() => {
    let stop = false;
    const load = async () => {
      const [profile, balance, vip, bets] = await Promise.allSettled([
        endpoints.profile(),
        endpoints.balance(),
        endpoints.vipStatus(),
        endpoints.historyBets({ limit: 20 }),
      ]);
      if (stop) return;
      const failed = [profile, balance, vip, bets].flatMap((result, i) => {
        if (result.status !== "rejected") return [];
        const name = FEED_NAMES[i];
        return name ? [name] : [];
      });
      setData({
        profile: profile.status === "fulfilled" ? profile.value.profile : null,
        balance: balance.status === "fulfilled" ? balance.value : null,
        vip: vip.status === "fulfilled" ? vip.value : null,
        bets: bets.status === "fulfilled" ? bets.value.items : [],
        failed,
      });
    };
    void load();
    return () => { stop = true; };
  }, []);

  const failed = data?.failed ?? [];
  const bets = data?.bets ?? [];
  const profile = data?.profile ?? null;
  const balance = data?.balance ?? null;
  const vip = data?.vip ?? null;
  const unread = notifications.filter((n: AppNotification) => !n.read).length;

  const visibleFeatures = useMemo(() => {
    if (!search.trim()) return FEATURE_REGISTRY;
    return searchFeatures(search, 24);
  }, [search]);

  const recentBets = bets.slice(0, 5);

  return (
    <PageFrame>
      <PageIntro
        eyebrow="Platform overview"
        title={`Welcome${user ? `, ${user.username}` : ""}.`}
        description="Your account at a glance, every feature you can open, and your latest recorded activity."
        icon={<Sparkles aria-hidden />}
        artwork={ART.casino}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              restartOnboarding();
              window.dispatchEvent(new Event("neo-onboarding-restart"));
            }}
          >
            Restart tour
          </Button>
        }
      />
      <AccountOverview
        profile={profile}
        balance={balance}
        vip={vip}
        unread={unread}
        failed={failed}
        navigate={navigate}
      />
      <FeatureExplorer
        features={visibleFeatures}
        search={search}
        onSearchChange={setSearch}
        navigate={navigate}
      />
      <RecentActivity bets={recentBets} />
      <Announcements navigate={navigate} />
    </PageFrame>
  );
}

function AccountOverview({
  profile,
  balance,
  vip,
  unread,
  failed,
  navigate,
}: {
  profile: ProfileResult["profile"] | null;
  balance: BalanceResult | null;
  vip: VipResult | null;
  unread: number;
  failed: string[];
  navigate: (to: string) => void;
}) {
  return (
    <section aria-labelledby="dashboard-account-heading" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <h2 id="dashboard-account-heading" className="sr-only">Account overview</h2>
      <AccountCard
        icon={<UserRound size={18} aria-hidden />}
        label="Profile"
        value={profile ? profile.username : "Unavailable"}
        hint={profile ? `${profile.status} · ${profile.role}` : failed.includes("profile") ? "Profile endpoint unavailable" : "Loading…"}
        to="/profile"
        navigate={navigate}
      />
      <AccountCard
        icon={<WalletIcon size={18} aria-hidden />}
        label="Balance"
        value={balance ? <Money value={balance.balance} currency={balance.currency} size="sm" sign="none" /> : "Unavailable"}
        hint={balance ? `${balance.currency} available` : failed.includes("balance") ? "Balance endpoint unavailable" : "Loading…"}
        to="/wallet"
        navigate={navigate}
      />
      <AccountCard
        icon={<ShieldCheck size={18} aria-hidden />}
        label="VIP tier"
        value={vip ? vip.tier.name : "Unavailable"}
        hint={vip ? (vip.nextTier ? `Next: ${vip.nextTier.name}` : "Top tier") : failed.includes("VIP status") ? "VIP endpoint unavailable" : "Loading…"}
        to="/vip"
        navigate={navigate}
      />
      <AccountCard
        icon={<Bell size={18} aria-hidden />}
        label="Notifications"
        value={`${unread} unread`}
        hint="Open the notification center"
        to="/notifications"
        navigate={navigate}
      />
    </section>
  );
}

function AccountCard({
  icon,
  label,
  value,
  hint,
  to,
  navigate,
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  hint: string;
  to: string;
  navigate: (to: string) => void;
}) {
  return (
    <div className="glass rounded-[var(--radius-lg)] p-4">
      <div className="flex items-center gap-2 text-[var(--text-muted)]">
        {icon}
        <span className="text-[var(--text-xs)] font-bold uppercase tracking-[0.12em]">{label}</span>
      </div>
      <p className="mt-2 text-[var(--text-base)] font-bold text-[var(--text)]">{value}</p>
      <p className="mt-1 text-[var(--text-xs)] text-[var(--text-muted)]">{hint}</p>
      <Button
        variant="secondary"
        size="sm"
        className="mt-3"
        onClick={() => navigate(to)}
      >
        Open
      </Button>
    </div>
  );
}

function FeatureExplorer({
  features,
  search,
  onSearchChange,
  navigate,
}: {
  features: readonly FeatureEntry[];
  search: string;
  onSearchChange: (value: string) => void;
  navigate: (to: string) => void;
}) {
  return (
    <section aria-labelledby="dashboard-features-heading" className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="sm:max-w-sm sm:flex-1">
          <Input
            label="Search features"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search features, settings, account options…"
          />
        </div>
        <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
          {features.length} of {FEATURE_REGISTRY.length} features
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {features.map((feature) => (
          <FeatureCard key={feature.id} feature={feature} navigate={navigate} />
        ))}
        {features.length === 0 ? (
          <p className="text-[var(--text-sm)] text-[var(--text-muted)] sm:col-span-full">
            No feature matched “{search}”. Try a name like “wallet” or “fairness”.
          </p>
        ) : null}
      </div>
    </section>
  );
}

function FeatureCard({
  feature,
  navigate,
}: {
  feature: FeatureEntry;
  navigate: (to: string) => void;
}) {
  const Icon = feature.icon;
  return (
    <div className="glass flex flex-col gap-2 rounded-[var(--radius-lg)] p-4">
      <div className="flex items-center gap-2">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[color-mix(in_srgb,var(--primary)_12%,transparent)] text-[var(--primary)]">
          <Icon size={17} aria-hidden />
        </span>
        <span className="min-w-0 flex-1 truncate text-[var(--text-sm)] font-bold text-[var(--text)]">{feature.label}</span>
        <span className="shrink-0 text-[var(--text-xs)] font-bold uppercase tracking-[0.12em] text-[var(--cyan)]">
          Available
        </span>
      </div>
      <p className="text-[var(--text-xs)] text-[var(--text-muted)]">{feature.description}</p>
      <Button
        variant="secondary"
        size="sm"
        className="mt-auto"
        onClick={() => navigate(feature.route)}
      >
        Open
      </Button>
    </div>
  );
}

function RecentActivity({ bets }: { bets: Bet[] }) {
  return (
    <section aria-labelledby="dashboard-activity-heading" className="flex flex-col gap-3">
      <h2 id="dashboard-activity-heading" className="eyebrow">Recent activity</h2>
      {bets.length === 0 ? (
        <p className="text-[var(--text-sm)] text-[var(--text-muted)]">
          No recorded bets yet. Your bet history appears here once you place one.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {bets.map((bet) => (
            <li key={bet.betId} className="glass flex items-center justify-between gap-3 rounded-[var(--radius-lg)] px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-[var(--text-sm)] font-bold text-[var(--text)]">{bet.game || "Game"}</p>
                <p className="text-[var(--text-xs)] text-[var(--text-muted)]">{bet.status}</p>
              </div>
              <div className="shrink-0 text-right text-[var(--text-sm)] text-[var(--text)]">
                <p>{bet.amount}</p>
                <p className="text-[var(--text-xs)] text-[var(--text-muted)]">payout {bet.payout}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Announcements({ navigate }: { navigate: (to: string) => void }) {
  const items = [
    { icon: <ShieldCheck size={16} aria-hidden />, label: "Provably fair", route: "/fairness", text: "Verify a round's seed and crash point in your own browser." },
    { icon: <LifeBuoy size={16} aria-hidden />, label: "Help & support", route: "/support", text: "FAQ and help for the platform." },
    { icon: <FileText size={16} aria-hidden />, label: "Terms of service", route: "/legal/terms", text: "Read the terms of service." },
  ];
  return (
    <section aria-labelledby="dashboard-announcements-heading" className="flex flex-col gap-3">
      <h2 id="dashboard-announcements-heading" className="eyebrow">Announcements</h2>
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <li key={item.route} className="glass flex items-center gap-3 rounded-[var(--radius-lg)] px-4 py-3">
            <span className="text-[var(--primary)]">{item.icon}</span>
            <div className="min-w-0 flex-1">
              <p className="text-[var(--text-sm)] font-bold text-[var(--text)]">{item.label}</p>
              <p className="text-[var(--text-xs)] text-[var(--text-muted)]">{item.text}</p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => navigate(item.route)}>Open</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
