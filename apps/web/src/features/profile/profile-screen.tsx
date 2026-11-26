import { useEffect, useState } from "react";
import { useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import { Button, Card, Skeleton, ErrorState, Avatar, Input, Badge } from "@gp/ui";
import { toDecimal } from "@gp/shared-types/money";
import { ShieldCheck, Star, Trophy, History, Bell } from "lucide-react";
import type { RootState } from "../../app/store.js";
import { endpoints, type UserProfile, type WalletBalance } from "../../api/client.js";
import { HoloHeading, HoloPanel, HoloProgress } from "../../components/holo-viz.js";
import { ART, DemoCreditNote, PageFrame, PageIntro } from "../../components/visual-system.js";

type VipStatus = Awaited<ReturnType<typeof endpoints.vipStatus>>;
type Bet = Awaited<ReturnType<typeof endpoints.historyBets>>["items"][number];

/**
 * The player's own record.
 *
 * Editing is limited to what the server actually stores (username/avatar):
 * email and phone are read-only. Added surfaces are derived from records the
 * server already returned -- never invented profile fields or achievements.
 */
export function ProfileScreen() {
  const { user } = useSelector((s: RootState) => s.session);
  const favorites = useSelector((s: RootState) => s.preferences.favorites);
  const muted = useSelector((s: RootState) => s.preferences.mutedCategories);
  const navigate = useNavigate();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [vip, setVip] = useState<VipStatus | null>(null);
  const [bets, setBets] = useState<Bet[]>([]);
  const [balance, setBalance] = useState<WalletBalance | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [username, setUsername] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let stop = false;
    setError(null);
    const load = async () => {
      try {
        const [p, v, h, b] = await Promise.allSettled([
          endpoints.profile(),
          endpoints.vipStatus(),
          endpoints.historyBets({ limit: 100 }),
          endpoints.balance(),
        ]);
        if (stop) return;
        if (p.status === "rejected") throw p.reason;
        const loaded = p.value.profile;
        setProfile(loaded);
        setUsername(loaded.username);
        if (v.status === "fulfilled") setVip(v.value);
        if (h.status === "fulfilled") setBets(h.value.items);
        if (b.status === "fulfilled") setBalance(b.value);
      } catch (e) {
        if (!stop) setError(e instanceof Error ? e.message : "Could not load profile");
      }
    };
    void load();
    return () => {
      stop = true;
    };
  }, [reloadKey]);

  if (error) return <ErrorState message={error} onRetry={() => setReloadKey((n) => n + 1)} />;
  if (!profile) return <div className="p-3"><Skeleton className="h-40" /></div>;

  const wins = bets.filter((bet) => toDecimal(bet.payout).gt(0)).length;
  const milestones = [
    { label: "First recorded bet", reached: bets.length >= 1 },
    { label: "10 recorded bets", reached: bets.length >= 10 },
    { label: "A payout above zero", reached: wins >= 1 },
  ];

  return (
    <PageFrame>
      <PageIntro
        eyebrow="Digital identity"
        title="Your profile"
        artwork={ART.hero}
        description="Your record, preferences and progress — assembled only from data the server returns and choices you make locally."
      />

      <HoloPanel accent="var(--primary)" scan>
        <div className="flex flex-col items-center gap-3 text-center">
          <Avatar name={profile.username} size={72} />
          <div>
            <p className="text-[var(--text-lg)] font-bold text-[var(--text)]">{profile.username}</p>
            <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
              Member since {profile.createdAt ? new Date(profile.createdAt).toLocaleDateString() : "—"}
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <Badge tone="warning">{vip?.tier.name ?? user?.vipTier ?? "Bronze"} VIP</Badge>
            <Badge tone="info">{profile.role}</Badge>
          </div>
        </div>
        {vip ? (
          <div className="mt-4">
            <HoloProgress percent={vip.percentToNext} label="VIP progress (server value)" />
          </div>
        ) : null}
      </HoloPanel>

      <Card className="flex flex-col gap-2 p-4">
        <Row label="Username" value={profile.username} />
        <Row label="Email" value={profile.email ?? "—"} />
        <Row label="Phone" value={profile.phone ?? "—"} />
        <p className="text-[var(--text-xs)] text-[var(--text-muted)]">Contact details are read-only and never shown to other players.</p>
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        {editing ? (
          <>
            <Input label="Username" value={username} onChange={(e) => setUsername(e.target.value)} maxLength={20} />
            <div className="flex gap-2">
              <Button
                className="flex-1"
                loading={saving}
                disabled={username.trim().length < 3 || username.trim().length > 20}
                onClick={async () => {
                  setSaving(true);
                  try {
                    const r = await endpoints.updateProfile({ username: username.trim() });
                    if (r.profile) {
                      setProfile(r.profile);
                      setUsername(r.profile.username);
                    }
                    setEditing(false);
                    setSaved(true);
                    setTimeout(() => setSaved(false), 2000);
                  } catch (e) { setError(e instanceof Error ? e.message : "Could not save"); }
                  finally { setSaving(false); }
                }}
              >
                Save
              </Button>
              <Button variant="ghost" className="flex-1" onClick={() => setEditing(false)}>Cancel</Button>
            </div>
            {saved ? <p role="status" className="text-center text-[var(--text-sm)] text-[var(--success)]">Saved ✓</p> : null}
          </>
        ) : (
          <>
            <Button fullWidth variant="ghost" onClick={() => setEditing(true)}>Edit username</Button>
            {saved ? <p role="status" className="text-center text-[var(--text-sm)] text-[var(--success)]">Saved ✓</p> : null}
          </>
        )}
      </Card>

      <HoloPanel accent="var(--success)">
        <HoloHeading eyebrow="From recorded activity" title="Milestones & identity" />
        <ul className="flex flex-col gap-2">
          {milestones.map((m) => (
            <li key={m.label} className="flex items-center gap-2 text-[var(--text-sm)]">
              <span aria-hidden className={`grid h-5 w-5 place-items-center rounded-full text-[10px] ${m.reached ? "bg-[var(--success)] text-[var(--bg)]" : "bg-[var(--surface-2)] text-[var(--text-muted)]"}`}>
                {m.reached ? "✓" : "·"}
              </span>
              <span className={m.reached ? "text-[var(--text)]" : "text-[var(--text-muted)]"}>{m.label}</span>
            </li>
          ))}
        </ul>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <MiniStat icon={<History size={14} />} label="Recorded bets" value={String(bets.length)} />
          <MiniStat icon={<Trophy size={14} />} label="Paid-out bets" value={String(wins)} />
          <MiniStat icon={<Star size={14} />} label="Favorite games" value={String(favorites.length)} />
          <MiniStat icon={<Bell size={14} />} label="Muted categories" value={String(muted.length)} />
        </div>
        {balance ? (
          <div className="mt-3">
            <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
              Demo credit balance on file: {balance.balance} {balance.currency}
            </p>
            <DemoCreditNote className="mt-1" />
          </div>
        ) : null}
      </HoloPanel>

      <Card className="flex flex-col gap-2 p-4">
        <p className="flex items-center gap-2 text-[var(--text-sm)] font-bold text-[var(--text)]">
          <ShieldCheck size={15} className="text-[var(--success)]" /> Security status
        </p>
        <Row label="Session" value="Active on this device" />
        <Row label="Authenticated user" value={user?.id ? "Verified by server token" : "Unavailable"} />
        <Row label="Sensitive actions" value="Managed in Settings" />
        <Button fullWidth variant="ghost" onClick={() => navigate("/settings")}>Open security settings</Button>
      </Card>

      <div className="grid grid-cols-2 gap-2">
        <Button variant="ghost" onClick={() => navigate("/favorites")}><Star size={15} /> Favorites</Button>
        <Button variant="ghost" onClick={() => navigate("/notifications")}><Bell size={15} /> Alerts</Button>
        <Button variant="ghost" onClick={() => navigate("/history")}><History size={15} /> Activity</Button>
        <Button variant="ghost" onClick={() => navigate("/settings")}>Settings</Button>
      </div>
    </PageFrame>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-[var(--text-sm)] text-[var(--text-muted)]">{label}</span>
      <span className="truncate text-right text-[var(--text-sm)] font-semibold">{value}</span>
    </div>
  );
}

function MiniStat({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-xl border border-[var(--hairline)] bg-[color-mix(in_srgb,var(--surface-2)_60%,transparent)] p-2">
      <p className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">{icon}{label}</p>
      <p className="mt-1 text-[var(--text-sm)] font-bold tabular-nums text-[var(--text)]">{value}</p>
    </div>
  );
}
