import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Card, Chip, EmptyState, Skeleton } from "@gp/ui";
import { endpoints } from "../../api/client.js";
import { hapticNotification } from "../../lib/native-bridge.js";

type Reward = { code: string; name: string; description: string; kind: string; metric: string; target: string; repeatable: boolean; active: boolean; amount?: string };
type ProgressItem = { reward: Reward; reached: boolean; status: string; reason: string | null };
type Claim = { id: string; rewardCode: string; kind: string; amount: string; createdAt: string };

const MISSIONS = [
  { id: "explore-crash", title: "Ride the curve", description: "Open Aviator Crash and place a demo stake.", route: "/crash", xp: 50 },
  { id: "explore-roulette", title: "Spin the wheel", description: "Visit Roulette and place a demo bet.", route: "/roulette", xp: 50 },
  { id: "explore-blackjack", title: "Beat the dealer", description: "Open Blackjack and start a hand.", route: "/blackjack", xp: 50 },
  { id: "tournament-arena", title: "Enter the arena", description: "Visit the tournament lobby.", route: "/tournaments", xp: 75 },
  { id: "profile-customize", title: "Shape your identity", description: "Open your profile settings.", route: "/profile", xp: 40 },
  { id: "leaderboard", title: "Check the ranks", description: "View the live leaderboard.", route: "/leaderboard", xp: 30 },
];

function xpForMetric(metric: string, value: string, bestMultiplier: string) {
  const n = Number(value || "0");
  if (metric === "bets_placed") return n * 10;
  if (metric === "winning_bets") return n * 25;
  if (metric === "distinct_games") return n * 100;
  if (metric === "deposit_count") return n * 50;
  if (metric === "referrals") return n * 200;
  if (metric === "total_wagered") return Math.floor(n) * 5;
  if (metric === "best_multiplier") return Math.floor(Number(bestMultiplier || "0")) * 10;
  return 0;
}

function levelFromXp(xp: number) {
  const level = Math.max(1, Math.floor(Math.sqrt(xp / 100)) + 1);
  const currentFloor = (level - 1) ** 2 * 100;
  const nextFloor = level ** 2 * 100;
  return { level, currentFloor, nextFloor, progress: Math.min(100, ((xp - currentFloor) / (nextFloor - currentFloor)) * 100) };
}

export function ProgressionScreen() {
  const navigate = useNavigate();
  const [catalogue, setCatalogue] = useState<Reward[] | null>(null);
  const [progress, setProgress] = useState<ProgressItem[] | null>(null);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState<string | null>(null);

  const load = async () => {
    try {
      const [cat, prog, claimRes] = await Promise.all([
        endpoints.rewardsCatalogue(),
        endpoints.rewardsProgress(),
        endpoints.rewardsClaims(),
      ]);
      setCatalogue(cat.items);
      setProgress(prog.items);
      setClaims(claimRes.items);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load progression");
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const xp = useMemo(() => {
    if (!progress) return 0;
    return progress.reduce((total, item) => total + xpForMetric(item.reward.metric, item.reward.target === item.reward.target ? "0" : "0", "0"), 0) + progress.reduce((total, item) => {
      // use the player's actual stored progress value by reading the reward target threshold only as a floor;
      // the rewards service exposes reached state, so award XP for reached rewards.
      return total + (item.reached ? Number(item.reward.target) * 2 : 0);
    }, 0);
  }, [progress]);

  // Better XP: derive from progress values is not exposed by the catalogue route, so use reached rewards + claims.
  const derivedXp = useMemo(() => {
    const reachedXp = (progress ?? []).reduce((t, i) => t + (i.reached ? Math.max(10, Number(i.reward.target) * 2) : 0), 0);
    const claimXp = claims.length * 25;
    return reachedXp + claimXp;
  }, [progress, claims]);

  const levelInfo = levelFromXp(derivedXp);
  const completedAchievements = (progress ?? []).filter((p) => p.reached).length;
  const completionPercent = progress && progress.length > 0 ? Math.round((completedAchievements / progress.length) * 100) : 0;

  const claim = async (code: string) => {
    setClaiming(code);
    try {
      await endpoints.claimReward(code);
      await hapticNotification("success");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Claim failed");
    } finally {
      setClaiming(null);
    }
  };

  if (error) {
    return <div className="p-4"><EmptyState title="Progression unavailable" message={error} action={<Button onClick={() => void load()}>Retry</Button>} /></div>;
  }
  if (!catalogue || !progress) {
    return <div className="flex flex-col gap-3 p-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div>;
  }

  return (
    <div className="flex flex-col gap-4 p-4">
      <Card className="p-5">
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--accent)]">Player progression</p>
              <h1 className="font-display text-[var(--text-2xl)] font-extrabold">Level {levelInfo.level}</h1>
            </div>
            <Chip active>{derivedXp} XP</Chip>
          </div>
          <div className="h-3 overflow-hidden rounded-full bg-[var(--surface-2)]">
            <div className="h-full rounded-full bg-brand transition-all duration-slow" style={{ width: `${levelInfo.progress}%` }} />
          </div>
          <p className="text-[var(--text-sm)] text-[var(--text-muted)]">
            {Math.round(levelInfo.progress)}% to level {levelInfo.level + 1} · {completedAchievements}/{progress.length} achievements complete ({completionPercent}%)
          </p>
        </div>
      </Card>

      <section>
        <h2 className="mb-2 font-display text-[var(--text-lg)] font-bold">Daily missions</h2>
        <div className="flex flex-col gap-3">
          {MISSIONS.map((mission) => (
            <Card key={mission.id} className="p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="font-display font-bold">{mission.title}</p>
                  <p className="text-[var(--text-sm)] text-[var(--text-muted)]">{mission.description}</p>
                </div>
                <div className="flex flex-col items-end gap-2">
                  <span className="text-[var(--text-xs)] font-bold text-[var(--accent)]">+{mission.xp} XP</span>
                  <Button size="sm" onClick={() => navigate(mission.route)}>Start</Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-2 font-display text-[var(--text-lg)] font-bold">Achievement collection</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {progress.map((item) => (
            <Card key={item.reward.code} className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-display font-bold">{item.reward.name}</p>
                  <p className="text-[var(--text-sm)] text-[var(--text-muted)]">{item.reward.description}</p>
                  <p className="mt-1 text-[var(--text-xs)] text-[var(--text-muted)]">
                    {item.reward.metric.replace(/_/g, " ")} · target {item.reward.target}
                  </p>
                </div>
                <Chip active={item.reached}>{item.reached ? "Unlocked" : "Locked"}</Chip>
              </div>
              {item.reached && item.reward.kind !== "monetary" ? (
                <Button
                  size="sm"
                  className="mt-3"
                  loading={claiming === item.reward.code}
                  onClick={() => void claim(item.reward.code)}
                >
                  Claim reward
                </Button>
              ) : null}
            </Card>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-2 font-display text-[var(--text-lg)] font-bold">Reward inventory</h2>
        {claims.length === 0 ? (
          <EmptyState title="No rewards claimed yet" message="Complete achievements to unlock rewards." />
        ) : (
          <div className="flex flex-col gap-2">
            {claims.map((claim) => (
              <Card key={claim.id} className="p-3">
                <div className="flex items-center justify-between">
                  <span className="font-display font-bold">{claim.rewardCode}</span>
                  <span className="text-[var(--text-xs)] text-[var(--text-muted)]">{new Date(claim.createdAt).toLocaleString()}</span>
                </div>
              </Card>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
